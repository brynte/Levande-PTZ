import { EventEmitter } from 'node:events'
import {
	Camera,
	STOPPED,
	type CameraCommand,
	type CameraConfig,
	type CameraStatus,
	type Motion,
} from './visca/camera.js'
import {
	HOLD_RAMP_MS,
	axesToMotion,
	buttonsToMotion,
	defaultAxis,
	defaultButtons,
	defaultLayout,
	layoutMapping,
	mergeMotion,
	type ButtonAction,
} from './mapping.js'
import { SettingsStore, type ControllerSettings, type Settings } from './settings.js'
import type { ControllerInfo, ControllerInput, ControllerSource } from './controllers/types.js'

export interface ControllerState {
	info: ControllerInfo
	/** False while the controller has gone quiet but not yet disconnected */
	live: boolean
	input: ControllerInput
	motion: Motion
}

export interface EngineState {
	/** Connected controllers only; settings.controllers also has the disconnected ones */
	controllers: Record<string, ControllerState>
	cameras: Record<string, CameraStatus>
	/** What each camera is being told to do right now, from all controllers and API clients */
	motion: Record<string, Motion>
}

/** A movement requested from outside (the API), as fractions of the camera's top speeds, -1..1 */
export type MotionFraction = Motion

export interface EngineEvents {
	state: [EngineState]
	settings: [Settings]
	/** A one-off action reached a camera, from a controller button, the window or the API */
	action: [cameraId: string, action: CameraAction]
	/** Something was kept from a camera: it is locked, or live with its presets protected */
	refused: [cameraId: string, reason: RefusedReason]
}

export type RefusedReason = 'locked' | 'live-locked' | 'live-preset'

/** Commands a locked camera still takes: they don't change the picture */
const PASSES_LOCK = new Set<CameraCommand['type']>(['tally'])

/** Speeds scaled down, anything moving still at least the slowest speed */
export function scaleMotion(motion: Motion, factor: number): Motion {
	if (factor >= 1) return motion
	const scale = (v: number) => (v === 0 ? 0 : Math.sign(v) * Math.max(1, Math.round(Math.abs(v) * factor)))
	return { pan: scale(motion.pan), tilt: scale(motion.tilt), zoom: scale(motion.zoom), focus: scale(motion.focus) }
}

/** Actions from the window rather than a controller, acting on the camera the window shows */
export type CameraAction = CameraCommand

/** Axes change at 50 Hz or more; the window does not need them that often */
const STATE_THROTTLE = 33

const EMPTY_INPUT: ControllerInput = { axes: {}, buttons: {} }

/** How often motion is worked out again while a held button eases up to speed */
const HOLD_RAMP_TICK = 50

/** How long any one part of shutting down may take */
const STOP_TIMEOUT = 1000

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T | undefined> {
	return Promise.race([
		promise,
		new Promise<undefined>((resolve) =>
			setTimeout(() => {
				console.warn(`Shutdown: ${label} did not finish within ${ms} ms, carrying on`)
				resolve(undefined)
			}, ms).unref(),
		),
	])
}

export class Engine extends EventEmitter<EngineEvents> {
	readonly #store: SettingsStore
	readonly #sources: ControllerSource[]
	readonly #cameras = new Map<string, Camera>()
	readonly #controllers = new Map<string, ControllerState>()
	/** When each held button went down, per controller, for buttons that move the camera while held */
	readonly #heldSince = new Map<string, Record<string, number>>()
	#holdTimer: ReturnType<typeof setInterval> | undefined

	/** Movements requested from outside, keyed by who asked, merged with controllers like one more */
	readonly #external = new Map<string, { cameraId: string; fraction: MotionFraction }>()
	#cameraMotion: Record<string, Motion> = {}

	#stateTimer: ReturnType<typeof setTimeout> | undefined
	#stopped = false
	/** Cameras on program (live), from the switcher's tally */
	#onAir = new Set<string>()

