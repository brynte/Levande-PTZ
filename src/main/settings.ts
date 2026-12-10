import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import {
	DEFAULT_AXIS,
	MOTION_CHANNELS,
	type AxisMapping,
	type ButtonAction,
	type ButtonMapping,
	type Mapping,
	type MotionChannel,
} from './mapping.js'
import { DEFAULT_PROFILE, LIMIT_RANGES, PROFILES, type CameraConfig } from './visca/camera.js'
import { DEFAULT_PORTS, KINDS, protocolOf, type TransportKind } from './visca/transports.js'
import type { ControllerKind } from './controllers/types.js'

/** Everything remembered about one physical controller, connected or not */
export interface ControllerSettings {
	id: string
	kind: ControllerKind
	/** As the controller last named itself, for showing it while disconnected */
	name: string
	/** The camera it drives, if any */
	cameraId: string | undefined
	axes: Mapping
	buttons: ButtonMapping
}

export interface ApiSettings {
	enabled: boolean
	port: number
	/** Listen on every network interface, not just this computer */
	allowRemote: boolean
}

export const DEFAULT_API: ApiSettings = { enabled: true, port: 8765, allowRemote: false }

/** Tally from an ATEM switcher, sent on to the cameras */
export interface TallySettings {
	/** The switcher's address; '' for no tally */
	atemHost: string
	/**
	 * Which ATEM input each camera is, by camera id. Kept apart from the camera's own settings, so
	 * picking one doesn't reconnect the camera.
	 */
	inputs: Record<string, number>
	/**
	 * The ATEM aux output (1-based) that feeds the capture card, made to follow the camera the DJI
	 * controller is on; 0 to leave the switcher's outputs alone
	 */
	aux: number
	/**
	 * Whose camera the picture to the controller (aux output, name and tally over it) follows: ''
	 * for the DJI controller's, or `panel:<address>` for the camera a hardware panel last drove
	 */
	follow: string
}

/** Picture from a capture card, served over RTSP for a controller with a screen to watch */
export interface VideoSettings {
	enabled: boolean
	/** The capture device by name, as the system lists it, e.g. "Cam Link 4K". Empty = the first one. */
	device: string
	width: number
	height: number
	fps: number
	/** Megabits per second */
	bitrate: number
	port: number
	/** The interface players reach the stream on, e.g. "en0"; empty = every network */
	network: string
}

export const VIDEO_SIZES = [
	{ width: 640, height: 360 },
	{ width: 960, height: 540 },
	{ width: 1280, height: 720 },
	{ width: 1920, height: 1080 },
] as const
export const VIDEO_RATES = [25, 30, 50, 60] as const

export const DEFAULT_VIDEO: VideoSettings = {
	enabled: false,
	device: '',
	width: 1280,
	height: 720,
	fps: 30,
	bitrate: 4,
	port: 8554,
	network: '',
}

export function sanitiseVideo(raw: Partial<VideoSettings> | undefined): VideoSettings {
	const v = raw ?? {}
	const size = VIDEO_SIZES.find((s) => s.width === v.width && s.height === v.height) ?? DEFAULT_VIDEO
	return {
		enabled: typeof v.enabled === 'boolean' ? v.enabled : DEFAULT_VIDEO.enabled,
		device: str(v.device, DEFAULT_VIDEO.device),
		width: size.width,
		height: size.height,
		fps: VIDEO_RATES.includes(v.fps as (typeof VIDEO_RATES)[number]) ? v.fps! : DEFAULT_VIDEO.fps,
		bitrate: num(v.bitrate, DEFAULT_VIDEO.bitrate, 0.5, 20),
		port: Math.round(num(v.port, DEFAULT_VIDEO.port, 1024, 65535)),
		network: str(v.network, DEFAULT_VIDEO.network),
	}
}

/** What happens to a camera while it is on program (live), by ATEM tally */
export interface OnAirSettings {
	/** Top speed while live, as a percentage of the usual; 100 = no change */
	speed: number
	/** The live camera can't be moved or recalled at all */
	lock: boolean
	/** Presets and Home can't be recalled on the live camera; small moves still can */
	protectPresets: boolean
}

