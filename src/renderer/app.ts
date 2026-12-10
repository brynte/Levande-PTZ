import type { Api } from '../preload/preload.js'
import type { ControllerState, EngineState } from '../main/engine.js'
import type { ControllerSettings, Settings } from '../main/settings.js'
import type { CameraCommand, CameraConfig, CameraProfile, LimitRanges } from '../main/visca/camera.js'
import type { KindInfo, Protocol } from '../main/visca/transports.js'
import type { AxisMapping, ButtonAction, Layout, MotionChannel } from '../main/mapping.js'
import type { ControllerKind } from '../main/controllers/types.js'
import type { ApiStatus } from '../main/api.js'
import type { VideoStatus } from '../main/video/service.js'
import type { AtemStatus } from '../main/tally/atem.js'
import type { PanelPick, PanelStatus } from '../main/panels/server.js'
import type { NetworkInfo, NetworkStatus } from '../main/network.js'
import type { FoundCamera } from '../main/onvif/discovery.js'
import { renderDiagnosis, setupSupport } from './support.js'
import { startTranslating } from './i18n.js'
import {
	isLocked,
	renderCameraExtras,
	renderMultiview,
	renderOnAirForm,
	renderSceneList,
	renderScenesView,
	repaintPresetImages,
	setMultiview,
	setupExtras,
} from './extras.js'
import { refreshProfiles, renderDiscovery, renderLanguage, renderPanelHelp, setupDiscovery } from './discovery.js'

declare global {
	interface Window {
		api: Api
	}
}

const api = window.api
const PRESET_COUNT = 16
/** Presets offered for controller buttons */
const BUTTON_PRESETS = 16
const CHANNELS: MotionChannel[] = ['pan', 'tilt', 'zoom', 'focus']
const ACTIONS: [MotionChannel | 'none', string][] = [
	['none', 'Nothing'],
	['pan', 'Pan'],
	['tilt', 'Tilt'],
	['zoom', 'Zoom'],
	['focus', 'Focus'],
]
const ACTION_LABEL = Object.fromEntries(ACTIONS) as Record<MotionChannel | 'none', string>

interface InitData {
	settings: Settings
	state: EngineState
	profiles: Record<string, CameraProfile>
	limitRanges: Record<Protocol, LimitRanges>
	defaultPorts: Record<string, number>
	kinds: Record<string, KindInfo>
	layouts: Record<ControllerKind, Record<string, Layout>>
	version: string
	apiStatus: ApiStatus
	tallyStatus: AtemStatus
	panelStatus: PanelStatus | undefined
	localAddresses: { address: string; name: string; ours?: boolean }[]
	videoStatus: VideoStatus
	networkStatus: NetworkStatus
	videoSizes: { width: number; height: number }[]
	videoRates: number[]
}

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!

let settings: Settings
let state: EngineState
let profiles: Record<string, CameraProfile> = {}
let limitRanges: Record<Protocol, LimitRanges>
let defaultPorts: Record<string, number> = {}
let kinds: Record<string, KindInfo> = {}
let layouts: InitData['layouts']

type Selection =
	| { type: 'camera'; id: string }
	| { type: 'controller'; id: string }
	| { type: 'settings' }
	| { type: 'scenes' }
	| { type: 'multiview' }
	| { type: 'discovery' }
	| undefined
let apiStatus: ApiStatus
let tallyStatus: AtemStatus
let panelStatus: PanelStatus | undefined
let localAddresses: { address: string; name: string; ours?: boolean }[] = []
/** Adding or removing a panel address is under way: the password dialog may be open */
let panelAddressBusy = ''
let videoStatus: VideoStatus
let networkStatus: NetworkStatus
let videoSizes: InitData['videoSizes'] = []
let videoRates: number[] = []
let selection: Selection

const activeCamera = (): CameraConfig | undefined => settings.cameras.find((c) => c.id === settings.activeCameraId)
function selectedController(): ControllerSettings | undefined {
	if (selection?.type !== 'controller') return undefined
	const { id } = selection
	return settings.controllers.find((c) => c.id === id)
}

// --- Gamepads ------------------------------------------------------------------

/**
 * Poll the Gamepad API on a timer and pass every pad to the main process. A timer rather than
 * requestAnimationFrame, which Chromium suspends while the window is hidden, and the window is
 * hidden whenever it is "closed".
 */
function startGamepadPolling(): void {
	let lastSent = ''
	let lastSentAt = 0

	setInterval(() => {
		const counts = new Map<string, number>()
		const pads = []
		for (const pad of navigator.getGamepads()) {
			if (!pad?.connected) continue
			const nth = counts.get(pad.id) ?? 0
			counts.set(pad.id, nth + 1)
			pads.push({
				id: pad.id,
				nth,
				mapping: pad.mapping,
				axes: [...pad.axes],
				buttons: pad.buttons.map((b) => b.value),
			})
		}

		// Only send changes, plus a heartbeat so the main process can tell a pad is still there
		const serialised = JSON.stringify(pads)
		const now = Date.now()
		if (serialised === lastSent && now - lastSentAt < 250) return
		lastSent = serialised
		lastSentAt = now
		api.sendGamepads(pads)
	}, 10)
}

// --- Status --------------------------------------------------------------------

type Tone = 'good' | 'warn' | 'bad' | ''

/** A camera only counts as good once it has answered recently; a bound socket proves nothing */
function cameraTone(id: string): { tone: Tone; label: string } {
	const status = state.cameras[id]
	if (!status) return { tone: '', label: 'Idle' }
	if (status.error) return { tone: 'bad', label: status.error }
	if (!status.connected) return { tone: 'bad', label: 'Not connected' }
	// The app checks in every few seconds when idle, so a gap longer than that means trouble
	if (status.lastReplyAt && Date.now() - status.lastReplyAt < 10_000) return { tone: 'good', label: 'Responding' }
	if (status.lastReplyAt) return { tone: 'bad', label: 'Not responding' }
	return { tone: 'warn', label: 'No replies yet' }
}

function controllerTone(id: string): { tone: Tone; label: string } {
	const live = state.controllers[id]
	if (!live) return { tone: '', label: 'Disconnected' }
	if (!live.live) return { tone: 'warn', label: 'Not responding' }
	return { tone: 'good', label: 'Connected' }
}

function setPill(el: HTMLElement, tone: Tone, label: string): void {
	el.className = `pill ${tone}`
	el.textContent = label
}

const cameraName = (id: string | undefined) => settings.cameras.find((c) => c.id === id)?.name

/** Whether the camera's ATEM input is on program */
function onAir(cameraId: string): boolean {
	const input = settings.tally.inputs[cameraId]
	return !!input && tallyStatus.connected && tallyStatus.tally.program.includes(input)
}

const PANEL_NAMES: Record<PanelPick['protocol'], string> = { aw: 'Panasonic', xc: 'Canon', visca: 'Sony VISCA' }

/** "2 min ago" and the like */
function ago(at: number): string {
	const s = Math.max(0, Math.round((Date.now() - at) / 1000))
	if (s < 60) return 'just now'
	if (s < 3600) return `${Math.round(s / 60)} min ago`
	return `${Math.round(s / 3600)} h ago`
}

/** Settings: every hardware panel seen, and its camera */
function renderPanelPicks(): void {
	const list = $('#panel-picks')
	const picks = panelStatus?.picks ?? []
	if (!picks.length) {
		const li = document.createElement('li')
		li.className = 'muted'
		li.textContent = 'No panel has moved a camera yet'
		list.replaceChildren(li)
		return
	}
	list.replaceChildren(
		...picks.map((p) => {
			const li = document.createElement('li')
			const camera = document.createElement('span')
			camera.className = 'camera'
			camera.textContent = cameraName(p.cameraId) ?? 'a removed camera'
			li.append(`${PANEL_NAMES[p.protocol]} panel ${p.address} is on `, camera, ` · ${ago(p.at)}`)
			return li
		}),
	)
}

