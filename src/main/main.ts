import { randomUUID } from 'node:crypto'
import { app, BrowserWindow, dialog, ipcMain, powerMonitor, shell } from 'electron'
import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import type http from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import { SerialPort } from 'serialport'
import { Engine, type CameraAction, type MotionFraction } from './engine.js'
import { SettingsStore, newCamera, parseSettingsFile, type Settings } from './settings.js'
import { startLogFile } from './support/logfile.js'
import { diagnose, LOCAL_NETWORK_SETTINGS } from './support/diagnose.js'
import { writeReport } from './support/report.js'
import { LIMIT_RANGES, PROFILES, type CameraConfig } from './visca/camera.js'
import { DEFAULT_PORTS, KINDS } from './visca/transports.js'
import {
	LAYOUTS,
	assignAction,
	layoutMapping,
	type AxisMapping,
	type ButtonAction,
	type MotionChannel,
} from './mapping.js'
import { DjiSource, DJI_VENDOR_ID } from './controllers/dji.js'
import { GamepadSource, type RawGamepad } from './controllers/gamepad.js'
import { HidSource } from './controllers/hid.js'
import { createTray, DEVELOPER_URL, type TrayHandle } from './tray.js'
import { ApiServer } from './api.js'
import { discover } from './onvif/discovery.js'
import { Updater } from './updater.js'
import { VideoService } from './video/service.js'
import { viewerCamera, viewerLabel, viewerTally } from './video/label.js'
import { VISCA_CATALOGUE } from './visca/catalogue.js'
import { PresetImages, fetchPicture, pictureUrl } from './pictures.js'
import { findCameras } from './discover.js'
import { Profiles } from './profiles.js'
import { readControls, sendControl, sendRaw } from './visca/panel.js'
import { AtemTally } from './tally/atem.js'
import { localAddresses, PanelServer } from './panels/server.js'
import { addAddress, freeAddress, ourAddresses, removeAddress } from './panels/addresses.js'
import { AuxFollower, TALLY_PROTOCOLS, TallyDriver, onAirCameras, wantedTally } from './tally/driver.js'
import { protocolOf, type TransportKind } from './visca/transports.js'
import { listNetworks, networkFor, type NetworkInfo, type NetworkStatus } from './network.js'
import { VIDEO_RATES, VIDEO_SIZES } from './settings.js'

// Lets a test run use its own settings instead of the real ones
const userData = process.env.LEVANDE_PTZ_USER_DATA ?? process.env.PTZ_PILOT_USER_DATA
if (userData) app.setPath('userData', userData)
const LOG_DIRECTORY = path.join(app.getPath('userData'), 'logs')
startLogFile(LOG_DIRECTORY, app.getVersion())

// A second copy would fight the first over the controllers and port 52381
if (!app.requestSingleInstanceLock()) app.exit(0)

const execFileAsync = promisify(execFile)

let engine: Engine | undefined
let store: SettingsStore | undefined
/** A camera's still now, for the phone page */
let stillSource: ((cameraId: string) => Promise<{ jpeg?: Buffer; error?: string }>) | undefined
let presetImageSource: PresetImages | undefined
let api: ApiServer | undefined
let video: VideoService | undefined
/** Tally from an ATEM switcher */
const atem = new AtemTally()
let panelServer: PanelServer | undefined
/** How often every camera's tally is sent again, in case a message was lost */
const TALLY_REFRESH = 3000
let window: BrowserWindow | undefined
/** The VISCA window, with every VISCA function for one camera at a time */
let viscaWindow: BrowserWindow | undefined
/** Who the engine thinks is moving a camera when it's the window's own controls */
const WINDOW_MOTION = 'window:'
let tray: TrayHandle | undefined
let updater: Updater | undefined
let quitting = false

const INPUT_MONITORING_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent'
let askedForInputMonitoring = false

type InputMonitoring = 'granted' | 'denied' | 'unknown'

/**
 * Ask the bundled helper about Input Monitoring. The app runs it, so macOS takes it as the app
 * asking: a request is what puts Levande PTZ in the list in System Settings.
 */
async function inputMonitoring(command: 'check' | 'request'): Promise<InputMonitoring | undefined> {
	const helper = app.isPackaged
		? path.join(process.resourcesPath, 'native', 'input-monitoring')
		: path.join(app.getAppPath(), 'dist', 'native', 'input-monitoring')
	try {
		const { stdout } = await execFileAsync(helper, [command], { timeout: 5000 })
		const answer = stdout.trim()
		return answer === 'granted' || answer === 'denied' || answer === 'unknown' ? answer : undefined
	} catch {
		return undefined
	}
}

