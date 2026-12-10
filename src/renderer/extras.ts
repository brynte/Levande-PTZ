/**
 * The camera's lock, live badge, exposure buttons, picture address and preset images; the live
 * settings; scenes; the multiview; and notices when something was kept from a camera.
 */
import type { EngineState } from '../main/engine.js'
import type { Scene, Settings } from '../main/settings.js'
import type { AtemStatus } from '../main/tally/atem.js'
import type { CameraCommand } from '../main/visca/camera.js'
import type { Protocol } from '../main/visca/transports.js'

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!
const api = () => window.api

export type View = 'scenes' | 'multiview'

export interface Context {
	settings(): Settings
	state(): EngineState
	tally(): AtemStatus
	protocolOf(kind: string): Protocol
	/** Show a view in the main area */
	show(view: View): void
	/** The camera view for a camera */
	showCamera(cameraId: string): void
	/** Number of presets the window offers */
	presetCount: number
}

let ctx: Context

const cameraName = (id: string) => ctx.settings().cameras.find((c) => c.id === id)?.name ?? 'The camera'

export function isLive(cameraId: string): boolean {
	const t = ctx.tally()
	const input = ctx.settings().tally.inputs[cameraId]
	return !!input && t.connected && t.tally.program.includes(input)
}

export function isLocked(cameraId: string): boolean {
	const s = ctx.settings()
	return s.locked.includes(cameraId) || (s.onAir.lock && isLive(cameraId))
}

// --- Notices ---------------------------------------------------------------------------------