/** Settings: whose camera the picture follows */
function renderFollow(): void {
	const select = $<HTMLSelectElement>('#tally-follow')
	if (document.activeElement === select) return
	const options = [new Option('The DJI controller', '')]
	const seen = new Set<string>()
	for (const p of panelStatus?.picks ?? []) {
		seen.add(`panel:${p.address}`)
		options.push(
			new Option(
				`${PANEL_NAMES[p.protocol]} panel ${p.address} (now ${cameraName(p.cameraId) ?? '?'})`,
				`panel:${p.address}`,
			),
		)
	}
	if (settings.tally.follow && !seen.has(settings.tally.follow))
		options.push(new Option(`Panel ${settings.tally.follow.slice(6)} (not seen since start)`, settings.tally.follow))
	select.replaceChildren(...options)
	select.value = settings.tally.follow
}

/** The camera's panel address picker, and what controllers sent to it */
function renderCameraPanels(camera: CameraConfig): void {
	const select = $<HTMLSelectElement>('#camera-panel-address')
	const current = settings.panels[camera.id] ?? ''
	const owner = (address: string) =>
		Object.entries(settings.panels).find(([id, a]) => a === address && id !== camera.id)?.[0]
	const options = [new Option('None', '')]
	const addresses = [...localAddresses]
	if (current && !addresses.some((a) => a.address === current))
		addresses.push({ address: current, name: 'not on this computer' })
	for (const { address, name, ours } of addresses) {
		const other = owner(address)
		const label = `${address} (${name}${ours ? ', added by Levande PTZ' : ''})`
		options.push(new Option(`${label}${other ? ` – now ${cameraName(other)}` : ''}`, address))
	}
	$('#camera-panel-remove').hidden = !localAddresses.some((a) => a.address === current && a.ours)
	$<HTMLButtonElement>('#camera-panel-new').disabled = !!panelAddressBusy
	$<HTMLButtonElement>('#camera-panel-remove').disabled = !!panelAddressBusy
	$('#camera-panel-busy').textContent = panelAddressBusy
	if (document.activeElement !== select) {
		select.replaceChildren(...options)
		select.value = current
	}
	renderPanelHelp(current)
	const status = panelStatus?.cameras[camera.id]
	const detail = $('#camera-panel-detail')
	const log = $<HTMLPreElement>('#camera-panel-log')
	if (!current) {
		detail.textContent = ''
		log.hidden = true
		return
	}
	const problems = [status?.error, panelStatus?.http.error].filter(Boolean)
	const onIt = (panelStatus?.picks ?? []).filter((p) => p.cameraId === camera.id).map((p) => p.address)
	detail.textContent = problems.length
		? problems.join('. ')
		: status?.controllers.length
			? `Controlled from ${status.controllers.join(', ')}${onIt.length ? `. Picked on ${onIt.join(', ')}` : ''}`
			: `Waiting for a controller: enter ${current} as this camera's address in it`
	const lines = (panelStatus?.log ?? []).filter((line) => line.includes(`→ ${current}:`)).slice(-40)
	log.hidden = !lines.length
	log.textContent = lines.join('\n')
	log.scrollTop = log.scrollHeight
}

/** The camera's ATEM input picker, from the inputs the switcher lists */
function renderCameraTally(camera: CameraConfig): void {
	const select = $<HTMLSelectElement>('#camera-atem-input')
	const current = settings.tally.inputs[camera.id] ?? 0
	const inputs = [...tallyStatus.inputs]
	if (current && !inputs.some((i) => i.id === current)) inputs.push({ id: current, name: '' })
	if (!tallyStatus.connected && !inputs.length) for (let id = 1; id <= 20; id++) inputs.push({ id, name: '' })
	select.replaceChildren(
		new Option('None', '0'),
		...inputs.map((i) => new Option(i.name ? `${i.id}: ${i.name}` : `Input ${i.id}`, String(i.id))),
	)
	select.value = String(current)
	const hasTally = ['visca', 'panasonic', 'canon'].includes(protocolOf(camera.kind))
	select.disabled = !hasTally
	$('#camera-tally-detail').textContent = !hasTally
		? 'Tally is sent to VISCA, Panasonic and Canon cameras only'
		: !settings.tally.atemHost
			? 'Give the ATEM address under Settings to use tally'
			: !tallyStatus.connected
				? `Not connected to the ATEM${tallyStatus.error ? `: ${tallyStatus.error}` : ''}`
				: !current
					? ''
					: onAir(camera.id)
						? 'On program now: tally lamp on'
						: 'Not on program: tally lamp off'
}

// --- Sidebar -------------------------------------------------------------------

function navButton(label: string, detail: string, active: boolean, dotId: string, onClick: () => void): HTMLLIElement {
	const li = document.createElement('li')
	const button = document.createElement('button')
	button.className = active ? 'active' : ''

	const text = document.createElement('span')
	text.className = 'nav-text'
	const name = document.createElement('span')
	name.className = 'name'
	name.textContent = label
	const sub = document.createElement('span')
	sub.className = 'sub'
	sub.textContent = detail
	text.append(name, sub)

	const dot = document.createElement('span')
	dot.className = 'status-dot'
	dot.dataset.statusFor = dotId

	button.append(text, dot)
	button.addEventListener('click', onClick)
	li.append(button)
	return li
}

/** "10.168.121.131 · USB LAN": the address, and the network that reaches it */
function cameraSubtitle(id: string, host: string): string {
	const network = networkStatus.cameras[id]
	return network ? `${host} · ${network.name}` : host
}

function networkLabel(n: NetworkInfo): string {
	return `${n.name} · ${n.address}`
}

/** Under the IP address in the camera form: which network the saved address is reached over */
function renderCameraNetwork(): void {
	const camera = activeCamera()
	const hint = $('#camera-network')
	if (!camera || !camera.host) {
		hint.textContent = ''
		return
	}
	const network = networkStatus.cameras[camera.id]
	if (network) hint.textContent = `Reached over ${networkLabel(network)}`
	else if (/^\d+\.\d+\.\d+\.\d+$/.test(camera.host.trim()))
		hint.textContent = 'Not on any network this computer is connected to'
	else hint.textContent = ''
}

function renderSidebar(): void {
	const cameras = $('#camera-list')
	cameras.replaceChildren(
		...settings.cameras.map((camera) => {
			const item = navButton(
				camera.name,
				kinds[camera.kind]?.serial ? camera.serialPath || 'Serial' : cameraSubtitle(camera.id, camera.host),
				selection?.type === 'camera' && selection.id === camera.id,
				`camera:${camera.id}`,
				() => select({ type: 'camera', id: camera.id }),
			)
			item.querySelector('button')!.classList.toggle('on-air', onAir(camera.id))
			item.querySelector('button')!.classList.toggle('locked', isLocked(camera.id))
			return item
		}),
	)

	// Connected controllers first, then remembered ones
	const controllers = [...settings.controllers].sort(
		(a, b) => Number(!!state.controllers[b.id]) - Number(!!state.controllers[a.id]),
	)
	const list = $('#controller-list')
	list.replaceChildren(
		...controllers.map((c) =>
			navButton(
				c.name,
				`→ ${cameraName(c.cameraId) ?? 'no camera'}`,
				selection?.type === 'controller' && selection.id === c.id,
				`controller:${c.id}`,
				() => select({ type: 'controller', id: c.id }),
			),
		),
	)
	if (controllers.length === 0) {
		const empty = document.createElement('li')
		empty.className = 'empty'
		empty.textContent = 'None yet'
		list.append(empty)
	}
	renderSceneList()
	renderDots()
}