export const DEFAULT_ON_AIR: OnAirSettings = { speed: 100, lock: false, protectPresets: false }

/** Several cameras to presets at once */
export interface Scene {
	id: string
	name: string
	/** 0-based preset by camera id */
	presets: Record<string, number>
}

/** How the window looks and acts */
export interface UiSettings {
	language: 'sv' | 'en'
	/** What a click in the multiview picks the camera for: '' the window, else a controller id */
	multiviewTarget: string
}

export const DEFAULT_UI: UiSettings = { language: 'sv', multiviewTarget: '' }

/** A controller's stick assignments as the user saved them under a name */
export interface SavedLayout {
	id: string
	name: string
	kind: ControllerKind
	/** Every axis's action and tuning, by axis id */
	axes: Mapping
}

export interface Settings {
	/** The WebSocket API, for Companion and other remote control */
	api: ApiSettings
	video: VideoSettings
	tally: TallySettings
	/**
	 * Each camera's panel address, by camera id: one of this computer's IP addresses, which hardware
	 * controllers (AW-RP60, RC-IP100, RM-IP500) are given as the camera's address
	 */
	panels: Record<string, string>
	cameras: CameraConfig[]
	/** The camera the window is showing, and the one on-screen presets act on */
	activeCameraId: string | undefined
	controllers: ControllerSettings[]
	/** Stick assignments saved by the user, with their tuning, for any controller of the same kind */
	savedLayouts: SavedLayout[]
	onAir: OnAirSettings
	/** Cameras locked by hand: nothing moves them until unlocked */
	locked: string[]
	scenes: Scene[]
	/** A picture URL per camera id, for preset images and the multiview; missing = worked out from the protocol */
	pictures: Record<string, string>
	ui: UiSettings
	/**
	 * Stick assignments from before controllers were set up one by one. The first DJI controller
	 * to connect takes them over.
	 */
	legacyDjiMapping: Mapping | undefined
}

const TRANSPORTS = Object.keys(KINDS) as TransportKind[]
const DJI_AXIS_IDS = ['leftX', 'leftY', 'rightX', 'rightY', 'leftWheel']
/** Axes renamed since: the DJI left wheel was `wheel` */
const RENAMED_AXES: Record<string, string> = { wheel: 'leftWheel' }

export function newCamera(partial: Partial<CameraConfig> = {}): CameraConfig {
	const kind = partial.kind ?? 'sony-udp'
	const profile = DEFAULT_PROFILE[protocolOf(kind)]
	const { label: _label, protocol: _protocol, ...limits } = PROFILES[profile]!
	return sanitiseCamera({
		id: randomUUID(),
		name: 'Camera',
		kind,
		host: '192.168.0.100',
		port: DEFAULT_PORTS[kind],
		serialPath: '',
		baudRate: 9600,
		address: 1,
		username: '',
		password: '',
		sendInterval: defaultSendInterval(kind),
		profile,
		...limits,
		...partial,
	})
}

const num = (value: unknown, fallback: number, min: number, max: number) => {
	const n = typeof value === 'number' ? value : Number(value)
	return Number.isFinite(n) ? Math.min(Math.max(n, min), max) : fallback
}
const str = (value: unknown, fallback: string) => (typeof value === 'string' ? value : fallback)

export function defaultSendInterval(kind: TransportKind): number {
	return KINDS[kind].sendInterval
}