const REASONS: Record<string, (name: string) => string> = {
	locked: (name) => `${name} is locked`,
	'live-locked': (name) => `${name} is live and locked`,
	'live-preset': (name) => `${name} is live: no presets on it`,
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined

export function notice(text: string): void {
	let box = document.querySelector<HTMLElement>('#notice')
	if (!box) {
		box = document.createElement('div')
		box.id = 'notice'
		box.className = 'notice'
		document.body.append(box)
	}
	box.textContent = text
	box.classList.add('shown')
	clearTimeout(noticeTimer)
	noticeTimer = setTimeout(() => box!.classList.remove('shown'), 2500)
}

// --- Camera view ------------------------------------------------------------------------------

const VISCA: Record<string, number[]> = {
	'shutter-up': [0x01, 0x04, 0x0a, 0x02],
	'shutter-down': [0x01, 0x04, 0x0a, 0x03],
	'ae-auto': [0x01, 0x04, 0x39, 0x00],
	'ae-manual': [0x01, 0x04, 0x39, 0x03],
	'ae-shutter': [0x01, 0x04, 0x39, 0x0a],
	'ae-iris': [0x01, 0x04, 0x39, 0x0b],
	'wb-auto': [0x01, 0x04, 0x35, 0x00],
	'wb-indoor': [0x01, 0x04, 0x35, 0x01],
	'wb-outdoor': [0x01, 0x04, 0x35, 0x02],
	'wb-onepush': [0x01, 0x04, 0x35, 0x03],
	'wb-trigger': [0x01, 0x04, 0x10, 0x05],
}

function exposureCommand(name: string): CameraCommand | undefined {
	switch (name) {
		case 'iris-open':
			return { type: 'iris', direction: 1 }
		case 'iris-close':
			return { type: 'iris', direction: -1 }
		case 'auto-iris-on':
			return { type: 'autoIris', enabled: true }
		case 'auto-iris-off':
			return { type: 'autoIris', enabled: false }
		case 'gain-up':
			return { type: 'gain', direction: 1 }
		case 'gain-down':
			return { type: 'gain', direction: -1 }
	}
	const bytes = VISCA[name]
	return bytes ? { type: 'visca', bytes } : undefined
}

const images = new Map<string, Record<number, string>>()
let imagesFor = ''

async function loadImages(cameraId: string): Promise<void> {
	images.set(cameraId, (await api().call('preset:images', cameraId)) as Record<number, string>)
	if (imagesFor === cameraId) paintImages(cameraId)
}

function paintImages(cameraId: string): void {
	const list = images.get(cameraId) ?? {}
	for (const button of document.querySelectorAll<HTMLElement>('#presets [data-preset]')) {
		const src = list[Number(button.dataset.preset)]
		button.classList.toggle('has-image', !!src)
		button.style.backgroundImage = src ? `url("${src}")` : ''
	}
}

let pictureFor = ''

export function renderCameraExtras(cameraId: string): void {
	const camera = ctx.settings().cameras.find((c) => c.id === cameraId)
	if (!camera) return
	const handLocked = ctx.settings().locked.includes(cameraId)
	const live = isLive(cameraId)
	const lock = $<HTMLButtonElement>('#camera-lock')
	lock.textContent = handLocked ? 'Unlock' : 'Lock'
	lock.classList.toggle('locked', handLocked)
	lock.title = handLocked ? 'Locked: nothing moves this camera' : 'Keep every controller off this camera'
	const badge = $('#camera-live')
	badge.hidden = !live && !isLocked(cameraId)
	badge.textContent = live ? (isLocked(cameraId) ? 'Live · locked' : 'Live') : 'Locked'
	badge.classList.toggle('locked', isLocked(cameraId))

	const protocol = ctx.protocolOf(camera.kind)
	$('#exposure').closest('section')!.querySelector<HTMLElement>('.exposure-head')!.hidden =
		protocol !== 'visca' && protocol !== 'panasonic'
	$('#exposure').hidden = protocol !== 'visca' && protocol !== 'panasonic'
	for (const row of document.querySelectorAll<HTMLElement>('#exposure [data-visca-only]'))
		row.hidden = protocol !== 'visca'
	$('#exposure-detail').textContent = protocol === 'panasonic' ? 'Panasonic: iris only' : ''

	if (pictureFor !== cameraId) {
		pictureFor = cameraId
		$<HTMLInputElement>('#picture-url').value = ctx.settings().pictures[cameraId] ?? ''
	}
	if (imagesFor !== cameraId) {
		imagesFor = cameraId
		paintImages(cameraId)
		void loadImages(cameraId)
	}
}

/** The preset buttons were drawn again: put the images back */
export function repaintPresetImages(): void {
	if (imagesFor) paintImages(imagesFor)
}

// --- Live settings ------------------------------------------------------------------------------

let onAirSource = ''

export function renderOnAirForm(): void {
	const s = ctx.settings()
	const form = $<HTMLFormElement>('#onair-form')
	const source = JSON.stringify(s.onAir)
	if (source !== onAirSource) {
		onAirSource = source
		;(form.elements.namedItem('lock') as HTMLInputElement).checked = s.onAir.lock
		;(form.elements.namedItem('protectPresets') as HTMLInputElement).checked = s.onAir.protectPresets
		;(form.elements.namedItem('speed') as HTMLInputElement).value = String(s.onAir.speed)
	}
	$('#onair-speed-value').textContent = `${s.onAir.speed}%${s.onAir.speed === 100 ? ' (no change)' : ''}`
	const live = s.cameras.filter((c) => isLive(c.id)).map((c) => c.name)
	$('#onair-cameras').textContent = live.length ? `Live now: ${live.join(', ')}` : 'No camera live'
}

// --- Scenes -----------------------------------------------------------------------------------

export function renderSceneList(): void {
	const list = $('#scene-list')
	const scenes = ctx.settings().scenes
	list.replaceChildren(
		...scenes.map((scene) => {
			const li = document.createElement('li')
			const button = document.createElement('button')
			button.className = 'button secondary small'
			button.textContent = scene.name
			button.title = `Recall: ${describe(scene)}`
			button.addEventListener('click', () => void api().call('scene:recall', scene.id))
			li.append(button)
			return li
		}),
	)
	if (!scenes.length) {
		const li = document.createElement('li')
		li.className = 'empty'
		li.textContent = 'None yet'
		list.append(li)
	}
}

function describe(scene: Scene): string {
	const parts = Object.entries(scene.presets).map(([id, preset]) => `${cameraName(id)} ${preset + 1}`)
	return parts.join(', ') || 'no cameras'
}

let scenesSource = ''

export function renderScenesView(force = false): void {
	const s = ctx.settings()
	const source = JSON.stringify([s.scenes, s.cameras.map((c) => [c.id, c.name])])
	// Redrawing while typing a name would lose the caret
	if (!force && source === scenesSource) return
	scenesSource = source
	const editor = $('#scene-editor')
	editor.replaceChildren()
	for (const scene of s.scenes) {
		const card = document.createElement('div')
		card.className = 'scene-card'
		const head = document.createElement('div')
		head.className = 'scene-head'
		const name = document.createElement('input')
		name.value = scene.name
		name.maxLength = 60
		name.addEventListener('change', () => void save({ ...scene, name: name.value.trim() || scene.name }))
		const recall = document.createElement('button')
		recall.className = 'button small'
		recall.textContent = 'Recall'
		recall.addEventListener('click', () => void api().call('scene:recall', scene.id))
		const remove = document.createElement('button')
		remove.className = 'button danger small'
		remove.textContent = 'Delete'
		remove.addEventListener('click', () => {
			if (confirm(`Delete the scene ${scene.name}?`)) void api().call('scene:remove', scene.id)
		})
		head.append(name, recall, remove)
		const grid = document.createElement('div')
		grid.className = 'scene-grid'
		for (const camera of s.cameras) {
			const label = document.createElement('label')
			label.textContent = camera.name
			const select = document.createElement('select')
			const none = document.createElement('option')
			none.value = ''
			none.textContent = '– stays'
			select.append(none)
			for (let i = 0; i < ctx.presetCount; i++) {
				const o = document.createElement('option')
				o.value = String(i)
				o.textContent = `Preset ${i + 1}`
				select.append(o)
			}
			select.value = scene.presets[camera.id] === undefined ? '' : String(scene.presets[camera.id])
			select.addEventListener('change', () => {
				const presets = { ...scene.presets }
				if (select.value === '') delete presets[camera.id]
				else presets[camera.id] = Number(select.value)
				void save({ ...scene, presets })
			})
			label.append(select)
			grid.append(label)
		}
		card.append(head, grid)
		editor.append(card)
	}
	if (!s.scenes.length) {
		const p = document.createElement('p')
		p.className = 'muted'
		p.textContent = 'No scenes yet.'
		editor.append(p)
	}
}

async function save(scene: Scene): Promise<void> {
	await api().call('scene:save', scene)
}

// --- Multiview ----------------------------------------------------------------------------------

let multiviewOn = false
const tiles = new Map<string, { root: HTMLElement; img: HTMLImageElement; text: HTMLElement }>()
const nextFetch = new Map<string, number>()
const fetching = new Set<string>()
let multiviewTimer: ReturnType<typeof setInterval> | undefined

export function setMultiview(on: boolean): void {
	multiviewOn = on
	if (on && !multiviewTimer) multiviewTimer = setInterval(pollStills, 250)
	if (!on) {
		clearInterval(multiviewTimer)
		multiviewTimer = undefined
	}
}

function pollStills(): void {
	if (!multiviewOn) return
	const now = Date.now()
	for (const camera of ctx.settings().cameras) {
		if (fetching.has(camera.id) || now < (nextFetch.get(camera.id) ?? 0)) continue
		fetching.add(camera.id)
		void (api().call('snapshot:get', camera.id) as Promise<{ data?: string; error?: string }>).then((r) => {
			fetching.delete(camera.id)
			const tile = tiles.get(camera.id)
			// A camera with no picture is asked again now and then, not all the time
			nextFetch.set(camera.id, Date.now() + (r.data ? 400 : 5000))
			if (!tile) return
			if (r.data) {
				tile.img.src = r.data
				tile.img.hidden = false
				tile.text.textContent = ''
			} else {
				tile.img.hidden = true
				tile.text.textContent = r.error ?? 'No picture'
			}
		})
	}
}

let multiviewSource = ''

export function renderMultiview(): void {
	const s = ctx.settings()
	const target = $<HTMLSelectElement>('#multiview-target')
	const controllers = s.controllers.filter((c) => ctx.state().controllers[c.id])
	const targetSource = JSON.stringify([controllers.map((c) => [c.id, c.name]), s.ui.multiviewTarget])
	if (target.dataset.source !== targetSource) {
		target.dataset.source = targetSource
		const window = document.createElement('option')
		window.value = ''
		window.textContent = 'this window'
		target.replaceChildren(
			window,
			...controllers.map((c) => {
				const o = document.createElement('option')
				o.value = c.id
				o.textContent = c.name
				return o
			}),
		)
		target.value = controllers.some((c) => c.id === s.ui.multiviewTarget) ? s.ui.multiviewTarget : ''
	}

	const grid = $('#multiview')
	const source = JSON.stringify(s.cameras.map((c) => [c.id, c.name]))
	if (source !== multiviewSource) {
		multiviewSource = source
		tiles.clear()
		grid.replaceChildren(
			...s.cameras.map((camera, i) => {
				const root = document.createElement('button')
				root.className = 'tile'
				const img = document.createElement('img')
				img.alt = ''
				img.hidden = true
				const text = document.createElement('span')
				text.className = 'tile-text'
				text.textContent = 'Fetching…'
				const name = document.createElement('span')
				name.className = 'tile-name'
				name.textContent = `${i + 1} · ${camera.name}`
				root.append(img, text, name)
				root.addEventListener('click', () => {
					const to = target.value
					if (to) void api().setControllerCamera(to, camera.id)
					else void api().selectCamera(camera.id)
				})
				root.addEventListener('dblclick', () => ctx.showCamera(camera.id))
				tiles.set(camera.id, { root, img, text })
				return root
			}),
		)
	}
	const to = target.value
	const picked = to ? s.controllers.find((c) => c.id === to)?.cameraId : s.activeCameraId
	for (const [id, tile] of tiles) {
		tile.root.classList.toggle('live', isLive(id))
		tile.root.classList.toggle('picked', id === picked)
		tile.root.classList.toggle('locked', isLocked(id))
	}
}

// --- Setup -------------------------------------------------------------------------------------

export function setupExtras(context: Context): void {
	ctx = context
	$('#camera-lock').addEventListener('click', () => {
		const id = ctx.settings().activeCameraId
		if (id) void api().call('camera:lock', id, !ctx.settings().locked.includes(id))
	})
	for (const button of document.querySelectorAll<HTMLButtonElement>('[data-exposure]'))
		button.addEventListener('click', () => {
			const command = exposureCommand(button.dataset.exposure!)
			if (command) void api().cameraAction(command)
		})
	$<HTMLFormElement>('#picture-form').addEventListener('submit', (e) => e.preventDefault())
	$<HTMLInputElement>('#picture-url').addEventListener('change', (e) => {
		const id = ctx.settings().activeCameraId
		if (id) void api().call('picture:save', id, (e.target as HTMLInputElement).value)
	})

	const onAirForm = $<HTMLFormElement>('#onair-form')
	onAirForm.addEventListener('submit', (e) => e.preventDefault())
	onAirForm.addEventListener('input', () => {
		const field = (name: string) => onAirForm.elements.namedItem(name) as HTMLInputElement
		void api().call('onair:save', {
			lock: field('lock').checked,
			protectPresets: field('protectPresets').checked,
			speed: Number(field('speed').value),
		})
	})

	$('#open-scenes').addEventListener('click', () => ctx.show('scenes'))
	$('#add-scene').addEventListener('click', async () => {
		await api().call('scene:save', {
			id: '',
			name: `${document.documentElement.lang === 'sv' ? 'Scen' : 'Scene'} ${ctx.settings().scenes.length + 1}`,
			presets: {},
		})
		renderScenesView(true)
	})
	$('#open-multiview').addEventListener('click', () => ctx.show('multiview'))
	$<HTMLSelectElement>('#multiview-target').addEventListener(
		'change',
		(e) => void api().call('ui:save', { multiviewTarget: (e.target as HTMLSelectElement).value }),
	)

	api().on('notice', (payload) => {
		const { cameraId, reason } = payload as { cameraId: string; reason: string }
		notice((REASONS[reason] ?? ((n: string) => `${n}: ${reason}`))(cameraName(cameraId)))
	})
	api().on('preset-image', (payload) => {
		const { cameraId } = payload as { cameraId: string }
		void loadImages(cameraId)
	})
}