/** Status arrives ~30 times a second, so only touch the dots; rebuilding the lists would eat clicks */
function renderDots(): void {
	for (const dot of document.querySelectorAll<HTMLElement>('[data-status-for]')) {
		const [type, ...rest] = dot.dataset.statusFor!.split(':')
		const id = rest.join(':')
		const { tone, label } = type === 'camera' ? cameraTone(id) : controllerTone(id)
		dot.className = `status-dot ${tone}`
		dot.title = label
	}
}

function select(next: Selection): void {
	releaseAll()
	if (next?.type === 'settings' && selection?.type !== 'settings') void refreshProfiles()
	selection = next
	if (next?.type === 'camera' && next.id !== settings.activeCameraId) void api.selectCamera(next.id)
	formSource = ''
	renderAll()
}

// --- Camera view -----------------------------------------------------------------

function renderCameraView(): void {
	const camera = activeCamera()
	if (!camera) return

	$('#camera-name').textContent = camera.name
	const { tone, label } = cameraTone(camera.id)
	setPill($('#camera-status'), tone, label)
	renderDiagnosis(camera.id, tone === 'good')
	renderCameraExtras(camera.id)

	const drivers = settings.controllers.filter((c) => c.cameraId === camera.id && state.controllers[c.id])
	$('#camera-drivers').textContent = drivers.length ? `Driven by ${drivers.map((c) => c.name).join(', ')}` : ''
	$('#open-visca').hidden = protocolOf(camera.kind) !== 'visca'
	renderCameraTally(camera)
	renderCameraPanels(camera)
	renderCameraForm()
	renderCameraMotion()
}

function renderPresets(): void {
	const grid = $('#presets')
	grid.replaceChildren()
	for (let i = 1; i <= PRESET_COUNT; i++) {
		const button = document.createElement('button')
		button.className = 'button secondary'
		button.textContent = String(i)
		button.dataset.preset = String(i - 1)
		button.addEventListener('click', () => {
			const store = $<HTMLInputElement>('#store-mode').checked
			// VISCA presets are 0-based on the wire
			void api.cameraAction({ type: store ? 'presetSet' : 'presetRecall', preset: i - 1 })
			if (store) setStoreMode(false)
		})
		grid.append(button)
	}
	repaintPresetImages()
}

/** Light a button up briefly, starting over if it is already lit */
function flash(el: Element | null): void {
	if (!el) return
	el.classList.remove('flash')
	void (el as HTMLElement).offsetWidth
	el.classList.add('flash')
}

/** Show a one-off action that reached the camera on screen, whether a controller, the API or a click sent it */
function showCameraAction(action: CameraCommand): void {
	switch (action.type) {
		case 'presetRecall':
		case 'presetSet':
			return flash(document.querySelector(`#presets [data-preset="${action.preset}"]`))
		case 'autoFocus':
			return flash(document.querySelector(`[data-action="${action.enabled ? 'autoFocusOn' : 'autoFocusOff'}"]`))
		default:
			return flash(document.querySelector(`[data-action="${action.type}"]`))
	}
}

/** Light the arrows for the way the camera is being moved, from every controller and API client together */
function renderCameraMotion(): void {
	const camera = activeCamera()
	const motion = camera && state.motion[camera.id]
	// Zoom and focus speeds are one more than the limits, as in mapping.ts
	const top: Record<MotionChannel, number> = camera
		? { pan: camera.maxPan, tilt: camera.maxTilt, zoom: camera.maxZoom + 1, focus: camera.maxFocus + 1 }
		: { pan: 1, tilt: 1, zoom: 1, focus: 1 }
	for (const el of document.querySelectorAll<HTMLElement>('#camera-motion [data-motion]')) {
		const channel = el.dataset.motion as MotionChannel
		const value = (motion?.[channel] ?? 0) * Number(el.dataset.sign)
		el.classList.toggle('on', value > 0)
		el.style.setProperty('--level', String(value > 0 ? Math.min(value / Math.max(top[channel], 1), 1) : 0))
	}
}

/** Channels held down with the window's own controls, each +1 or -1, from the mouse and keys together */
const held = new Map<string, { channel: MotionChannel; sign: number }>()

function moveSpeed(): number {
	return Number($<HTMLInputElement>('#move-speed').value) / 100
}

/** Tell the engine what the window's controls add up to now */
function sendHeld(): void {
	const camera = activeCamera()
	if (!camera || held.size === 0) {
		void api.stopCamera()
		return
	}
	const fraction: Record<MotionChannel, number> = { pan: 0, tilt: 0, zoom: 0, focus: 0 }
	for (const { channel, sign } of held.values()) fraction[channel] = sign * moveSpeed()
	void api.moveCamera(camera.id, fraction)
}

function hold(key: string, channel: MotionChannel, sign: number): void {
	if (held.has(key)) return
	held.set(key, { channel, sign })
	sendHeld()
}

function release(key: string): void {
	if (held.delete(key)) sendHeld()
}

function releaseAll(): void {
	if (held.size === 0) return
	held.clear()
	sendHeld()
}

const ARROW_KEYS: Record<string, [MotionChannel, number]> = {
	ArrowUp: ['tilt', 1],
	ArrowDown: ['tilt', -1],
	ArrowLeft: ['pan', -1],
	ArrowRight: ['pan', 1],
}

function setupMoveControls(): void {
	for (const el of document.querySelectorAll<HTMLElement>('#camera-motion [data-motion]')) {
		const channel = el.dataset.motion as MotionChannel
		const sign = Number(el.dataset.sign)
		const key = `pointer:${channel}:${sign}`
		el.addEventListener('pointerdown', (e) => {
			if (e.button !== 0) return
			// Keep hearing about this press even if the pointer slides off the button
			el.setPointerCapture(e.pointerId)
			hold(key, channel, sign)
		})
		for (const type of ['pointerup', 'pointercancel', 'lostpointercapture'] as const)
			el.addEventListener(type, () => release(key))
	}

	const speed = $<HTMLInputElement>('#move-speed')
	speed.addEventListener('input', () => {
		$('#move-speed-value').textContent = `${speed.value}%`
		if (held.size) sendHeld()
	})

	document.addEventListener('keydown', (e) => {
		const arrow = ARROW_KEYS[e.key]
		if (!arrow || selection?.type !== 'camera' || isTyping(e.target)) return
		e.preventDefault()
		hold(`key:${e.key}`, ...arrow)
	})
	document.addEventListener('keyup', (e) => release(`key:${e.key}`))
	// A release that happens elsewhere never arrives, so stop rather than run on
	window.addEventListener('blur', releaseAll)
	document.addEventListener('visibilitychange', () => document.hidden && releaseAll())
}

/** Arrow keys and number keys belong to a field that has focus */
function isTyping(target: EventTarget | null): boolean {
	return (
		target instanceof HTMLInputElement || target instanceof HTMLSelectElement || target instanceof HTMLTextAreaElement
	)
}

function setStoreMode(on: boolean): void {
	$<HTMLInputElement>('#store-mode').checked = on
	document.body.classList.toggle('store-mode', on)
}

const form = $<HTMLFormElement>('#camera-form')
const field = <T extends HTMLInputElement | HTMLSelectElement>(name: string) => form.elements.namedItem(name) as T

const protocolOf = (kind: string): Protocol => kinds[kind]?.protocol ?? 'visca'
const LIMITS = ['maxPan', 'maxTilt', 'maxZoom', 'maxFocus'] as const