export function sanitiseCamera(c: Partial<CameraConfig>): CameraConfig {
	const kind = TRANSPORTS.includes(c.kind as TransportKind) ? (c.kind as TransportKind) : 'sony-udp'
	const protocol = protocolOf(kind)
	const ranges = LIMIT_RANGES[protocol]
	const defaults = PROFILES[DEFAULT_PROFILE[protocol]]!
	const limit = (key: keyof typeof ranges) => Math.round(num(c[key], defaults[key], ...ranges[key]))
	return {
		id: str(c.id, randomUUID()),
		name: str(c.name, 'Camera'),
		kind,
		host: str(c.host, '').trim(),
		port: Math.round(num(c.port, DEFAULT_PORTS[kind], 0, 65535)),
		serialPath: str(c.serialPath, ''),
		baudRate: Math.round(num(c.baudRate, 9600, 1200, 115200)),
		// Fixed at 1 for most kinds; a VISCA serial chain and a KXWell panel use the others
		address: Math.round(num(c.address, 1, 1, KINDS[kind].maxAddress)),
		username: KINDS[kind].login ? str(c.username, '') : '',
		password: KINDS[kind].login ? str(c.password, '') : '',
		sendInterval: Math.round(num(c.sendInterval, defaultSendInterval(kind), 5, 500)),
		maxPan: limit('maxPan'),
		maxTilt: limit('maxTilt'),
		maxZoom: limit('maxZoom'),
		maxFocus: limit('maxFocus'),
		profile: typeof c.profile === 'string' && PROFILES[c.profile]?.protocol === protocol ? c.profile : '',
	}
}

function sanitiseAxisMapping(m: Partial<AxisMapping> | undefined): AxisMapping {
	const action = m?.action === 'none' || MOTION_CHANNELS.includes(m?.action as MotionChannel) ? m!.action! : 'none'
	return {
		action,
		invert: typeof m?.invert === 'boolean' ? m.invert : DEFAULT_AXIS.invert,
		deadzone: num(m?.deadzone, DEFAULT_AXIS.deadzone, 0, 0.5),
		saturation: num(m?.saturation, DEFAULT_AXIS.saturation, 0, 0.3),
		curve: num(m?.curve, DEFAULT_AXIS.curve, 0.5, 4),
		maxSpeed: num(m?.maxSpeed, DEFAULT_AXIS.maxSpeed, 0.05, 1),
	}
}

/** Sanitise each axis, and keep each camera movement on one axis only (the first that has it) */
export function sanitiseMapping(m: unknown): Mapping {
	const raw = m && typeof m === 'object' ? (m as Record<string, Partial<AxisMapping>>) : {}
	const input = Object.fromEntries(
		Object.entries(raw).map(([axis, value]) => [
			RENAMED_AXES[axis] && !(RENAMED_AXES[axis]! in raw) ? RENAMED_AXES[axis]! : axis,
			value,
		]),
	)
	const out: Mapping = {}
	const taken = new Set<MotionChannel>()
	for (const [axis, value] of Object.entries(input)) {
		const axisMapping = sanitiseAxisMapping(value)
		if (axisMapping.action !== 'none') {
			if (taken.has(axisMapping.action)) axisMapping.action = 'none'
			else taken.add(axisMapping.action)
		}
		out[axis] = axisMapping
	}
	return out
}

function sanitiseButtonAction(
	a: Partial<ButtonAction> | undefined,
	cameraIds: Set<string>,
	sceneIds: Set<string>,
): ButtonAction {
	switch (a?.type) {
		case 'nextCamera':
		case 'previousCamera':
		case 'home':
		case 'onePushFocus':
		case 'toggleLock':
			return { type: a.type }
		case 'scene': {
			const sceneId = (a as { sceneId?: unknown }).sceneId
			return typeof sceneId === 'string' && sceneIds.has(sceneId) ? { type: 'scene', sceneId } : { type: 'none' }
		}
		case 'selectCamera': {
			const cameraId = (a as { cameraId?: unknown }).cameraId
			return typeof cameraId === 'string' && cameraIds.has(cameraId)
				? { type: 'selectCamera', cameraId }
				: { type: 'none' }
		}
		case 'presetRecall':
			return { type: 'presetRecall', preset: Math.round(num((a as { preset?: unknown }).preset, 0, 0, 255)) }
		case 'autoFocus':
			return { type: 'autoFocus', enabled: (a as { enabled?: unknown }).enabled !== false }
		case 'gain':
		case 'iris':
			return { type: a.type, direction: (a as { direction?: unknown }).direction === -1 ? -1 : 1 }
		case 'autoIris':
			return { type: 'autoIris', enabled: (a as { enabled?: unknown }).enabled !== false }
		case 'hold': {
			const { channel, direction } = a as { channel?: unknown; direction?: unknown }
			return MOTION_CHANNELS.includes(channel as MotionChannel)
				? { type: 'hold', channel: channel as MotionChannel, direction: direction === -1 ? -1 : 1 }
				: { type: 'none' }
		}
		default:
			return { type: 'none' }
	}
}

