/**
 * The phone page: drive a camera from a phone or iPad in the browser, over the same WebSocket API
 * as Companion. Served by Levande PTZ on the API's port.
 */
export {}

interface CameraInfo {
	id: string
	number: number
	name: string
	status: string
	live?: boolean
	locked?: boolean
}
interface StateMessage {
	type: 'state'
	activeCamera: string | null
	cameras: CameraInfo[]
	scenes?: { id: string; name: string }[]
}

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const PRESETS = 16

let socket: WebSocket | undefined
let state: StateMessage | undefined
let cameraId = localStorage.getItem('camera') ?? ''
let nextId = 1

function send(message: object): void {
	if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: nextId++, ...message }))
}

let noticeTimer: ReturnType<typeof setTimeout> | undefined
function notice(text: string): void {
	const box = $('notice')
	box.textContent = text
	box.classList.add('shown')
	clearTimeout(noticeTimer)
	noticeTimer = setTimeout(() => box.classList.remove('shown'), 2500)
}

function connect(): void {
	const ws = new WebSocket(`ws://${location.host}/`)
	socket = ws
	ws.onopen = () => {
		$('connection').textContent = 'Ansluten'
		$('connection').className = ''
	}
	ws.onclose = () => {
		$('connection').textContent = 'Frånkopplad – försöker igen'
		$('connection').className = 'bad'
		setTimeout(connect, 2000)
	}
	ws.onmessage = (event) => {
		const message = JSON.parse(String(event.data))
		if (message.type === 'state') {
			state = message
			render()
		} else if (message.type === 'response' && message.ok === false) notice(message.error)
	}
}

const current = () => state?.cameras.find((c) => c.id === cameraId) ?? state?.cameras[0]

let presetsFor = ''

function render(): void {
	if (!state) return
	const camera = current()
	if (camera) cameraId = camera.id
	if (presetsFor !== cameraId) {
		presetsFor = cameraId
		renderPresets()
		refreshPicture(true)
	}
	const list = $('cameras')
	list.replaceChildren(
		...state.cameras.map((c) => {
			const b = document.createElement('button')
			b.textContent = `${c.number} ${c.name}`
			b.classList.toggle('on', c.id === cameraId)
			b.classList.toggle('live', !!c.live)
			b.addEventListener('click', () => {
				stopAll()
				cameraId = c.id
				localStorage.setItem('camera', c.id)
				render()
			})
			return b
		}),
	)
	const badges = $('camera-badges')
	badges.replaceChildren()
	if (camera?.live)
		badges.append(Object.assign(document.createElement('span'), { className: 'badge live', textContent: 'LIVE' }))
	if (camera?.locked)
		badges.append(Object.assign(document.createElement('span'), { className: 'badge locked', textContent: 'Låst' }))
	if (camera && camera.status !== 'responding')
		badges.append(Object.assign(document.createElement('span'), { className: 'badge', textContent: 'Svarar inte' }))
	$('lock').textContent = camera?.locked ? 'Lås upp' : 'Lås'
	$('scenes').replaceChildren(
		...(state.scenes ?? []).map((s) => {
			const b = document.createElement('button')
			b.textContent = s.name
			b.addEventListener('click', () => send({ type: 'recallScene', scene: s.id }))
			return b
		}),
	)
	if (!state.scenes?.length)
		$('scenes').append(
			Object.assign(document.createElement('span'), { textContent: 'Inga scener', style: 'color:var(--muted)' }),
		)
}

function renderPresets(): void {
	const grid = $('presets')
	grid.replaceChildren()
	for (let i = 1; i <= PRESETS; i++) {
		const b = document.createElement('button')
		b.textContent = String(i)
		// The image loads behind the number when there is one
		const img = new Image()
		img.onload = () => (b.style.backgroundImage = `url("${img.src}")`)
		img.src = `preset/${encodeURIComponent(cameraId)}/${i - 1}?t=${Date.now()}`
		b.addEventListener('click', () => {
			const store = $<HTMLInputElement>('store').checked
			send({ type: store ? 'presetStore' : 'presetRecall', camera: cameraId, preset: i })
			if (store) {
				$<HTMLInputElement>('store').checked = false
				setTimeout(renderPresets, 2500)
			}
		})
		grid.append(b)
	}
}