/** The profile picked, while the limits still match it; otherwise the first profile that matches */
function matchingProfile(camera: CameraConfig): string {
	const matches = (p: CameraProfile) =>
		p.protocol === protocolOf(camera.kind) &&
		p.maxPan === camera.maxPan &&
		p.maxTilt === camera.maxTilt &&
		p.maxZoom === camera.maxZoom &&
		p.maxFocus === camera.maxFocus
	const picked = profiles[camera.profile]
	if (picked && matches(picked)) return camera.profile
	return Object.keys(profiles).find((id) => matches(profiles[id]!)) ?? ''
}

function showTransportFields(kind: string): void {
	const serial = kinds[kind]?.serial ?? false
	const maxAddress = kinds[kind]?.maxAddress ?? 1
	for (const el of form.querySelectorAll<HTMLElement>('[data-for="ip"]')) el.hidden = serial
	for (const el of form.querySelectorAll<HTMLElement>('[data-for="serial"]')) el.hidden = !serial
	for (const el of form.querySelectorAll<HTMLElement>('[data-for="address"]')) el.hidden = maxAddress <= 1
	field<HTMLInputElement>('address').max = String(maxAddress)
	for (const el of form.querySelectorAll<HTMLElement>('[data-for="login"]')) el.hidden = !kinds[kind]?.login
	for (const el of form.querySelectorAll<HTMLElement>('[data-for="onvif"]')) el.hidden = protocolOf(kind) !== 'onvif'

	// Speed profiles and ranges belong to the protocol
	const protocol = protocolOf(kind)
	for (const option of field<HTMLSelectElement>('profile').options)
		option.hidden = option.value !== '' && profiles[option.value]?.protocol !== protocol
	for (const key of LIMITS) {
		const [min, max] = limitRanges[protocol][key]
		const input = field<HTMLInputElement>(key)
		input.min = String(min)
		input.max = String(max)
	}
}

function applyProfile(p: CameraProfile): void {
	for (const key of LIMITS) field(key).value = String(p[key])
}

async function fillSerialPorts(selected: string): Promise<void> {
	const select = field<HTMLSelectElement>('serialPath')
	const ports = (await api.listSerialPorts()) as { path: string; label: string }[]
	select.replaceChildren(new Option('Choose a port…', ''))
	for (const p of ports) select.append(new Option(p.label ? `${p.path} (${p.label})` : p.path, p.path))
	if (selected && !ports.some((p) => p.path === selected))
		select.append(new Option(`${selected} (not found)`, selected))
	select.value = selected
}

/** What the form was last filled from, so unrelated saves don't wipe unsaved edits */
let formSource = ''
/** The protocol picked in the form, saved or not */
let formKind = ''

function renderCameraForm(): void {
	const camera = activeCamera()
	if (!camera) return

	const source = JSON.stringify(camera)
	if (source === formSource) return
	formSource = source

	field('name').value = camera.name
	field('kind').value = camera.kind
	formKind = camera.kind
	field('host').value = camera.host
	field('port').value = String(camera.port)
	field('baudRate').value = String(camera.baudRate)
	field('address').value = String(camera.address)
	field('username').value = camera.username
	field('password').value = camera.password
	field('maxPan').value = String(camera.maxPan)
	field('maxTilt').value = String(camera.maxTilt)
	field('maxZoom').value = String(camera.maxZoom)
	field('maxFocus').value = String(camera.maxFocus)
	field('sendInterval').value = String(camera.sendInterval)
	field('profile').value = matchingProfile(camera)
	showTransportFields(camera.kind)
	void fillSerialPorts(camera.serialPath)
	renderCameraNetwork()
}

function setupCameraForm(): void {
	const profileSelect = field<HTMLSelectElement>('profile')
	for (const [id, p] of Object.entries(profiles)) profileSelect.append(new Option(p.label, id))

	profileSelect.addEventListener('change', () => {
		const p = profiles[profileSelect.value]
		if (p) applyProfile(p)
	})

	const kindSelect = field<HTMLSelectElement>('kind')
	kindSelect.addEventListener('change', () => {
		const kind = kindSelect.value
		showTransportFields(kind)
		if (defaultPorts[kind]) field('port').value = String(defaultPorts[kind])
		field('sendInterval').value = String(kinds[kind]?.sendInterval ?? 20)
		// Another protocol's speeds mean something else entirely, so start from its first profile
		if (protocolOf(kind) !== protocolOf(formKind)) {
			const id = Object.keys(profiles).find((id) => profiles[id]!.protocol === protocolOf(kind))
			if (id) {
				profileSelect.value = id
				applyProfile(profiles[id]!)
			}
		}
		formKind = kind
	})

	form.addEventListener('submit', (e) => {
		e.preventDefault()
		const camera = activeCamera()
		if (!camera) return
		const value = (name: string) => field(name).value
		void api.saveCamera({
			...camera,
			name: value('name'),
			kind: value('kind'),
			host: value('host'),
			port: Number(value('port')),
			serialPath: value('serialPath'),
			baudRate: Number(value('baudRate')),
			address: Number(value('address')),
			username: value('username').trim(),
			password: value('password'),
			maxPan: Number(value('maxPan')),
			maxTilt: Number(value('maxTilt')),
			maxZoom: Number(value('maxZoom')),
			maxFocus: Number(value('maxFocus')),
			sendInterval: Number(value('sendInterval')),
			profile: value('profile'),
		})
	})

	$('#remove-camera').addEventListener('click', () => {
		const camera = activeCamera()
		if (camera && confirm(`Remove ${camera.name}?`)) void api.removeCamera(camera.id)
	})
	setupOnvifDiscovery()
}

/** WS-Discovery: list the ONVIF cameras that answer, and fill in the one picked */
function setupOnvifDiscovery(): void {
	const button = $<HTMLButtonElement>('#find-cameras')
	const list = $<HTMLSelectElement>('#found-cameras')
	const status = $('#find-status')
	let found: FoundCamera[] = []

	button.addEventListener('click', async () => {
		button.disabled = true
		list.hidden = true
		status.textContent = 'Looking…'
		try {
			found = (await api.discoverOnvif()) as FoundCamera[]
		} catch {
			found = []
		}
		button.disabled = false
		status.textContent = found.length ? '' : 'No ONVIF cameras answered'
		list.replaceChildren(
			new Option(`${found.length} found: choose one…`, ''),
			...found.map((c, i) => {
				const label = [c.name, c.hardware].filter(Boolean).join(' · ')
				return new Option(`${c.host}${c.port === 80 ? '' : `:${c.port}`}${label ? ` (${label})` : ''}`, String(i))
			}),
		)
		list.hidden = found.length === 0
	})

	list.addEventListener('change', () => {
		const camera = found[Number(list.value)]
		if (!list.value || !camera) return
		field('host').value = camera.host
		field('port').value = String(camera.port)
	})
}

// --- Controller view -------------------------------------------------------------

/** The live view is rebuilt when the controller or its assignments change, and updated in between */
let liveFor = ''

function renderControllerView(): void {
	const c = selectedController()
	if (!c) return
	const live = state.controllers[c.id]

	$('#controller-name').textContent = c.name
	const { tone, label } = controllerTone(c.id)
	setPill($('#controller-status'), tone, label)
	$('#forget-row').hidden = !!live

	const cameraSelect = $<HTMLSelectElement>('#controller-camera')
	cameraSelect.replaceChildren(
		new Option('No camera', ''),
		...settings.cameras.map((cam) => new Option(cam.name, cam.id)),
	)
	cameraSelect.value = c.cameraId ?? ''

	renderLayoutPicker(c)
	renderAxisRows(c)
	renderButtonRows(c)
	liveFor = ''
	renderLive()
}