/** What to call a remembered controller that somehow lost its name */
const CONTROLLER_NAMES: Record<ControllerKind, string> = {
	dji: 'DJI controller',
	gamepad: 'Gamepad',
	spacemouse: 'SpaceMouse',
}

function sanitiseController(
	c: Partial<ControllerSettings>,
	cameraIds: Set<string>,
	sceneIds: Set<string>,
): ControllerSettings | undefined {
	const kind = c.kind
	if (typeof c.id !== 'string' || !kind || !Object.hasOwn(CONTROLLER_NAMES, kind)) return undefined
	const buttons: ButtonMapping = {}
	for (const [button, action] of Object.entries(c.buttons ?? {}))
		buttons[button] = sanitiseButtonAction(action, cameraIds, sceneIds)
	return {
		id: c.id,
		kind,
		name: str(c.name, CONTROLLER_NAMES[kind]),
		cameraId: typeof c.cameraId === 'string' && cameraIds.has(c.cameraId) ? c.cameraId : undefined,
		axes: sanitiseMapping(c.axes),
		buttons,
	}
}

/**
 * The very first version kept one mapping keyed by camera movement, each naming the axis that
 * drove it: `{ pan: { source: 'rightX', ... } }`. Turn that around into the per-axis form.
 */
function migrateLegacyMapping(m: unknown): Mapping | undefined {
	if (!m || typeof m !== 'object') return undefined
	const record = m as Record<string, Record<string, unknown> | undefined>
	const perMovement = MOTION_CHANNELS.some((c) => typeof record[c]?.source === 'string')
	if (!perMovement) return sanitiseMapping(record)

	const out: Record<string, Partial<AxisMapping>> = {}
	for (const channel of MOTION_CHANNELS) {
		const { source, ...tuning } = (record[channel] ?? {}) as { source?: string } & Partial<AxisMapping>
		const axis = source && (RENAMED_AXES[source] ?? source)
		if (axis && DJI_AXIS_IDS.includes(axis) && !out[axis]) out[axis] = { ...tuning, action: channel }
	}
	return sanitiseMapping(out)
}

function sanitisePanels(raw: unknown, cameraIds: Set<string>): Record<string, string> {
	const panels: Record<string, string> = {}
	const taken = new Set<string>()
	for (const [cameraId, address] of Object.entries((raw ?? {}) as Record<string, unknown>)) {
		const a = typeof address === 'string' ? address.trim() : ''
		// One camera per address
		if (!cameraIds.has(cameraId) || !/^\d{1,3}(\.\d{1,3}){3}$/.test(a) || taken.has(a)) continue
		taken.add(a)
		panels[cameraId] = a
	}
	return panels
}

function sanitiseTally(raw: Partial<TallySettings> | undefined, cameraIds: Set<string>): TallySettings {
	const inputs: Record<string, number> = {}
	for (const [cameraId, input] of Object.entries(raw?.inputs ?? {}))
		if (cameraIds.has(cameraId) && Number.isInteger(input) && input > 0 && input < 1000) inputs[cameraId] = input
	const follow = str(raw?.follow, '')
	return {
		atemHost: str(raw?.atemHost, '').trim(),
		inputs,
		aux: Math.round(num(raw?.aux, 0, 0, 24)),
		follow: /^panel:\d{1,3}(\.\d{1,3}){3}$/.test(follow) ? follow : '',
	}
}

function sanitiseSavedLayouts(raw: unknown): SavedLayout[] {
	if (!Array.isArray(raw)) return []
	return raw
		.filter((l): l is SavedLayout => !!l && typeof l === 'object' && Object.hasOwn(CONTROLLER_NAMES, l.kind))
		.map((l) => ({
			id: str(l.id, randomUUID()),
			name: str(l.name, 'Saved layout').trim().slice(0, 60) || 'Saved layout',
			kind: l.kind,
			axes: sanitiseMapping(l.axes),
		}))
		.filter((l) => Object.keys(l.axes).length > 0)
}