/** Keyboard-like controllers, such as the Magicsee R1, can't be read until the user allows it */
async function askForInputMonitoring(name: string): Promise<void> {
	if (process.platform !== 'darwin' || askedForInputMonitoring) return
	askedForInputMonitoring = true

	// Never asked before: macOS shows its own prompt, which leads to the switch
	if ((await inputMonitoring('check')) === 'unknown') {
		await inputMonitoring('request')
		return
	}

	// Run from source there is no Levande PTZ.app: the permission belongs to Electron, or to whatever launched it
	const holder = app.isPackaged ? 'Levande PTZ' : 'Electron (or the terminal or app you started it from)'
	const options: Electron.MessageBoxOptions = {
		type: 'info',
		message: `Levande PTZ needs Input Monitoring to use the ${name}`,
		detail:
			'The controller connects as a keyboard, and macOS only lets apps read keyboards with this permission. ' +
			`Turn on ${holder} under Privacy & Security → Input Monitoring, then quit and reopen Levande PTZ.`,
		buttons: ['Open System Settings', 'Not Now'],
		defaultId: 0,
		cancelId: 1,
	}
	const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options)
	if (response === 0) void shell.openExternal(INPUT_MONITORING_SETTINGS)
}

let toldControllerBusy = false

/** A controller Levande PTZ needs to itself, such as a SpaceMouse, is held by another app */
async function tellControllerBusy(name: string): Promise<void> {
	if (toldControllerBusy) return
	toldControllerBusy = true
	const options: Electron.MessageBoxOptions = {
		type: 'info',
		message: `Another app is using the ${name}`,
		detail:
			'Levande PTZ takes the controller over, so it only moves your cameras and not the pointer or other apps. ' +
			"Quit whatever has it, such as 3Dconnexion's own driver (3DxWare), and Levande PTZ will pick it up within a few seconds.",
	}
	await (window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options))
}

/** Settings from before the app was renamed, carried over once */
function migrateOldSettings(): void {
	const target = path.join(app.getPath('userData'), 'settings.json')
	// Levande PTZ was PTZ Pilot, and before that DJI VISCA Controller
	const old = ['PTZ Pilot', 'DJI VISCA Controller']
		.map((name) => path.join(app.getPath('appData'), name, 'settings.json'))
		.find((file) => existsSync(file))
	if (existsSync(target) || !old) return
	mkdirSync(path.dirname(target), { recursive: true })
	copyFileSync(old, target)
}