function axesOf(c: ControllerSettings): { id: string; label: string }[] {
	const live = state.controllers[c.id]
	return live?.info.axes ?? Object.keys(c.axes).map((id) => ({ id, label: id }))
}

function buttonsOf(c: ControllerSettings): { id: string; label: string }[] {
	const live = state.controllers[c.id]
	return live?.info.buttons ?? Object.keys(c.buttons).map((id) => ({ id, label: id }))
}

function renderLayoutPicker(c: ControllerSettings): void {
	const select = $<HTMLSelectElement>('#layout')
	const axisIds = Object.keys(c.axes)
	// As layoutsFor in mapping.ts: only layouts the controller has every axis for, using the most of them
	const fits = Object.entries(layouts[c.kind] ?? {}).filter(([, l]) =>
		Object.keys(l.actions).every((a) => axisIds.includes(a)),
	)
	const most = Math.max(0, ...fits.map(([, l]) => Object.keys(l.actions).length))
	const options = fits.filter(([, l]) => Object.keys(l.actions).length === most)
	// The user's saved assignments for this kind of controller, if they fit its axes
	const saved = settings.savedLayouts.filter(
		(l) => l.kind === c.kind && Object.keys(l.axes).every((a) => axisIds.includes(a)),
	)
	const savedGroup = document.createElement('optgroup')
	savedGroup.label = 'Saved'
	savedGroup.append(...saved.map((l) => new Option(l.name, `saved:${l.id}`)))
	select.replaceChildren(
		new Option('Custom', ''),
		...options.map(([id, l]) => new Option(l.label, id)),
		...(saved.length ? [savedGroup] : []),
	)
	// A saved layout matches when every axis is as saved, tuning too; a built-in one on the actions alone
	const same = (a: AxisMapping | undefined, b: AxisMapping | undefined) =>
		JSON.stringify(a ?? { action: 'none' }) === JSON.stringify(b ?? { action: 'none' })
	const savedMatch = saved.find((l) =>
		axisIds.every((axis) => (l.axes[axis] ? same(l.axes[axis], c.axes[axis]) : c.axes[axis].action === 'none')),
	)
	select.value = savedMatch
		? `saved:${savedMatch.id}`
		: (options.find(([, l]) => axisIds.every((axis) => (l.actions[axis] ?? 'none') === c.axes[axis].action))?.[0] ?? '')
	$('#delete-layout').hidden = !savedMatch
	const name = $<HTMLInputElement>('#layout-name')
	if (document.activeElement !== name) name.value = savedMatch?.name ?? ''
}

const percent = (v: number) => `${Math.round(v * 100)}%`

function rangeInput(
	value: number,
	min: number,
	max: number,
	step: number,
	format: (v: number) => string,
	onChange: (v: number) => void,
): HTMLElement {
	const wrap = document.createElement('div')
	wrap.className = 'range'
	const input = document.createElement('input')
	input.type = 'range'
	input.min = String(min)
	input.max = String(max)
	input.step = String(step)
	input.value = String(value)
	const output = document.createElement('output')
	output.textContent = format(value)
	input.addEventListener('input', () => (output.textContent = format(Number(input.value))))
	input.addEventListener('change', () => onChange(Number(input.value)))
	wrap.append(input, output)
	return wrap
}

function renderAxisRows(c: ControllerSettings): void {
	const tbody = $<HTMLTableSectionElement>('#axis-rows')
	tbody.replaceChildren()

	for (const axis of axesOf(c)) {
		const m = c.axes[axis.id]
		if (!m) continue
		const row = tbody.insertRow()
		row.classList.toggle('unassigned', m.action === 'none')
		// Labels may wrap in a narrow window, but "Left stick ↔" shouldn't lose its arrow
		row.insertCell().textContent = axis.label.replace(/ (?=[↔↕]$)/, ' ')

		const select = document.createElement('select')
		for (const [value, text] of ACTIONS) select.append(new Option(text, value))
		select.value = m.action
		select.addEventListener('change', () => void api.assignAxis(c.id, axis.id, select.value))
		row.insertCell().append(select)

		const tune = (tuning: Partial<Omit<AxisMapping, 'action'>>) => void api.tuneAxis(c.id, axis.id, tuning)
		const invert = document.createElement('input')
		invert.type = 'checkbox'
		invert.checked = m.invert
		invert.addEventListener('change', () => tune({ invert: invert.checked }))
		row.insertCell().append(invert)

		row.insertCell().append(rangeInput(m.deadzone, 0, 0.3, 0.01, percent, (v) => tune({ deadzone: v })))
		row.insertCell().append(
			rangeInput(
				m.curve,
				1,
				3,
				0.1,
				(v) => v.toFixed(1),
				(v) => tune({ curve: v }),
			),
		)
		row.insertCell().append(rangeInput(m.maxSpeed, 0.1, 1, 0.05, percent, (v) => tune({ maxSpeed: v })))
	}
}

/** Button actions as select options: value is the JSON of the action */
function buttonActionOptions(): HTMLOptionElement[] {
	const option = (label: string, action: ButtonAction) => new Option(label, JSON.stringify(action))
	const group = (label: string, options: HTMLOptionElement[]) => {
		const g = document.createElement('optgroup')
		g.label = label
		g.append(...options)
		return g as unknown as HTMLOptionElement
	}
	return [
		option('Nothing', { type: 'none' }),
		group('Camera', [
			option('Next camera', { type: 'nextCamera' }),
			option('Previous camera', { type: 'previousCamera' }),
			...settings.cameras.map((cam) => option(`Switch to ${cam.name}`, { type: 'selectCamera', cameraId: cam.id })),
		]),
		group('Presets', [
			...Array.from({ length: BUTTON_PRESETS }, (_, i) =>
				option(`Recall preset ${i + 1}`, { type: 'presetRecall', preset: i }),
			),
			option('Home', { type: 'home' }),
		]),
		group('While held', [
			option('Zoom in', { type: 'hold', channel: 'zoom', direction: 1 }),
			option('Zoom out', { type: 'hold', channel: 'zoom', direction: -1 }),
			option('Focus far', { type: 'hold', channel: 'focus', direction: 1 }),
			option('Focus near', { type: 'hold', channel: 'focus', direction: -1 }),
		]),
		group('Focus', [
			option('One-push autofocus', { type: 'onePushFocus' }),
			option('Autofocus on', { type: 'autoFocus', enabled: true }),
			option('Autofocus off (manual)', { type: 'autoFocus', enabled: false }),
		]),
		group('Exposure', [
			option('Gain up', { type: 'gain', direction: 1 }),
			option('Gain down', { type: 'gain', direction: -1 }),
			option('Iris open', { type: 'iris', direction: 1 }),
			option('Iris close', { type: 'iris', direction: -1 }),
			option('Auto iris on', { type: 'autoIris', enabled: true }),
			option('Auto iris off (manual)', { type: 'autoIris', enabled: false }),
		]),
		group('Scenes and lock', [
			...settings.scenes.map((scene) => option(`Scene: ${scene.name}`, { type: 'scene', sceneId: scene.id })),
			option('Lock / unlock this camera', { type: 'toggleLock' }),
		]),
	]
}

function renderButtonRows(c: ControllerSettings): void {
	const buttons = buttonsOf(c)
	$('#button-panel').hidden = buttons.length === 0
	const tbody = $<HTMLTableSectionElement>('#button-rows')
	tbody.replaceChildren()

	for (const button of buttons) {
		const row = tbody.insertRow()
		row.insertCell().textContent = button.label
		const select = document.createElement('select')
		select.append(...buttonActionOptions())
		select.value = JSON.stringify(c.buttons[button.id] ?? { type: 'none' })
		select.addEventListener('change', () => void api.assignButton(c.id, button.id, JSON.parse(select.value)))
		row.insertCell().append(select)
	}
}