function sanitiseOnAir(raw: Partial<OnAirSettings> | undefined): OnAirSettings {
	return {
		speed: Math.round(num(raw?.speed, DEFAULT_ON_AIR.speed, 10, 100)),
		lock: raw?.lock === true,
		protectPresets: raw?.protectPresets === true,
	}
}

function sanitiseScenes(raw: unknown, cameraIds: Set<string>): Scene[] {
	if (!Array.isArray(raw)) return []
	const seen = new Set<string>()
	const out: Scene[] = []
	for (const s of raw as Partial<Scene>[]) {
		if (!s || typeof s !== 'object') continue
		const id = str(s.id, randomUUID())
		if (seen.has(id)) continue
		seen.add(id)
		const presets: Record<string, number> = {}
		for (const [cameraId, preset] of Object.entries(s.presets ?? {}))
			if (cameraIds.has(cameraId) && Number.isInteger(preset) && preset >= 0 && preset <= 255)
				presets[cameraId] = preset
		out.push({ id, name: str(s.name, 'Scene').trim().slice(0, 60) || 'Scene', presets })
	}
	return out
}

function sanitisePictures(raw: unknown, cameraIds: Set<string>): Record<string, string> {
	const out: Record<string, string> = {}
	for (const [cameraId, url] of Object.entries((raw ?? {}) as Record<string, unknown>))
		if (cameraIds.has(cameraId) && typeof url === 'string' && /^https?:\/\//.test(url.trim()))
			out[cameraId] = url.trim()
	return out
}

function sanitiseUi(raw: Partial<UiSettings> | undefined): UiSettings {
	return {
		language: raw?.language === 'en' ? 'en' : 'sv',
		multiviewTarget: str(raw?.multiviewTarget, ''),
	}
}

export function sanitiseSettings(raw: Partial<Settings> & { mapping?: unknown }): Settings {
	const cameras = Array.isArray(raw.cameras) ? raw.cameras.map(sanitiseCamera) : []
	const cameraIds = new Set(cameras.map((c) => c.id))
	const scenes = sanitiseScenes(raw.scenes, cameraIds)
	const sceneIds = new Set(scenes.map((s) => s.id))
	const controllers = (Array.isArray(raw.controllers) ? raw.controllers : [])
		.map((c) => sanitiseController(c, cameraIds, sceneIds))
		.filter((c): c is ControllerSettings => c !== undefined)

	const api = (raw.api ?? {}) as Partial<ApiSettings>
	return {
		api: {
			enabled: typeof api.enabled === 'boolean' ? api.enabled : DEFAULT_API.enabled,
			port: Math.round(num(api.port, DEFAULT_API.port, 1024, 65535)),
			allowRemote: typeof api.allowRemote === 'boolean' ? api.allowRemote : DEFAULT_API.allowRemote,
		},
		video: sanitiseVideo(raw.video),
		tally: sanitiseTally(raw.tally, cameraIds),
		panels: sanitisePanels(raw.panels, cameraIds),
		cameras,
		activeCameraId: raw.activeCameraId && cameraIds.has(raw.activeCameraId) ? raw.activeCameraId : cameras[0]?.id,
		controllers,
		savedLayouts: sanitiseSavedLayouts(raw.savedLayouts),
		onAir: sanitiseOnAir(raw.onAir),
		locked: [...new Set(Array.isArray(raw.locked) ? raw.locked.filter((id) => cameraIds.has(id)) : [])],
		scenes,
		pictures: sanitisePictures(raw.pictures, cameraIds),
		ui: sanitiseUi(raw.ui),
		legacyDjiMapping: raw.legacyDjiMapping ? sanitiseMapping(raw.legacyDjiMapping) : migrateLegacyMapping(raw.mapping),
	}
}

/** How many daily copies of the settings are kept in the backups folder */
const BACKUPS_KEPT = 14

/** The backup file for a day: settings-2026-12-10.json */
export function backupName(day: Date): string {
	const pad = (n: number) => String(n).padStart(2, '0')
	return `settings-${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}.json`
}

/** Read settings from a file someone picked; throws a readable error when it is not settings */
export function parseSettingsFile(text: string): Settings {
	let raw: unknown
	try {
		raw = JSON.parse(text)
	} catch {
		throw new Error('The file is not a Levande PTZ settings file (not JSON)')
	}
	if (!raw || typeof raw !== 'object' || !Array.isArray((raw as Settings).cameras))
		throw new Error('The file is not a Levande PTZ settings file (no cameras)')
	return sanitiseSettings(raw as Partial<Settings>)
}

export class SettingsStore {
	readonly #file: string
	readonly #backups: string
	#settings: Settings
	/** Set when settings.json could not be read and something else was used */
	readonly recovered: string | undefined

	constructor(directory: string) {
		this.#file = path.join(directory, 'settings.json')
		this.#backups = path.join(directory, 'backups')
		const { settings, recovered } = this.#load()
		this.#settings = settings
		this.recovered = recovered
	}

	get backupDirectory(): string {
		return this.#backups
	}

	get(): Settings {
		return structuredClone(this.#settings)
	}

	update(change: (settings: Settings) => void): Settings {
		const next = structuredClone(this.#settings)
		change(next)
		this.#settings = sanitiseSettings(next)
		this.#save()
		return this.get()
	}

	/** Replace everything, e.g. from an imported file; what was there is backed up first */
	replace(settings: Settings): Settings {
		this.#backup(true)
		return this.update((s) => Object.assign(s, structuredClone(settings)))
	}

	/** The backups, newest first */
	backups(): string[] {
		try {
			return readdirSync(this.#backups)
				.filter((f) => /^settings-.*\.json$/.test(f))
				.sort()
				.reverse()
				.map((f) => path.join(this.#backups, f))
		} catch {
			return []
		}
	}

	#load(): { settings: Settings; recovered?: string } {
		if (!existsSync(this.#file)) return { settings: sanitiseSettings({}) }
		try {
			return { settings: sanitiseSettings(JSON.parse(readFileSync(this.#file, 'utf8'))) }
		} catch (error) {
			// Never overwrite a file we couldn't read: keep it aside, then take the newest backup
			const aside = `${this.#file}.broken-${Date.now()}`
			try {
				renameSync(this.#file, aside)
			} catch {
				// Leave it where it is
			}
			console.error(`settings.json could not be read (${(error as Error).message}); kept as ${path.basename(aside)}`)
			for (const backup of this.backups()) {
				try {
					const settings = sanitiseSettings(JSON.parse(readFileSync(backup, 'utf8')))
					console.warn(`Settings restored from ${path.basename(backup)}`)
					return { settings, recovered: path.basename(backup) }
				} catch {
					// Try an older one
				}
			}
			return { settings: sanitiseSettings({}), recovered: 'none' }
		}
	}

	#save(): void {
		mkdirSync(path.dirname(this.#file), { recursive: true })
		// Write then rename, so a crash mid-write can't leave a truncated file
		const temp = `${this.#file}.tmp`
		writeFileSync(temp, JSON.stringify(this.#settings, null, '\t'))
		renameSync(temp, this.#file)
		this.#backup(false)
	}

	/** One copy a day (or a timestamped one when `now`), the oldest beyond BACKUPS_KEPT removed */
	#backup(now: boolean): void {
		try {
			mkdirSync(this.#backups, { recursive: true })
			const day = backupName(new Date())
			const name = now ? day.replace('.json', `-${Date.now()}.json`) : day
			const target = path.join(this.#backups, name)
			if (!now && existsSync(target)) return
			// What is in use now, also when settings.json itself was unreadable and set aside
			writeFileSync(target, JSON.stringify(this.#settings, null, '\t'))
			for (const old of this.backups().slice(BACKUPS_KEPT)) rmSync(old, { force: true })
		} catch (error) {
			console.warn('Settings backup failed:', (error as Error).message)
		}
	}
}