// --- Picture ------------------------------------------------------------------------------------

let pictureBusy = false
let pictureFails = 0
function refreshPicture(now = false): void {
	if (pictureBusy || (!now && document.hidden)) return
	pictureBusy = true
	const img = new Image()
	img.onload = () => {
		pictureBusy = false
		pictureFails = 0
		$('picture').replaceChildren(img)
	}
	img.onerror = () => {
		pictureBusy = false
		pictureFails++
		if (pictureFails === 1)
			$('picture').replaceChildren(
				Object.assign(document.createElement('span'), { textContent: 'Ingen bild från kameran' }),
			)
	}
	img.src = `still/${encodeURIComponent(cameraId)}?t=${Date.now()}`
}
setInterval(() => refreshPicture(), 700)

// --- Driving ------------------------------------------------------------------------------------

const speed = () => Number($<HTMLInputElement>('speed').value) / 100
let moving = false

function stopAll(): void {
	if (moving) send({ type: 'stop', camera: cameraId })
	moving = false
}

function setupPad(): void {
	const pad = $('pad')
	const knob = $('knob')
	let pointer: number | undefined
	const place = (x: number, y: number) => {
		const r = pad.getBoundingClientRect()
		const half = r.width / 2
		let dx = (x - r.left - half) / half
		let dy = (y - r.top - half) / half
		const length = Math.hypot(dx, dy)
		if (length > 1) {
			dx /= length
			dy /= length
		}
		knob.style.transform = `translate(${dx * half * 0.75}px, ${dy * half * 0.75}px)`
		// A gentle curve, and a small dead zone in the middle
		const shape = (v: number) => (Math.abs(v) < 0.08 ? 0 : Math.sign(v) * Math.abs(v) ** 2 * speed())
		send({ type: 'move', camera: cameraId, pan: shape(dx), tilt: -shape(dy) })
		moving = true
	}
	pad.addEventListener('pointerdown', (e) => {
		pointer = e.pointerId
		pad.setPointerCapture(e.pointerId)
		place(e.clientX, e.clientY)
	})
	pad.addEventListener('pointermove', (e) => {
		if (e.pointerId === pointer) place(e.clientX, e.clientY)
	})
	const end = (e: PointerEvent) => {
		if (e.pointerId !== pointer) return
		pointer = undefined
		knob.style.transform = ''
		send({ type: 'move', camera: cameraId, pan: 0, tilt: 0 })
		stopAll()
	}
	pad.addEventListener('pointerup', end)
	pad.addEventListener('pointercancel', end)

	for (const b of document.querySelectorAll<HTMLButtonElement>('[data-zoom]')) {
		const sign = Number(b.dataset.zoom)
		b.addEventListener('pointerdown', (e) => {
			b.setPointerCapture(e.pointerId)
			send({ type: 'move', camera: cameraId, zoom: sign * Math.max(speed(), 0.3) })
			moving = true
		})
		const release = () => send({ type: 'move', camera: cameraId, zoom: 0 })
		b.addEventListener('pointerup', release)
		b.addEventListener('pointercancel', release)
	}
	// Leaving the page must never leave a camera moving
	document.addEventListener('visibilitychange', () => document.hidden && stopAll())
	window.addEventListener('pagehide', stopAll)
}

$('lock').addEventListener('click', () => send({ type: 'lock', camera: cameraId }))
$('home').addEventListener('click', () => send({ type: 'home', camera: cameraId }))
$('af').addEventListener('click', () => send({ type: 'onePushFocus', camera: cameraId }))
setupPad()
connect()