/** Pairs of axes shown together as a stick; anything else is a bar */
const STICKS: [string, string, string][] = [
	['leftX', 'leftY', 'Left stick'],
	['rightX', 'rightY', 'Right stick'],
]

function buildLive(c: ControllerSettings, live: ControllerState): void {
	const container = $('#live-inputs')
	container.replaceChildren()
	const axisIds = new Set(live.info.axes.map((a) => a.id))
	const role = (...ids: string[]) =>
		ids
			.map((id) => c.axes[id]?.action ?? 'none')
			.filter((a) => a !== 'none')
			.map((a) => ACTION_LABEL[a])
			.join(' / ') || '—'

	for (const [x, y, label] of STICKS) {
		if (!axisIds.has(x) || !axisIds.has(y)) continue
		axisIds.delete(x)
		axisIds.delete(y)
		const figure = document.createElement('figure')
		figure.className = 'stick'
		figure.innerHTML = `<div class="stick-pad"><span class="dot" data-x="${x}" data-y="${y}"></span></div>`
		const caption = document.createElement('figcaption')
		caption.textContent = label
		const roleEl = document.createElement('span')
		roleEl.className = 'role'
		roleEl.textContent = role(x, y)
		caption.append(roleEl)
		figure.append(caption)
		container.append(figure)
	}

	for (const axis of live.info.axes.filter((a) => axisIds.has(a.id))) {
		const figure = document.createElement('figure')
		figure.className = 'wheel'
		figure.innerHTML = `<div class="wheel-track"><span class="bar" data-axis="${axis.id}"></span></div>`
		const caption = document.createElement('figcaption')
		caption.textContent = axis.label.replace(/\s*\(.*\)$/, '')
		const roleEl = document.createElement('span')
		roleEl.className = 'role'
		roleEl.textContent = role(axis.id)
		caption.append(roleEl)
		figure.append(caption)
		container.append(figure)
	}

	const buttons = $('#live-buttons')
	buttons.replaceChildren(
		...live.info.buttons.map((b) => {
			const chip = document.createElement('span')
			chip.className = 'chip'
			chip.dataset.button = b.id
			chip.textContent = b.label
			return chip
		}),
	)
}

function renderLive(): void {
	const c = selectedController()
	if (!c) return
	const live = state.controllers[c.id]
	$('#controller-view').classList.toggle('offline', !live)
	if (!live) {
		$('#live-inputs').replaceChildren()
		$('#live-buttons').replaceChildren()
		for (const ch of CHANNELS) $(`#speed-${ch}`).textContent = '0'
		return
	}

	const key = JSON.stringify([c.id, c.axes, live.info])
	if (key !== liveFor) {
		liveFor = key
		buildLive(c, live)
	}

	const axes = live.input.axes
	for (const dot of document.querySelectorAll<HTMLElement>('#live-inputs .dot')) {
		// Up is positive on the controller, but down is positive on screen
		dot.style.transform = `translate(${(axes[dot.dataset.x!] ?? 0) * 61}px, ${-(axes[dot.dataset.y!] ?? 0) * 61}px)`
	}
	for (const bar of document.querySelectorAll<HTMLElement>('#live-inputs .bar')) {
		const value = axes[bar.dataset.axis!] ?? 0
		const half = Math.abs(value) * 50
		bar.style.height = `${half}%`
		bar.style.top = value >= 0 ? `${50 - half}%` : '50%'
	}
	for (const chip of document.querySelectorAll<HTMLElement>('#live-buttons .chip')) {
		chip.classList.toggle('on', !!live.input.buttons[chip.dataset.button!])
	}
	for (const channel of CHANNELS) {
		const value = live.motion[channel]
		$(`#speed-${channel}`).textContent = value === 0 ? '0' : `${value > 0 ? '+' : '−'}${Math.abs(value)}`
	}
}

function setupControllerView(): void {
	$<HTMLSelectElement>('#controller-camera').addEventListener('change', (e) => {
		const c = selectedController()
		if (c) void api.setControllerCamera(c.id, (e.target as HTMLSelectElement).value || null)
	})
	$<HTMLFormElement>('#save-layout').addEventListener('submit', (e) => {
		e.preventDefault()
		const c = selectedController()
		const name = $<HTMLInputElement>('#layout-name')
		if (!c || !name.value.trim()) return name.focus()
		name.blur()
		void api.saveLayout(c.id, name.value.trim())
	})
	$('#delete-layout').addEventListener('click', () => {
		const value = $<HTMLSelectElement>('#layout').value
		const layout = settings.savedLayouts.find((l) => `saved:${l.id}` === value)
		if (layout && confirm(`Delete the saved layout "${layout.name}"?`)) void api.deleteLayout(value)
	})
	$<HTMLSelectElement>('#layout').addEventListener('change', (e) => {
		const c = selectedController()
		const value = (e.target as HTMLSelectElement).value
		if (c && value) void api.applyLayout(c.id, value)
	})
	$('#forget-controller').addEventListener('click', () => {
		const c = selectedController()
		if (c && confirm(`Forget ${c.name} and its assignments?`)) {
			void api.forgetController(c.id)
			selection = settings.activeCameraId ? { type: 'camera', id: settings.activeCameraId } : undefined
		}
	})
}

// --- Settings view ---------------------------------------------------------------

const apiForm = $<HTMLFormElement>('#api-form')
const apiField = (name: string) => apiForm.elements.namedItem(name) as HTMLInputElement
let apiFormSource = ''

function renderSettingsView(): void {
	const source = JSON.stringify(settings.api)
	if (source !== apiFormSource) {
		apiFormSource = source
		apiField('enabled').checked = settings.api.enabled
		apiField('port').value = String(settings.api.port)
		apiField('allowRemote').checked = settings.api.allowRemote
	}
	renderApiStatus()
	renderTallySettings()
	renderOnAirForm()
	renderLanguage()
	renderFollow()
	renderPanelPicks()
	renderVideoForm()
	renderVideoStatus()
}

const tallyForm = $<HTMLFormElement>('#tally-form')
const tallyHostField = () => tallyForm.elements.namedItem('atemHost') as HTMLInputElement
const tallyAuxField = () => tallyForm.elements.namedItem('aux') as HTMLSelectElement
let tallyFormSource: string | undefined

function renderTallySettings(): void {
	const count = Math.max(tallyStatus.aux.length, settings.tally.aux, tallyStatus.connected ? 0 : 6)
	const source = JSON.stringify([settings.tally.atemHost, settings.tally.aux, count])
	if (source !== tallyFormSource) {
		tallyFormSource = source
		tallyHostField().value = settings.tally.atemHost
		const options = [new Option("Nothing: leave the ATEM's outputs alone", '0')]
		for (let i = 1; i <= count; i++) options.push(new Option(`Aux ${i}`, String(i)))
		tallyAuxField().replaceChildren(...options)
		tallyAuxField().value = String(settings.tally.aux)
	}
	const s = tallyStatus
	if (!settings.tally.atemHost) setPill($('#tally-status'), '', 'Off')
	else if (s.connected) setPill($('#tally-status'), 'good', s.model ?? 'Connected')
	else if (s.error) setPill($('#tally-status'), 'bad', s.error)
	else setPill($('#tally-status'), 'warn', 'Connecting…')
}