	constructor(store: SettingsStore, sources: ControllerSource[]) {
		super()
		this.#store = store
		this.#sources = sources

		for (const source of sources) {
			source.on('connected', (info) => this.#onConnected(info))
			source.on('input', (id, input) => this.#onInput(id, input))
			source.on('lost', (id) => this.#onLost(id))
			source.on('disconnected', (id) => this.#onDisconnected(id))
		}
	}

	get settings(): Settings {
		return this.#store.get()
	}

	/** Cameras on program now */
	get onAir(): string[] {
		return [...this.#onAir]
	}

	/** Which cameras are on program; a change may lock or slow some */
	setOnAir(cameraIds: Iterable<string>): void {
		const next = new Set(cameraIds)
		if (next.size === this.#onAir.size && [...next].every((id) => this.#onAir.has(id))) return
		this.#onAir = next
		this.#drive()
	}

	/** Why a camera may not be moved now, if it may not */
	lockedReason(cameraId: string, settings = this.#store.get()): RefusedReason | undefined {
		if (settings.locked.includes(cameraId)) return 'locked'
		if (settings.onAir.lock && this.#onAir.has(cameraId)) return 'live-locked'
		return undefined
	}

	setLocked(cameraId: string, locked: boolean): void {
		this.updateSettings((s) => {
			s.locked = s.locked.filter((id) => id !== cameraId)
			if (locked) s.locked.push(cameraId)
		})
	}

	/** Every camera of a scene to its preset; locked and protected ones are left where they are */
	recallScene(sceneId: string): boolean {
		const scene = this.#store.get().scenes.find((s) => s.id === sceneId)
		if (!scene) return false
		for (const [cameraId, preset] of Object.entries(scene.presets))
			this.#runOnCamera(cameraId, { type: 'presetRecall', preset })
		return true
	}

	get state(): EngineState {
		return {
			controllers: Object.fromEntries(this.#controllers),
			cameras: Object.fromEntries([...this.#cameras].map(([id, c]) => [id, c.status])),
			motion: { ...this.#cameraMotion },
		}
	}

	start(): void {
		this.#syncCameras()
		for (const source of this.#sources) source.start()
	}

	/**
	 * Cameras first: each sends its stops before anything else, so a controller that is slow to let
	 * go (a serial port stuck closing, say) can't leave a camera moving. No step may hold up the rest.
	 */
	async stop(): Promise<void> {
		this.#stopped = true
		clearTimeout(this.#stateTimer)
		clearInterval(this.#holdTimer)
		const cameras = [...this.#cameras.values()]
		this.#cameras.clear()
		await Promise.allSettled(cameras.map((c) => withTimeout(c.close(), STOP_TIMEOUT, `camera ${c.id}`)))
		await Promise.allSettled(this.#sources.map((s) => withTimeout(s.stop(), STOP_TIMEOUT, s.constructor.name)))
	}

	updateSettings(change: (settings: Settings) => void): Settings {
		const before = this.#store.get()
		const after = this.#store.update(change)
		this.#syncCameras(before.cameras)
		this.#drive()
		this.emit('settings', after)
		return after
	}

	/** A one-off action, on the given camera or else the one the window is showing */
	cameraAction(action: CameraAction, cameraId = this.#store.get().activeCameraId): void {
		if (cameraId) this.#runOnCamera(cameraId, action)
	}

	/** Ask a VISCA camera an inquiry, for the VISCA window; rejects with a readable reason */
	inquire(cameraId: string, bytes: number[]): Promise<number[]> {
		const camera = this.#cameras.get(cameraId)
		if (!camera) return Promise.reject(new Error('No such camera'))
		return camera.inquire(bytes)
	}

	/**
	 * Move a camera on behalf of `key` (an API client, say) until told otherwise. Merged with any
	 * controllers on the same camera, whichever pushes harder winning, exactly as for two controllers.
	 */
	setExternalMotion(key: string, cameraId: string, fraction: Partial<MotionFraction>): void {
		const clamp = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(Math.max(v, -1), 1) : 0)
		const current = this.#external.get(key)
		const base = current?.cameraId === cameraId ? current.fraction : STOPPED
		this.#external.set(key, {
			cameraId,
			fraction: {
				pan: 'pan' in fraction ? clamp(fraction.pan) : base.pan,
				tilt: 'tilt' in fraction ? clamp(fraction.tilt) : base.tilt,
				zoom: 'zoom' in fraction ? clamp(fraction.zoom) : base.zoom,
				focus: 'focus' in fraction ? clamp(fraction.focus) : base.focus,
			},
		})
		this.#drive()
	}

	/** Drop every external movement whose key starts with `prefix`, e.g. all of one API client's */
	clearExternalMotion(prefix: string): void {
		for (const key of [...this.#external.keys()]) if (key.startsWith(prefix)) this.#external.delete(key)
		this.#drive()
	}

	/**
	 * Stop every camera now: every controller counts as let go until it reports again, and every
	 * outside movement ends. For the Mac going to sleep, when nothing could send the stops later.
	 */
	stopEverything(): void {
		for (const id of this.#controllers.keys()) this.#onLost(id)
		this.#external.clear()
		this.#drive()
	}

	/** Point a controller at the next or previous camera */
	stepControllerCamera(controllerId: string, step: 1 | -1): void {
		const settings = this.#store.get()
		const controller = settings.controllers.find((c) => c.id === controllerId)
		const cameraId = controller && this.#stepCamera(settings, controller, step)
		if (cameraId) {
			this.updateSettings((s) => {
				s.controllers.find((c) => c.id === controllerId)!.cameraId = cameraId
			})
		}
	}

	// --- Controllers -------------------------------------------------------------

	#onConnected(info: ControllerInfo): void {
		this.#controllers.set(info.id, { info, live: true, input: EMPTY_INPUT, motion: { ...STOPPED } })

		const settings = this.#store.get()
		const known = settings.controllers.find((c) => c.id === info.id)
		if (!known) {
			this.updateSettings((s) => s.controllers.push(this.#newControllerSettings(info, s)))
		} else if (known.name !== info.name || this.#missingAxes(known, info) || this.#missingButtons(known, info)) {
			// Keep the remembered name current, give any axes it has gained a (blank) mapping, and
			// any buttons it has gained what a new controller of its kind starts with
			const axisIds = info.axes.map((a) => a.id)
			const buttonDefaults = defaultButtons(
				info.kind,
				axisIds,
				info.buttons.map((b) => b.id),
				defaultLayout(info.kind, axisIds),
			)
			this.updateSettings((s) => {
				const c = s.controllers.find((x) => x.id === info.id)!
				c.name = info.name
				for (const axis of info.axes) c.axes[axis.id] ??= defaultAxis('none', info.kind)
				for (const button of info.buttons) c.buttons[button.id] ??= buttonDefaults[button.id] ?? { type: 'none' }
			})
		}
		this.#emitState()
	}

	#missingAxes(settings: ControllerSettings, info: ControllerInfo): boolean {
		return info.axes.some((a) => !settings.axes[a.id])
	}

	#missingButtons(settings: ControllerSettings, info: ControllerInfo): boolean {
		return info.buttons.some((b) => !settings.buttons[b.id])
	}

	#newControllerSettings(info: ControllerInfo, settings: Settings): ControllerSettings {
		const axisIds = info.axes.map((a) => a.id)
		// A DJI controller from before per-controller settings keeps its old stick assignments
		const legacy = info.kind === 'dji' ? settings.legacyDjiMapping : undefined
		if (legacy) settings.legacyDjiMapping = undefined

		const layout = defaultLayout(info.kind, axisIds)
		return {
			id: info.id,
			kind: info.kind,
			name: info.name,
			// A new controller starts on the camera the window is showing
			cameraId: settings.activeCameraId,
			axes: legacy
				? { ...layoutMapping(axisIds, {}), ...legacy }
				: layoutMapping(axisIds, layout.actions, undefined, info.kind),
			buttons: defaultButtons(
				info.kind,
				axisIds,
				info.buttons.map((b) => b.id),
				layout,
			),
		}
	}

	#onInput(id: string, input: ControllerInput): void {
		const state = this.#controllers.get(id)
		if (!state) return

		const previous = state.input
		state.input = input
		state.live = true

		const now = Date.now()
		const heldBefore = this.#heldSince.get(id) ?? {}
		const held: Record<string, number> = {}
		for (const [button, down] of Object.entries(input.buttons)) {
			if (!down) continue
			held[button] = heldBefore[button] ?? now
			if (!previous.buttons[button]) this.#onButton(id, button)
		}
		this.#heldSince.set(id, held)
		this.#drive()
	}

	#onLost(id: string): void {
		const state = this.#controllers.get(id)
		if (!state) return
		// Treat it as centred until it reports again, so nothing it was driving keeps moving
		state.live = false
		state.input = EMPTY_INPUT
		this.#heldSince.delete(id)
		this.#drive()
	}

	#onDisconnected(id: string): void {
		this.#controllers.delete(id)
		this.#heldSince.delete(id)
		this.#drive()
	}

	#onButton(controllerId: string, button: string): void {
		const settings = this.#store.get()
		const controller = settings.controllers.find((c) => c.id === controllerId)
		const action: ButtonAction = controller?.buttons[button] ?? { type: 'none' }
		// Held movements are worked out with the sticks, in #drive
		if (!controller || action.type === 'none' || action.type === 'hold') return

		switch (action.type) {
			case 'scene':
				this.recallScene(action.sceneId)
				return
			case 'toggleLock':
				if (controller.cameraId) this.setLocked(controller.cameraId, !settings.locked.includes(controller.cameraId))
				return
			case 'nextCamera':
			case 'previousCamera':
			case 'selectCamera': {
				const cameraId =
					action.type === 'selectCamera'
						? action.cameraId
						: this.#stepCamera(settings, controller, action.type === 'nextCamera' ? 1 : -1)
				if (cameraId)
					this.updateSettings((s) => {
						s.controllers.find((c) => c.id === controllerId)!.cameraId = cameraId
					})
				return
			}
			default:
				if (controller.cameraId) this.#runOnCamera(controller.cameraId, action)
		}
	}

	#stepCamera(settings: Settings, controller: ControllerSettings, step: number): string | undefined {
		const cameras = settings.cameras
		if (cameras.length === 0) return undefined
		const index = cameras.findIndex((c) => c.id === controller.cameraId)
		const next = index < 0 ? 0 : (index + step + cameras.length) % cameras.length
		return cameras[next].id
	}

	#runOnCamera(
		cameraId: string,
		action:
			| CameraAction
			| Exclude<
					ButtonAction,
					{ type: 'none' | 'nextCamera' | 'previousCamera' | 'selectCamera' | 'hold' | 'scene' | 'toggleLock' }
			  >,
	): void {
		const camera = this.#cameras.get(cameraId)
		if (!camera) return
		const settings = this.#store.get()
		const locked = this.lockedReason(cameraId, settings)
		if (locked && !PASSES_LOCK.has(action.type)) {
			this.emit('refused', cameraId, locked)
			return
		}
		if (
			(action.type === 'presetRecall' || action.type === 'home') &&
			settings.onAir.protectPresets &&
			this.#onAir.has(cameraId)
		) {
			this.emit('refused', cameraId, 'live-preset')
			return
		}
		camera.command(action)
		this.emit('action', cameraId, action)
	}

	// --- Driving -----------------------------------------------------------------

	/** Work out every camera's motion from every controller, and hand it on */
	#drive(): void {
		const settings = this.#store.get()
		const byCamera = new Map<string, Motion>()
		const now = Date.now()
		let ramping = false

		for (const [id, state] of this.#controllers) {
			const controller = settings.controllers.find((c) => c.id === id)
			const config = controller?.cameraId ? settings.cameras.find((c) => c.id === controller.cameraId) : undefined

			if (controller && config && state.live) {
				const held = this.#heldSince.get(id) ?? {}
				state.motion = mergeMotion(
					axesToMotion(state.input.axes, controller.axes, config),
					buttonsToMotion(held, controller.buttons, config, now),
				)
				ramping ||= Object.entries(held).some(
					([button, since]) => controller.buttons[button]?.type === 'hold' && now - since < HOLD_RAMP_MS,
				)
			} else state.motion = { ...STOPPED }
			if (config) byCamera.set(config.id, mergeMotion(byCamera.get(config.id) ?? STOPPED, state.motion))
		}

		for (const { cameraId, fraction } of this.#external.values()) {
			const config = settings.cameras.find((c) => c.id === cameraId)
			if (config)
				byCamera.set(cameraId, mergeMotion(byCamera.get(cameraId) ?? STOPPED, fractionToMotion(fraction, config)))
		}
		// A locked camera stays put; a live one moves at the live speed
		for (const [id, motion] of byCamera) {
			const locked = this.lockedReason(id, settings)
			if (locked) {
				// Someone is trying: say why nothing happens (the window throttles these)
				if (Object.values(motion).some((v) => v !== 0)) this.emit('refused', id, locked)
				byCamera.set(id, { ...STOPPED })
			} else if (this.#onAir.has(id)) byCamera.set(id, scaleMotion(motion, settings.onAir.speed / 100))
		}
		this.#cameraMotion = Object.fromEntries(
			[...this.#cameras.keys()].map((id) => [id, byCamera.get(id) ?? { ...STOPPED }]),
		)

		// Cameras nobody is driving any more are told to stop; unchanged ones send nothing
		for (const [id, camera] of this.#cameras) camera.setMotion(byCamera.get(id) ?? STOPPED)

		// Keep going while a held button is still easing up to speed
		if (ramping && !this.#stopped) this.#holdTimer ??= setInterval(() => this.#drive(), HOLD_RAMP_TICK)
		else {
			clearInterval(this.#holdTimer)
			this.#holdTimer = undefined
		}
		this.#emitState()
	}

	/** Open, close or reopen cameras to match settings. A changed config means a fresh connection. */
	#syncCameras(previous: CameraConfig[] = []): void {
		const wanted = new Map(this.#store.get().cameras.map((c) => [c.id, c]))
		const old = new Map(previous.map((c) => [c.id, c]))

		for (const [id, camera] of this.#cameras) {
			const next = wanted.get(id)
			if (!next || JSON.stringify(next) !== JSON.stringify(old.get(id))) {
				void camera.close()
				this.#cameras.delete(id)
			}
		}
		for (const [id, config] of wanted) {
			if (this.#cameras.has(id)) continue
			const camera = new Camera(config)
			camera.on('status', () => this.#emitState())
			camera.open()
			this.#cameras.set(id, camera)
		}
	}

	#emitState(): void {
		// Cameras still report status while closing; nobody should hear about it after stop()
		if (this.#stateTimer || this.#stopped) return
		this.#stateTimer = setTimeout(() => {
			this.#stateTimer = undefined
			this.emit('state', this.state)
		}, STATE_THROTTLE)
	}
}

/**
 * Turn fractions of top speed into camera speeds. Anything non-zero moves at least at the slowest
 * speed. Zoom and focus are 1-8 here for 0-7 on the wire, as in mapping.ts.
 */
function fractionToMotion(f: MotionFraction, limits: CameraConfig): Motion {
	const scale = (v: number, max: number) => (v === 0 ? 0 : Math.sign(v) * Math.max(1, Math.round(Math.abs(v) * max)))
	return {
		pan: scale(f.pan, limits.maxPan),
		tilt: scale(f.tilt, limits.maxTilt),
		zoom: scale(f.zoom, limits.maxZoom + 1),
		focus: scale(f.focus, limits.maxFocus + 1),
	}
}