function createWindow(): void {
	window = new BrowserWindow({
		width: 1180,
		height: 800,
		minWidth: 880,
		minHeight: 600,
		title: 'Levande PTZ',
		backgroundColor: '#15171a',
		show: false,
		webPreferences: {
			preload: path.join(__dirname, '../preload/preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			// The window polls gamepads; that has to keep going while it is hidden
			backgroundThrottling: false,
		},
	})

	// Renderer and preload failures are otherwise silent unless DevTools happens to be open
	window.webContents.on('preload-error', (_event, preloadPath, error) => {
		console.error(`Preload failed (${preloadPath}):`, error)
	})
	window.webContents.on('console-message', (event) => {
		if (event.level === 'warning' || event.level === 'error') console.error(`[renderer] ${event.message}`)
	})

	// Links in the page open in the browser, never in the app window
	window.webContents.setWindowOpenHandler(({ url }) => {
		if (url.startsWith('https://')) void shell.openExternal(url)
		return { action: 'deny' }
	})
	window.webContents.on('will-navigate', (event, url) => {
		event.preventDefault()
		if (url.startsWith('https://')) void shell.openExternal(url)
	})

	// Movement held in the window must never outlive the press: let go if the window can't see the release
	const stopWindowMotion = () => engine?.clearExternalMotion(WINDOW_MOTION)
	window.on('blur', stopWindowMotion)
	window.on('hide', stopWindowMotion)
	window.webContents.on('did-start-loading', stopWindowMotion)
	window.webContents.on('render-process-gone', stopWindowMotion)

	// Closing the window only hides it: cameras keep being driven, and it lives on in the tray
	window.on('close', (event) => {
		if (quitting) return
		event.preventDefault()
		window?.hide()
		if (process.platform === 'darwin') app.dock?.hide()
	})
	window.once('ready-to-show', () => window?.show())

	void window.loadFile(path.join(app.getAppPath(), 'src/renderer/index.html'))
}

function showWindow(): void {
	if (!window || window.isDestroyed()) createWindow()
	if (process.platform === 'darwin') void app.dock?.show()
	window!.show()
	window!.focus()
}

function send(channel: string, payload: unknown): void {
	if (window && !window.isDestroyed()) window.webContents.send(channel, payload)
	if (viscaWindow && !viscaWindow.isDestroyed()) viscaWindow.webContents.send(channel, payload)
}

/** Open the VISCA window, or bring it forward, showing `cameraId` */
function openViscaWindow(cameraId: string | undefined): void {
	if (viscaWindow && !viscaWindow.isDestroyed()) {
		if (cameraId) viscaWindow.webContents.send('visca-camera', cameraId)
		viscaWindow.show()
		viscaWindow.focus()
		return
	}
	const w = new BrowserWindow({
		width: 980,
		height: 820,
		minWidth: 640,
		minHeight: 480,
		title: 'VISCA',
		backgroundColor: '#15171a',
		show: false,
		webPreferences: {
			preload: path.join(__dirname, '../preload/preload.js'),
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
		},
	})
	viscaWindow = w
	w.webContents.on('console-message', (event) => {
		if (event.level === 'warning' || event.level === 'error') console.error(`[visca] ${event.message}`)
	})
	w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
	w.webContents.on('will-navigate', (event) => event.preventDefault())
	w.on('closed', () => {
		if (viscaWindow === w) viscaWindow = undefined
	})
	w.once('ready-to-show', () => w.show())
	void w.loadFile(path.join(app.getAppPath(), 'src/renderer/visca.html'), {
		query: cameraId ? { camera: cameraId } : {},
	})
}

/** This Mac's addresses for the panel picker, marking the ones Levande PTZ added */
async function panelAddressList(): Promise<{ address: string; name: string; ours: boolean }[]> {
	const ours = new Set(await ourAddresses())
	return localAddresses().map((a) => ({ ...a, ours: ours.has(a.address) }))
}

function editController(e: Engine, id: string, change: (c: Settings['controllers'][number], s: Settings) => void) {
	return e.updateSettings((s) => {
		const controller = s.controllers.find((c) => c.id === id)
		if (controller) change(controller, s)
	})
}

function networkStatus(settings: Settings): NetworkStatus {
	const networks = listNetworks()
	const cameras: Record<string, NetworkInfo> = {}
	for (const camera of settings.cameras) {
		const network = camera.host ? networkFor(camera.host, networks) : undefined
		if (network) cameras[camera.id] = network
	}
	return { networks, cameras }
}

function registerIpc(e: Engine, gamepads: GamepadSource, apiServer: ApiServer, videoService: VideoService): void {
	const profiles = new Profiles(path.join(app.getPath('userData'), 'profiles'))
	ipcMain.handle('init', async () => ({
		settings: e.settings,
		state: e.state,
		profiles: PROFILES,
		limitRanges: LIMIT_RANGES,
		defaultPorts: DEFAULT_PORTS,
		kinds: KINDS,
		layouts: LAYOUTS,
		version: app.getVersion(),
		apiStatus: apiServer.status,
		videoStatus: videoService.status,
		tallyStatus: atem.status,
		panelStatus: panelServer?.status,
		localAddresses: await panelAddressList(),
		videoSizes: VIDEO_SIZES,
		videoRates: VIDEO_RATES,
		networkStatus: networkStatus(e.settings),
	}))

	// Networks come and go (a cable pulled, another Wi-Fi): tell the window when they change
	let lastNetworks = ''
	const sendNetworks = () => {
		const status = networkStatus(e.settings)
		const text = JSON.stringify(status)
		if (text === lastNetworks) return
		lastNetworks = text
		send('network-status', status)
	}
	setInterval(sendNetworks, 3000).unref()
	e.on('settings', sendNetworks)

	// Tally: the switcher's program on the cameras' lamps
	const tally = new TallyDriver((cameraId, on) => e.cameraAction({ type: 'tally', on }, cameraId))
	const applyTally = (all = false) =>
		tally.update(
			wantedTally(e.settings, atem.status, (kind) => TALLY_PROTOCOLS.includes(protocolOf(kind as TransportKind))),
			all,
		)
	// The camera name and its tally over the picture sent to the controller
	const showViewerLabel = () =>
		videoService.setLabel(
			viewerLabel(e.settings, e.state.controllers, panelServer?.picked),
			viewerTally(e.settings, e.state.controllers, atem.status, panelServer?.picked),
		)
	// The aux output feeding the capture card follows the controller's camera
	const aux = new AuxFollower((index, source) => atem.setAux(index, source))
	const followAux = (retry = false) => {
		const cameraId = viewerCamera(e.settings, e.state.controllers, panelServer?.picked)
		const source = cameraId ? e.settings.tally.inputs[cameraId] : undefined
		aux.update(e.settings.tally.aux, source, atem.status.connected, atem.status.aux, retry)
	}
	atem.on('status', (status) => {
		send('tally-status', status)
		e.setOnAir(onAirCameras(e.settings, status))
		applyTally()
		followAux()
		showViewerLabel()
	})
	atem.setHost(e.settings.tally.atemHost)
	setInterval(() => {
		applyTally(true)
		followAux(true)
	}, TALLY_REFRESH)
	ipcMain.handle('tally:save', (_event, config: { atemHost?: string; aux?: number; follow?: string }) =>
		e.updateSettings((s) => {
			if (typeof config.follow === 'string') s.tally.follow = config.follow
			if (typeof config.atemHost === 'string') s.tally.atemHost = config.atemHost.trim()
			if (Number.isInteger(config.aux) && config.aux! >= 0 && config.aux! <= 24) s.tally.aux = config.aux!
		}),
	)
	ipcMain.handle('tally:input', (_event, cameraId: string, input: number | null) => {
		const next = e.updateSettings((s) => {
			if (input && Number.isInteger(input) && input > 0) s.tally.inputs[cameraId] = input
			else delete s.tally.inputs[cameraId]
		})
		e.setOnAir(onAirCameras(next, atem.status))
		return next
	})

	// Stills: the camera's own picture, else the capture card while it shows that camera
	const presetImages = new PresetImages(path.join(app.getPath('userData'), 'presets'))
	const still = async (cameraId: string): Promise<{ jpeg?: Buffer; error?: string }> => {
		const camera = e.settings.cameras.find((c) => c.id === cameraId)
		if (!camera) return { error: 'No such camera' }
		const url = pictureUrl(camera, e.settings.pictures[cameraId])
		let error = url ? '' : 'This camera has no picture of its own'
		if (url) {
			try {
				return { jpeg: await fetchPicture(url, camera.username, camera.password) }
			} catch (err) {
				error = (err as Error).message
			}
		}
		if (viewerCamera(e.settings, e.state.controllers, panelServer?.picked) === cameraId) {
			const jpeg = await videoService.still()
			if (jpeg) return { jpeg }
		}
		return { error }
	}
	e.on('action', (cameraId, action) => {
		if (action.type !== 'presetSet') return
		void still(cameraId).then(({ jpeg, error }) => {
			if (jpeg) {
				presetImages.save(cameraId, action.preset, jpeg)
				send('preset-image', { cameraId, preset: action.preset })
			} else console.info(`No image for preset ${action.preset + 1}: ${error}`)
		})
	})
	ipcMain.handle('preset:images', (_event, cameraId: string) => presetImages.list(cameraId))
	ipcMain.handle('snapshot:get', async (_event, cameraId: string) => {
		const { jpeg, error } = await still(cameraId)
		return jpeg ? { data: `data:image/jpeg;base64,${jpeg.toString('base64')}` } : { error }
	})
	ipcMain.handle('picture:save', (_event, cameraId: string, url: string) =>
		e.updateSettings((s) => {
			const u = String(url ?? '').trim()
			if (u) s.pictures[cameraId] = u
			else delete s.pictures[cameraId]
		}),
	)
	stillSource = still
	presetImageSource = presetImages

	// Live (on program): slower, locked, presets kept off it; and cameras locked by hand
	ipcMain.handle('onair:save', (_event, config: Partial<Settings['onAir']>) =>
		e.updateSettings((s) => {
			s.onAir = { ...s.onAir, ...config }
		}),
	)
	ipcMain.handle('camera:lock', (_event, cameraId: string, locked: boolean) => {
		e.setLocked(cameraId, locked === true)
		return e.settings
	})
	ipcMain.handle('scene:save', (_event, scene: Settings['scenes'][number]) =>
		e.updateSettings((s) => {
			const i = s.scenes.findIndex((x) => x.id === scene.id)
			const next = { id: scene.id || randomUUID(), name: scene.name, presets: scene.presets ?? {} }
			if (i >= 0) s.scenes[i] = next
			else s.scenes.push(next)
		}),
	)
	ipcMain.handle('scene:remove', (_event, sceneId: string) =>
		e.updateSettings((s) => {
			s.scenes = s.scenes.filter((x) => x.id !== sceneId)
		}),
	)
	ipcMain.handle('ui:save', (_event, ui: Partial<Settings['ui']>) =>
		e.updateSettings((s) => {
			s.ui = { ...s.ui, ...ui }
		}),
	)
	ipcMain.handle('scene:recall', (_event, sceneId: string) => e.recallScene(sceneId))
	// Tell the window why a camera didn't do as asked, at most every 2 s per camera and reason
	const toldAt = new Map<string, number>()
	e.on('refused', (cameraId, reason) => {
		const key = `${cameraId}:${reason}`
		if (Date.now() - (toldAt.get(key) ?? 0) < 2000) return
		toldAt.set(key, Date.now())
		send('notice', { cameraId, reason })
	})

	// Hardware controllers taking Levande PTZ for their cameras
	const panels = new PanelServer({
		setExternalMotion: (key, cameraId, fraction) => e.setExternalMotion(key, cameraId, fraction),
		clearExternalMotion: (prefix) => e.clearExternalMotion(prefix),
		cameraAction: (action, cameraId) => e.cameraAction(action, cameraId),
		inquire: (cameraId, bytes) => e.inquire(cameraId, bytes),
		isVisca: (cameraId) => {
			const camera = e.settings.cameras.find((c) => c.id === cameraId)
			return !!camera && protocolOf(camera.kind) === 'visca'
		},
	})
	panelServer = panels
	panels.on('status', (status) => send('panel-status', status))
	// A panel switched cameras: the picture may follow it
	panels.on('picked', () => {
		showViewerLabel()
		followAux()
	})
	panels.apply(e.settings.panels)
	ipcMain.handle('panels:address', (_event, cameraId: string, address: string) =>
		e.updateSettings((s) => {
			const a = String(address ?? '').trim()
			// An address goes to one camera: taking it moves it here
			for (const [id, other] of Object.entries(s.panels)) if (other === a) delete s.panels[id]
			if (a) s.panels[cameraId] = a
			else delete s.panels[cameraId]
		}),
	)
	ipcMain.handle('panels:addresses', () => panelAddressList())
	// A new address of this Mac on the camera's network, for this camera alone
	ipcMain.handle('panels:newAddress', async (_event, cameraId: string) => {
		try {
			const camera = e.settings.cameras.find((c) => c.id === cameraId)
			if (!camera) throw new Error('No such camera')
			const network = camera.host ? networkFor(camera.host, listNetworks()) : undefined
			if (!network) throw new Error("The camera's address is on none of this Mac's networks")
			const taken = [...Object.values(e.settings.panels), ...e.settings.cameras.map((c) => c.host ?? '')]
			const address = await freeAddress(network, taken)
			await addAddress(address, network)
			await e.updateSettings((s) => {
				s.panels[cameraId] = address
			})
			return { address }
		} catch (err) {
			return { error: (err as Error).message }
		}
	})
	// Take the camera's panel address away from this Mac, when Levande PTZ added it
	ipcMain.handle('panels:removeAddress', async (_event, cameraId: string) => {
		try {
			const address = e.settings.panels[cameraId]
			if (!address) throw new Error('The camera has no panel address')
			await removeAddress(address)
			await e.updateSettings((s) => {
				delete s.panels[cameraId]
			})
			return {}
		} catch (err) {
			return { error: (err as Error).message }
		}
	})

	ipcMain.handle('api:save', (_event, config: Partial<Settings['api']>) =>
		e.updateSettings((s) => {
			s.api = { ...s.api, ...config }
		}),
	)
	apiServer.on('status', (status) => send('api-status', status))

	ipcMain.handle('video:save', (_event, config: Partial<Settings['video']>) =>
		e.updateSettings((s) => {
			s.video = { ...s.video, ...config }
		}),
	)
	videoService.on('status', (status) => send('video-status', status))

	// --- Cameras
	ipcMain.handle('camera:add', (_event, partial: Partial<CameraConfig>) =>
		e.updateSettings((s) => {
			const camera = newCamera({ name: `Camera ${s.cameras.length + 1}`, ...partial })
			s.cameras.push(camera)
			s.activeCameraId = camera.id
		}),
	)
	ipcMain.handle('camera:save', (_event, camera: CameraConfig) =>
		e.updateSettings((s) => {
			s.cameras = s.cameras.map((c) => (c.id === camera.id ? camera : c))
		}),
	)
	ipcMain.handle('camera:remove', (_event, id: string) => {
		const next = e.updateSettings((s) => {
			s.cameras = s.cameras.filter((c) => c.id !== id)
		})
		// Its preset images go too, unless a saved profile still has the camera
		if (!profiles.usesCamera(id)) presetImageSource?.remove(id)
		return next
	})
	ipcMain.handle('camera:select', (_event, id: string) =>
		e.updateSettings((s) => {
			s.activeCameraId = id
		}),
	)
	ipcMain.handle('camera:action', (_event, action: CameraAction) => e.cameraAction(action))

	// The VISCA window. Failures come back as { error } so the window can show them in place.
	const answer = async <T>(work: () => Promise<T>): Promise<{ result?: T; error?: string }> => {
		try {
			return { result: await work() }
		} catch (error) {
			return { error: (error as Error).message }
		}
	}
	ipcMain.handle('visca:open', (_event, cameraId?: string) => openViscaWindow(cameraId))
	ipcMain.handle('visca:catalogue', () => VISCA_CATALOGUE)
	ipcMain.handle('visca:read', (_event, cameraId: string) => answer(() => readControls(e, cameraId)))
	ipcMain.handle('visca:send', (_event, cameraId: string, controlId: string, arg: number, step?: boolean) =>
		answer(() => sendControl(e, cameraId, controlId, arg, step === true)),
	)
	ipcMain.handle('visca:raw', (_event, cameraId: string, text: string) => answer(() => sendRaw(e, cameraId, text)))
	// Held movement from the window's own controls, as fractions of top speed. One key, so moving
	// another camera takes over from the last rather than leaving it running.
	ipcMain.handle('camera:move', (_event, cameraId: string, fraction: Partial<MotionFraction>) =>
		e.setExternalMotion(WINDOW_MOTION, cameraId, fraction),
	)
	ipcMain.handle('camera:stop', () => e.clearExternalMotion(WINDOW_MOTION))

	// --- Controllers
	ipcMain.handle('controller:camera', (_event, id: string, cameraId: string | null) =>
		editController(e, id, (c) => {
			c.cameraId = cameraId ?? undefined
		}),
	)
	ipcMain.handle('controller:assignAxis', (_event, id: string, axis: string, action: MotionChannel | 'none') =>
		editController(e, id, (c) => {
			c.axes = assignAction(c.axes, axis, action, c.kind)
		}),
	)
	ipcMain.handle(
		'controller:tuneAxis',
		(_event, id: string, axis: string, tuning: Partial<Omit<AxisMapping, 'action'>>) =>
			editController(e, id, (c) => {
				// The action only changes through assignAxis, which keeps each movement on one axis
				if (c.axes[axis]) c.axes[axis] = { ...c.axes[axis], ...tuning, action: c.axes[axis].action }
			}),
	)
	ipcMain.handle('controller:layout', (_event, id: string, layoutId: string) =>
		editController(e, id, (c, s) => {
			const saved = layoutId.startsWith('saved:') && s.savedLayouts.find((l) => `saved:${l.id}` === layoutId)
			if (saved) {
				// Every axis as saved, tuning and all; an axis the saved layout doesn't have does nothing
				const actions = Object.fromEntries(Object.entries(saved.axes).map(([axis, m]) => [axis, m.action]))
				c.axes = layoutMapping(Object.keys(c.axes), actions, undefined, c.kind)
				for (const axis of Object.keys(c.axes)) if (saved.axes[axis]) c.axes[axis] = { ...saved.axes[axis] }
				return
			}
			const layout = LAYOUTS[c.kind][layoutId]
			if (layout) c.axes = layoutMapping(Object.keys(c.axes), layout.actions, c.axes, c.kind)
		}),
	)
	// Save a controller's assignments under a name; the same name for the same kind is replaced
	ipcMain.handle('controller:saveLayout', (_event, id: string, name: string) =>
		editController(e, id, (c, s) => {
			const label = String(name ?? '')
				.trim()
				.slice(0, 60)
			if (!label) return
			const existing = s.savedLayouts.find((l) => l.kind === c.kind && l.name.toLowerCase() === label.toLowerCase())
			const axes = structuredClone(c.axes)
			if (existing) Object.assign(existing, { name: label, axes })
			else s.savedLayouts.push({ id: randomUUID(), name: label, kind: c.kind, axes })
		}),
	)
	ipcMain.handle('controller:deleteLayout', (_event, layoutId: string) =>
		e.updateSettings((s) => {
			s.savedLayouts = s.savedLayouts.filter((l) => `saved:${l.id}` !== layoutId)
		}),
	)
	ipcMain.handle('controller:button', (_event, id: string, button: string, action: ButtonAction) =>
		editController(e, id, (c) => {
			c.buttons[button] = action
		}),
	)
	ipcMain.handle('controller:forget', (_event, id: string) =>
		e.updateSettings((s) => {
			s.controllers = s.controllers.filter((c) => c.id !== id)
		}),
	)

	// The window's Gamepad API polling
	ipcMain.on('gamepads', (_event, pads: RawGamepad[]) => gamepads.update(pads))

	ipcMain.handle('serial:list', async () => {
		const ports = await SerialPort.list()
		// Leave out DJI controllers, which are not cameras
		return ports
			.filter((p) => parseInt(p.vendorId ?? '0', 16) !== DJI_VENDOR_ID)
			.map((p) => ({ path: p.path, label: p.manufacturer ?? '' }))
	})
	ipcMain.handle('onvif:discover', () => discover())
	ipcMain.handle('discover:all', () => findCameras())

	// Profiles: the whole setup for a place or production, saved and loaded by name
	ipcMain.handle('profile:list', () => profiles.list())
	ipcMain.handle('profile:save', (_event, name: string) => {
		try {
			return { profiles: profiles.save(name, e.settings) }
		} catch (err) {
			return { error: (err as Error).message }
		}
	})
	ipcMain.handle('profile:load', (_event, id: string) => {
		try {
			const next = profiles.apply(id, e.settings)
			e.updateSettings((s) => Object.assign(s, next))
			return {}
		} catch (err) {
			return { error: (err as Error).message }
		}
	})
	ipcMain.handle('profile:remove', (_event, id: string) => profiles.remove(id))

	e.on('state', (state) => {
		send('state', state)
		tray?.update(e.settings, state)
		showViewerLabel()
		followAux()
	})
	e.on('action', (cameraId, action) => send('camera-action', { cameraId, action }))
	e.on('settings', (settings) => {
		send('settings', settings)
		tray?.update(settings, e.state)
		showViewerLabel()
		void videoService.apply(settings.video)
		atem.setHost(settings.tally.atemHost)
		applyTally()
		followAux()
		panels.apply(settings.panels)
	})
}

/** The phone page and its pictures, on the API's port */
function phoneRoutes(request: http.IncomingMessage, response: http.ServerResponse): boolean {
	const url = new URL(request.url ?? '/', 'http://localhost')
	const file = (name: string, type: string) => {
		try {
			response.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' })
			response.end(readFileSync(name))
		} catch {
			response.writeHead(404)
			response.end()
		}
		return true
	}
	if (request.method !== 'GET') return false
	if (url.pathname === '/' || url.pathname === '/remote')
		return file(path.join(app.getAppPath(), 'src/renderer/remote.html'), 'text/html; charset=utf-8')
	if (url.pathname === '/remote.js')
		return file(path.join(app.getAppPath(), 'dist/renderer/remote.js'), 'text/javascript; charset=utf-8')
	const jpeg = (image: Buffer | undefined) => {
		response.writeHead(image ? 200 : 404, {
			'content-type': image ? 'image/jpeg' : 'text/plain',
			'cache-control': 'no-store',
		})
		response.end(image ?? 'No picture')
	}
	const preset = /^\/preset\/([\w-]+)\/(\d+)$/.exec(url.pathname)
	if (preset) {
		jpeg(presetImageSource?.read(preset[1]!, Number(preset[2])))
		return true
	}
	const still = /^\/still\/([\w-]+)$/.exec(url.pathname)
	if (still && stillSource) {
		void stillSource(still[1]!).then(({ jpeg: image }) => jpeg(image))
		return true
	}
	return false
}

/** The phone page's address on each network, for Settings */
function remoteUrls(settings: Settings): string[] {
	if (!settings.api.enabled) return []
	if (!settings.api.allowRemote) return [`http://127.0.0.1:${settings.api.port}/`]
	return listNetworks().map((n) => `http://${n.address}:${settings.api.port}/  (${n.name})`)
}

/** What an error report says about the computer, its networks and the cameras */
function aboutText(e: Engine): string {
	const lines = [
		`Levande PTZ ${app.getVersion()}`,
		`macOS ${os.release()} ${process.arch}, Electron ${process.versions.electron}`,
		`Written ${new Date().toString()}`,
		'',
		'Networks:',
		...listNetworks().map((n) => `  ${n.id} ${n.name} ${n.address}/${n.netmask}`),
		'',
		'Cameras:',
		...e.settings.cameras.map((c) => {
			const s = e.state.cameras[c.id]
			const reply = s?.lastReplyAt ? `${Math.round((Date.now() - s.lastReplyAt) / 1000)} s ago` : 'never'
			return `  ${c.name}: ${c.kind} ${c.host || c.serialPath} port ${c.port}, connected ${s?.connected}, last answer ${reply}${s?.error ? `, error ${s.error}` : ''}`
		}),
		'',
		'Controllers:',
		...Object.values(e.state.controllers).map((c) => `  ${c.info.name} (${c.info.kind}) live ${c.live}`),
		'',
		'Panels:',
		...(panelServer?.status.log.slice(-50) ?? []).map((l) => `  ${l}`),
	]
	return lines.join('\n') + '\n'
}

/** Diagnosis, error reports, logs, settings backup, export and import */
function registerSupportIpc(e: Engine, settingsStore: SettingsStore): void {
	ipcMain.handle('support:diagnose', async (_event, cameraId: string) => {
		const camera = e.settings.cameras.find((c) => c.id === cameraId)
		if (!camera) return undefined
		return diagnose({ camera, status: e.state.cameras[cameraId] })
	})
	ipcMain.handle('support:openLocalNetwork', () => shell.openExternal(LOCAL_NETWORK_SETTINGS))
	ipcMain.handle('support:openLogs', () => shell.openPath(LOG_DIRECTORY))
	ipcMain.handle('support:report', async () => {
		const stamp = new Date().toISOString().slice(0, 16).replace(/[-:T]/g, '')
		const options = {
			title: 'Save error report',
			defaultPath: path.join(app.getPath('desktop'), `Levande PTZ report ${stamp}.zip`),
			filters: [{ name: 'Zip', extensions: ['zip'] }],
		}
		const { canceled, filePath } = window
			? await dialog.showSaveDialog(window, options)
			: await dialog.showSaveDialog(options)
		if (canceled || !filePath) return {}
		try {
			await writeReport({ target: filePath, logDirectory: LOG_DIRECTORY, settings: e.settings, about: aboutText(e) })
			shell.showItemInFolder(filePath)
			return { path: filePath }
		} catch (err) {
			return { error: (err as Error).message }
		}
	})
	ipcMain.handle('settings:export', async () => {
		const options = {
			title: 'Export settings',
			defaultPath: path.join(app.getPath('documents'), 'Levande PTZ settings.json'),
			filters: [{ name: 'Settings', extensions: ['json'] }],
		}
		const { canceled, filePath } = window
			? await dialog.showSaveDialog(window, options)
			: await dialog.showSaveDialog(options)
		if (canceled || !filePath) return {}
		writeFileSync(filePath, JSON.stringify(e.settings, null, '\t'))
		return { path: filePath }
	})
	ipcMain.handle('settings:import', async (_event, from?: string) => {
		let file = from
		if (!file) {
			const options: Electron.OpenDialogOptions = {
				title: 'Import settings',
				defaultPath: from ?? app.getPath('documents'),
				filters: [{ name: 'Settings', extensions: ['json'] }],
				properties: ['openFile'],
			}
			const { canceled, filePaths } = window
				? await dialog.showOpenDialog(window, options)
				: await dialog.showOpenDialog(options)
			if (canceled || !filePaths[0]) return {}
			file = filePaths[0]
		}
		try {
			const next = parseSettingsFile(readFileSync(file, 'utf8'))
			e.updateSettings((s) => Object.assign(s, next))
			return { path: file }
		} catch (err) {
			return { error: (err as Error).message }
		}
	})
	ipcMain.handle('settings:backups', () => settingsStore.backups().map((f) => path.basename(f)))
	ipcMain.handle('settings:restore', (_event, name: string) => {
		const file = settingsStore.backups().find((f) => path.basename(f) === name)
		if (!file) return { error: 'No such backup' }
		try {
			const next = parseSettingsFile(readFileSync(file, 'utf8'))
			e.updateSettings((s) => Object.assign(s, next))
			return { path: file }
		} catch (err) {
			return { error: (err as Error).message }
		}
	})
}

app.on('second-instance', () => showWindow())

// Being asked to terminate (logout, shutdown, `kill`) should stop the cameras just like Quit does
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP'] as const) process.on(signal, () => app.quit())

app.whenReady().then(() => {
	migrateOldSettings()

	const hid = new HidSource()
	hid.setBlockedHandler((name) => void askForInputMonitoring(name))
	hid.setBusyHandler((name) => void tellControllerBusy(name))
	const gamepads = new GamepadSource()
	// Pads handled over HID also appear to the Gamepad API; drive them from HID only
	gamepads.setClaimCheck((vendorId, productId) => hid.claims(vendorId, productId))

	store = new SettingsStore(app.getPath('userData'))
	engine = new Engine(store, [new DjiSource(), hid, gamepads])
	api = new ApiServer(engine, app.getVersion())
	video = new VideoService()
	registerIpc(engine, gamepads, api, video)
	registerSupportIpc(engine, store)
	api.setRoutes(phoneRoutes)
	ipcMain.handle('remote:url', () => remoteUrls(engine!.settings))
	// Asleep, nothing could send a stop: stop every camera on the way down
	powerMonitor.on('suspend', () => {
		console.warn('The Mac is going to sleep: stopping every camera')
		engine?.stopEverything()
	})
	engine.start()
	api.start()
	void video.apply(engine.settings.video)

	app.setAboutPanelOptions({
		applicationName: 'Levande PTZ',
		applicationVersion: app.getVersion(),
		copyright: 'Levande Video · based on PTZ Pilot by Joseph Adams',
		website: DEVELOPER_URL,
		iconPath: path.join(app.getAppPath(), 'assets', 'icon.png'),
	})

	// Installing quits the app, which needs the window to really close rather than hide
	const u = new Updater({ beforeInstall: () => (quitting = true) })
	updater = u
	u.start()

	const e = engine
	tray = createTray({
		show: showWindow,
		quit: () => app.quit(),
		checkForUpdates: () => void u.check(true),
		assign: (controllerId, cameraId) =>
			editController(e, controllerId, (c) => {
				c.cameraId = cameraId
			}),
	})
	tray.update(engine.settings, engine.state)
	createWindow()
	const recovered = store.recovered
	if (recovered)
		void dialog.showMessageBox({
			type: 'warning',
			message: 'The settings file could not be read',
			detail:
				recovered === 'none'
					? 'Levande PTZ starts with empty settings. The unreadable file is kept beside it as settings.json.broken-….'
					: `Levande PTZ took the settings from the backup ${recovered}. The unreadable file is kept beside it.`,
		})

	app.on('activate', () => showWindow())
})

// Keep running in the tray with no window
app.on('window-all-closed', () => undefined)

app.on('before-quit', (event) => {
	quitting = true
	updater?.stop()
	if (!engine) return
	// Give every camera its stop before the process goes away
	event.preventDefault()
	const e = engine
	engine = undefined
	// Nothing should reach the tray or window once they start going away
	e.removeAllListeners()
	api?.removeAllListeners()
	// However shutdown goes, don't let it keep the app from quitting
	video?.removeAllListeners()
	atem.stop()
	void panelServer?.stop()
	const stopping = Promise.allSettled([api?.stop(), e.stop(), video?.stop()])
	void Promise.race([stopping, new Promise((resolve) => setTimeout(resolve, 2000))]).finally(() => {
		tray?.destroy()
		tray = undefined
		// Exit directly: re-running quit from inside before-quit doesn't reliably finish, and
		// everything that needed doing (stopping cameras, closing ports) is done
		app.exit(0)
	})
})