function renderApiStatus(): void {
	const s = apiStatus
	if (!settings.api.enabled) setPill($('#api-status'), '', 'Off')
	else if (s.error) setPill($('#api-status'), 'bad', s.error)
	else if (s.listening) setPill($('#api-status'), 'good', `${s.clients} ${s.clients === 1 ? 'client' : 'clients'}`)
	else setPill($('#api-status'), 'warn', 'Starting…')

	$('#api-detail').textContent = s.listening
		? `Listening on ${s.url}${settings.api.allowRemote ? '' : ' (this computer only)'}`
		: ''
	const key = JSON.stringify([settings.api, s.listening, networkStatus.networks])
	if (key !== remoteUrlsFor) {
		remoteUrlsFor = key
		void (api.call('remote:url') as Promise<string[]>).then((urls) => {
			$('#remote-urls').replaceChildren(
				...(s.listening ? urls : []).map((url) => {
					const li = document.createElement('li')
					li.textContent = url
					return li
				}),
			)
		})
	}
}
let remoteUrlsFor = ''

function setupSettingsView(): void {
	$('#open-settings').addEventListener('click', () => select({ type: 'settings' }))
	$<HTMLSelectElement>('#tally-follow').addEventListener('change', (e) => {
		const select = e.target as HTMLSelectElement
		select.blur()
		void api.saveTally({ follow: select.value })
	})
	tallyForm.addEventListener('submit', (e) => {
		e.preventDefault()
		void api.saveTally({ atemHost: tallyHostField().value, aux: Number(tallyAuxField().value) })
	})
	$<HTMLSelectElement>('#camera-panel-address').addEventListener('focus', () => {
		// Addresses come and go with the network: list them afresh
		void api.panelAddresses().then((list: unknown) => {
			localAddresses = list as typeof localAddresses
		})
	})
	/** Add or remove an address of this Mac, then list the addresses afresh */
	const changeAddress = async (busy: string, call: () => Promise<{ address?: string; error?: string }>) => {
		const camera = activeCamera()
		if (!camera || panelAddressBusy) return
		panelAddressBusy = busy
		renderCameraPanels(camera)
		const result = await call()
		localAddresses = (await api.panelAddresses()) as typeof localAddresses
		panelAddressBusy = ''
		const now = activeCamera()
		if (now) renderCameraPanels(now)
		if (result.error && result.error !== 'Cancelled') alert(result.error)
	}
	$('#camera-panel-new').addEventListener('click', () => {
		const camera = activeCamera()
		if (camera) void changeAddress('Finding a free address…', () => api.newPanelAddress(camera.id))
	})
	$('#camera-panel-remove').addEventListener('click', () => {
		const camera = activeCamera()
		const address = camera && settings.panels[camera.id]
		if (
			camera &&
			address &&
			confirm(`Take ${address} away from this Mac? The panel can then no longer reach ${camera.name} there.`)
		)
			void changeAddress('Removing…', () => api.removePanelAddress(camera.id))
	})
	$<HTMLSelectElement>('#camera-panel-address').addEventListener('change', (e) => {
		const camera = activeCamera()
		const address = (e.target as HTMLSelectElement).value
		;(e.target as HTMLSelectElement).blur()
		if (camera) void api.setPanelAddress(camera.id, address)
	})
	$<HTMLSelectElement>('#camera-atem-input').addEventListener('change', (e) => {
		const camera = activeCamera()
		const input = Number((e.target as HTMLSelectElement).value)
		if (camera) void api.setTallyInput(camera.id, input || null)
	})
	apiForm.addEventListener('submit', (e) => {
		e.preventDefault()
		void api.saveApi({
			enabled: apiField('enabled').checked,
			port: Number(apiField('port').value),
			allowRemote: apiField('allowRemote').checked,
		})
	})
}

// --- Video to controller ----------------------------------------------------------

const videoForm = $<HTMLFormElement>('#video-form')
const videoField = <T extends HTMLInputElement | HTMLSelectElement = HTMLInputElement>(name: string) =>
	videoForm.elements.namedItem(name) as T
let videoFormSource = ''
/** Capture devices the window can see itself, for when the capture isn't running */
let localDevices: string[] = []

function option(value: string, label: string): HTMLOptionElement {
	const o = document.createElement('option')
	o.value = value
	o.textContent = label
	return o
}

function videoDevices(): string[] {
	const names = new Set([...(videoStatus.capture.devices ?? []), ...localDevices])
	if (settings.video.device) names.add(settings.video.device)
	return [...names]
}

function renderVideoForm(force = false): void {
	const v = settings.video
	const source = JSON.stringify([v, videoDevices(), networkStatus.networks])
	if (source === videoFormSource && !force) return
	videoFormSource = source
	videoField('enabled').checked = v.enabled
	videoField<HTMLSelectElement>('device').replaceChildren(
		option('', 'First capture card'),
		...videoDevices().map((d) => option(d, d)),
	)
	videoField<HTMLSelectElement>('device').value = v.device
	videoField<HTMLSelectElement>('size').replaceChildren(
		...videoSizes.map((s) => option(`${s.width}x${s.height}`, `${s.width} × ${s.height}`)),
	)
	videoField<HTMLSelectElement>('size').value = `${v.width}x${v.height}`
	videoField<HTMLSelectElement>('fps').replaceChildren(...videoRates.map((r) => option(String(r), `${r} fps`)))
	videoField<HTMLSelectElement>('fps').value = String(v.fps)
	videoField('bitrate').value = String(v.bitrate)
	videoField('port').value = String(v.port)
	// One entry per interface: an interface with two addresses is still one choice
	const networks = [...new Map(networkStatus.networks.map((n) => [n.id, n])).values()]
	const choices = [option('', 'All networks'), ...networks.map((n) => option(n.id, networkLabel(n)))]
	if (v.network && !networks.some((n) => n.id === v.network))
		choices.push(option(v.network, `${v.network} (not connected)`))
	videoField<HTMLSelectElement>('network').replaceChildren(...choices)
	videoField<HTMLSelectElement>('network').value = v.network
}

function renderVideoStatus(): void {
	const { capture, server } = videoStatus
	const pill = $('#video-status')
	if (!settings.video.enabled) setPill(pill, '', 'Off')
	else if (server.error) setPill(pill, 'bad', server.error)
	else if (capture.state === 'error') setPill(pill, 'bad', 'Capture failed')
	else if (server.networkMissing) setPill(pill, 'warn', `${server.networkMissing} not connected`)
	else if (capture.state === 'running')
		setPill(pill, 'good', `${server.clients} ${server.clients === 1 ? 'viewer' : 'viewers'}`)
	else setPill(pill, 'warn', 'Starting…')

	const detail: string[] = []
	if (settings.video.enabled && capture.state === 'running' && capture.device)
		detail.push(`${capture.device}: ${capture.width} × ${capture.height}, ${capture.fps ?? 0} fps`)
	if (settings.video.enabled && capture.error) detail.push(capture.error)
	if (settings.video.enabled && server.networkMissing)
		detail.push(`The stream waits for ${server.networkMissing}; pick another network or connect it`)
	else if (settings.video.enabled && server.listening)
		detail.push('Open the first address in a browser on the controller (least delay), or the second in an RTSP player')
	$('#video-detail').textContent = detail.join('. ')

	// Per network: the browser page, then the RTSP address
	const shown = settings.video.enabled && server.listening
	const urls = shown ? server.viewerUrls.flatMap((viewer, i) => [viewer, server.urls[i]]) : []
	$('#video-urls').replaceChildren(
		...urls.map((url) => {
			const li = document.createElement('li')
			const code = document.createElement('code')
			code.textContent = url
			li.append(code)
			return li
		}),
	)
}

async function findLocalDevices(): Promise<void> {
	try {
		const all = await navigator.mediaDevices.enumerateDevices()
		localDevices = all.filter((d) => d.kind === 'videoinput' && d.label).map((d) => d.label)
	} catch {
		localDevices = []
	}
	if (selection?.type === 'settings') renderVideoForm()
}

function setupVideoForm(): void {
	videoForm.addEventListener('submit', (e) => {
		e.preventDefault()
		const [width, height] = videoField<HTMLSelectElement>('size').value.split('x').map(Number)
		void api.saveVideo({
			enabled: videoField('enabled').checked,
			device: videoField<HTMLSelectElement>('device').value,
			width,
			height,
			fps: Number(videoField<HTMLSelectElement>('fps').value),
			bitrate: Number(videoField('bitrate').value),
			port: Number(videoField('port').value),
			network: videoField<HTMLSelectElement>('network').value,
		})
	})
	navigator.mediaDevices?.addEventListener('devicechange', () => void findLocalDevices())
	void findLocalDevices()
}

// --- Wiring ----------------------------------------------------------------------

function renderAll(): void {
	// Fall back to something sensible if the selection went away
	if (selection?.type === 'controller' && !selectedController()) selection = undefined
	if (selection?.type === 'camera') {
		const { id } = selection
		if (!settings.cameras.some((c) => c.id === id)) selection = undefined
	}
	if (!selection && settings.activeCameraId) selection = { type: 'camera', id: settings.activeCameraId }

	$('#camera-view').hidden = selection?.type !== 'camera'
	$('#controller-view').hidden = selection?.type !== 'controller'
	$('#settings-view').hidden = selection?.type !== 'settings'
	$('#scenes-view').hidden = selection?.type !== 'scenes'
	$('#multiview-view').hidden = selection?.type !== 'multiview'
	$('#discovery-view').hidden = selection?.type !== 'discovery'
	$('#empty-view').hidden = !!selection
	setMultiview(selection?.type === 'multiview')
	for (const [id, type] of [
		['#open-settings', 'settings'],
		['#open-scenes', 'scenes'],
		['#open-multiview', 'multiview'],
		['#open-discovery', 'discovery'],
	] as const)
		$(id).classList.toggle('active', selection?.type === type)

	renderSidebar()
	if (selection?.type === 'camera') renderCameraView()
	if (selection?.type === 'controller') renderControllerView()
	if (selection?.type === 'settings') renderSettingsView()
	if (selection?.type === 'scenes') renderScenesView()
	if (selection?.type === 'multiview') renderMultiview()
	if (selection?.type === 'discovery') renderDiscovery()
}

function setupActions(): void {
	const addCamera = async () => {
		const next = (await api.addCamera({})) as Settings
		settings = next
		select({ type: 'camera', id: next.activeCameraId! })
	}
	$('#add-camera').addEventListener('click', () => void addCamera())
	$('#empty-add-camera').addEventListener('click', () => void addCamera())
	$('#open-visca').addEventListener('click', () => void api.openVisca(settings.activeCameraId))
	$<HTMLInputElement>('#store-mode').addEventListener('change', (e) =>
		setStoreMode((e.target as HTMLInputElement).checked),
	)

	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-action]')) {
		button.addEventListener('click', () => {
			const action = button.dataset.action
			if (action === 'autoFocusOn') void api.cameraAction({ type: 'autoFocus', enabled: true })
			else if (action === 'autoFocusOff') void api.cameraAction({ type: 'autoFocus', enabled: false })
			else void api.cameraAction({ type: action })
		})
	}

	// Number keys select cameras, unless typing into a field
	document.addEventListener('keydown', (e) => {
		if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return
		const n = Number(e.key)
		if (n >= 1 && n <= 9 && settings.cameras[n - 1]) select({ type: 'camera', id: settings.cameras[n - 1].id })
	})
}

async function main(): Promise<void> {
	const init = (await api.init()) as InitData
	settings = init.settings
	state = init.state
	profiles = init.profiles
	limitRanges = init.limitRanges
	defaultPorts = init.defaultPorts
	kinds = init.kinds
	layouts = init.layouts
	apiStatus = init.apiStatus
	tallyStatus = init.tallyStatus
	panelStatus = init.panelStatus
	localAddresses = init.localAddresses
	videoStatus = init.videoStatus
	networkStatus = init.networkStatus
	videoSizes = init.videoSizes
	videoRates = init.videoRates
	$('#version').textContent = `v${init.version}`
	const language = settings.ui.language
	startTranslating(language)

	setupCameraForm()
	setupControllerView()
	setupSettingsView()
	setupVideoForm()
	setupActions()
	setupSupport(() => settings.activeCameraId)
	setupExtras({
		settings: () => settings,
		state: () => state,
		tally: () => tallyStatus,
		protocolOf,
		show: (view) => select({ type: view }),
		showCamera: (id) => select({ type: 'camera', id }),
		presetCount: PRESET_COUNT,
	})
	setupDiscovery({
		settings: () => settings,
		networkStatus: () => networkStatus,
		localAddresses: () => localAddresses,
		defaultPorts: () => defaultPorts,
		showCamera: (id) => select({ type: 'camera', id }),
		showDiscovery: () => select({ type: 'discovery' }),
	})
	setupMoveControls()
	renderPresets()
	renderAll()
	startGamepadPolling()

	api.on('panel-status', (payload) => {
		panelStatus = payload as PanelStatus
		if (selection?.type === 'settings') {
			renderFollow()
			renderPanelPicks()
		}
		const camera = activeCamera()
		if (selection?.type === 'camera' && camera) renderCameraPanels(camera)
	})

	api.on('tally-status', (payload) => {
		tallyStatus = payload as AtemStatus
		renderSidebar()
		if (selection?.type === 'settings') {
			renderTallySettings()
			renderOnAirForm()
		}
		const camera = activeCamera()
		if (selection?.type === 'camera' && camera) {
			renderCameraTally(camera)
			renderCameraExtras(camera.id)
		}
		if (selection?.type === 'multiview') renderMultiview()
	})

	api.on('api-status', (payload) => {
		apiStatus = payload as ApiStatus
		if (selection?.type === 'settings') renderApiStatus()
	})

	api.on('video-status', (payload) => {
		videoStatus = payload as VideoStatus
		if (selection?.type === 'settings') {
			renderVideoForm()
			renderVideoStatus()
		}
	})

	api.on('network-status', (payload) => {
		networkStatus = payload as NetworkStatus
		renderSidebar()
		renderCameraNetwork()
		if (selection?.type === 'settings') renderVideoForm()
	})

	api.on('camera-action', (payload) => {
		const { cameraId, action } = payload as { cameraId: string; action: CameraCommand }
		if (selection?.type === 'camera' && selection.id === cameraId) showCameraAction(action)
	})

	api.on('settings', (payload) => {
		settings = payload as Settings
		// Another language: draw everything again from the start
		if (settings.ui.language !== language) {
			location.reload()
			return
		}
		renderAll()
	})

	let knownControllers = Object.keys(state.controllers).sort().join()
	api.on('state', (payload) => {
		state = payload as EngineState
		// A controller arriving or leaving changes the lists; otherwise just refresh what's live
		const controllers = Object.keys(state.controllers).sort().join()
		if (controllers !== knownControllers) {
			knownControllers = controllers
			renderAll()
			return
		}
		renderDots()
		if (selection?.type === 'camera') {
			const camera = activeCamera()
			if (camera) {
				const { tone, label } = cameraTone(camera.id)
				setPill($('#camera-status'), tone, label)
				renderDiagnosis(camera.id, tone === 'good')
			}
			renderCameraMotion()
		}
		if (selection?.type === 'controller') {
			const c = selectedController()
			if (c) {
				const { tone, label } = controllerTone(c.id)
				setPill($('#controller-status'), tone, label)
			}
			renderLive()
		}
	})
}

void main()
