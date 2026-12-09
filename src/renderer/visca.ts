/**
 * The VISCA window: every VISCA function for one camera, in sections, with what the camera says
 * each is set to now. The catalogue and the talking to the camera live in the main process
 * (visca/catalogue.ts, visca/panel.ts); this only draws them.
 */
import type { Api } from '../preload/preload.js'
import type { EngineState } from '../main/engine.js'
import type { Settings } from '../main/settings.js'
import type { KindInfo } from '../main/visca/transports.js'
import type { ViscaControl, ViscaLevel, ViscaSection, ViscaValue } from '../main/visca/catalogue.js'

declare global {
	interface Window {
		api: Api
	}
}

const api = window.api

type Answer<T> = { result?: T; error?: string }

let sections: ViscaSection[] = []
let settings: Settings
let kinds: Record<string, KindInfo> = {}
let engineState: EngineState | undefined
let cameraId: string | undefined
/** What the camera last said, per control */
let values: Record<string, ViscaValue> = {}
let reading = false

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector(selector) as T

function el<K extends keyof HTMLElementTagNameMap>(
	tag: K,
	props: Partial<HTMLElementTagNameMap[K]> = {},
	...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
	const node = Object.assign(document.createElement(tag), props)
	node.append(...children)
	return node
}

const viscaCameras = () => settings.cameras.filter((c) => (kinds[c.kind]?.protocol ?? 'visca') === 'visca')

function show(value: number, level: ViscaLevel): string {
	return level.hex ? value.toString(16).toUpperCase().padStart(level.nibbles, '0') : String(value)
}

function parseValue(text: string, level: ViscaLevel): number {
	const t = text.trim()
	return level.hex ? parseInt(t, 16) : Number(t)
}

// --- Drawing -----------------------------------------------------------------

function renderCameraPicker(): void {
	const select = $<HTMLSelectElement>('#camera')
	const cameras = viscaCameras()
	select.replaceChildren(...cameras.map((c) => new Option(c.name, c.id)))
	if (!cameras.some((c) => c.id === cameraId)) cameraId = cameras[0]?.id
	select.value = cameraId ?? ''
	$('#empty').hidden = cameras.length > 0
	$('#nav').hidden = cameras.length === 0
	document.title = cameras.find((c) => c.id === cameraId)?.name
		? `VISCA – ${cameras.find((c) => c.id === cameraId)!.name}`
		: 'VISCA'
	renderStatus()
}

function renderStatus(): void {
	const pill = $('#status')
	const status = cameraId ? engineState?.cameras[cameraId] : undefined
	pill.className = 'pill'
	if (!status) {
		pill.textContent = ''
		return
	}
	if (status.error) {
		pill.classList.add('bad')
		pill.textContent = status.error
	} else if (status.connected && status.lastReplyAt && Date.now() - status.lastReplyAt < 10_000) {
		pill.classList.add('good')
		pill.textContent = 'Answering'
	} else {
		pill.textContent = status.connected ? 'No answer yet' : 'Not connected'
	}
}

function renderSections(): void {
	const main = $('#sections')
	const nav = $('#nav')
	for (const old of main.querySelectorAll('.card')) old.remove()
	nav.replaceChildren()
	if (!cameraId) return

	for (const section of sections) {
		const card = el('section', { className: 'card', id: `section-${section.id}` }, el('h2', {}, section.label))
		for (const control of section.controls) card.append(renderControl(control))
		main.append(card)
		nav.append(el('a', { href: `#section-${section.id}` }, section.label))
	}

	const raw = ($<HTMLTemplateElement>('#raw-template').content.cloneNode(true) as DocumentFragment).firstElementChild!
	main.append(raw)
	nav.append(el('a', { href: '#section-raw' }, 'Any message'))
	$('#raw-form').addEventListener('submit', (e) => {
		e.preventDefault()
		void sendRaw()
	})
}

/** One control's row: its label, its buttons or fields, what the camera says, and any note */
function renderControl(control: ViscaControl): HTMLElement {
	const row = el('div', { className: 'row' })
	row.dataset.control = control.id
	row.append(el('div', { className: 'label' }, control.label))
	const controls = el('div', { className: 'controls' })
	row.append(controls)

	switch (control.kind) {
		case 'buttons':
			control.buttons.forEach((b, i) => controls.append(button(b.label, () => send(control.id, i))))
			break
		case 'choice': {
			const current = values[control.id]
			const value = current && 'value' in current ? current.value : undefined
			if (control.options.length <= 4) {
				for (const option of control.options) {
					const b = button(option.label, () => send(control.id, option.value))
					if (option.value === value) b.classList.add('on')
					controls.append(b)
				}
			} else {
				const select = el('select')
				if (value === undefined) select.append(new Option('–', '', true, true))
				for (const option of control.options)
					select.append(new Option(option.label, String(option.value), false, option.value === value))
				select.addEventListener('change', () => send(control.id, Number(select.value)))
				controls.append(select)
			}
			break
		}
		case 'level': {
			const current = values[control.id]
			const value = current && 'value' in current && typeof current.value === 'number' ? current.value : undefined
			const input = el('input', {
				className: 'value',
				value: value === undefined ? '' : show(value, control),
				placeholder: control.hex ? 'hex' : String(control.min),
			})
			const slider = el('input', {
				type: 'range',
				min: String(control.min),
				max: String(control.max),
				value: String(value ?? control.min),
			})
			slider.addEventListener('input', () => (input.value = show(Number(slider.value), control)))
			slider.addEventListener('change', () => send(control.id, Number(slider.value)))
			const set = () => {
				const n = parseValue(input.value, control)
				if (Number.isInteger(n)) void send(control.id, n)
				else
					showError(
						row,
						`Give a ${control.hex ? 'hex ' : ''}number from ${show(control.min, control)} to ${show(control.max, control)}`,
					)
			}
			input.addEventListener('keydown', (e) => e.key === 'Enter' && set())
			controls.append(input, button('Set', set))
			// A wide range is easier to type than to slide
			if (control.max - control.min <= 0xff) controls.append(slider)
			control.steps?.forEach((s, i) => controls.append(button(s.label, () => send(control.id, i, true))))
			break
		}
		case 'readout':
			break
	}

	const current = values[control.id]
	if (current && 'value' in current && (control.kind === 'readout' || control.kind === 'level')) {
		const text =
			control.kind === 'level' && typeof current.value === 'number'
				? `Camera: ${show(current.value, control)}${control.hex ? '' : ` (hex ${current.value.toString(16).toUpperCase()})`}`
				: String(current.value)
		row.append(el('div', { className: 'current' }, text))
	} else if (current && 'value' in current && control.kind === 'choice') {
		const option = control.options.find((o) => o.value === current.value)
		if (!option) row.append(el('div', { className: 'current' }, `Camera: ${String(current.value)} (not in the list)`))
	}
	if (current && 'error' in current) row.append(el('div', { className: 'error' }, current.error))
	if (control.note) row.append(el('div', { className: 'note' }, control.note))
	return row
}

function button(label: string, onClick: () => void): HTMLButtonElement {
	const b = el('button', { className: 'button secondary small', textContent: label })
	b.addEventListener('click', onClick)
	return b
}

function showError(row: Element, message: string): void {
	row.querySelector('.error')?.remove()
	row.append(el('div', { className: 'error' }, message))
}

/** Redraw the rows `ids` alone, keeping the scroll position and the rest as they are */
function rerender(ids: string[]): void {
	for (const id of ids) {
		const row = document.querySelector(`[data-control="${id}"]`)
		const control = sections.flatMap((s) => s.controls).find((c) => c.id === id)
		if (row && control) row.replaceWith(renderControl(control))
	}
}

// --- Talking to the camera ---------------------------------------------------

async function readAll(): Promise<void> {
	if (!cameraId || reading) return
	reading = true
	const readButton = $<HTMLButtonElement>('#read')
	readButton.disabled = true
	$('#read-at').textContent = 'Reading…'
	const asked = cameraId
	const answer = (await api.viscaRead(asked)) as Answer<Record<string, ViscaValue>>
	reading = false
	readButton.disabled = false
	if (asked !== cameraId) return
	if (answer.error) {
		$('#read-at').textContent = answer.error
		return
	}
	values = answer.result ?? {}
	$('#read-at').textContent = `Read ${new Date().toLocaleTimeString()}`
	renderSections()
}

async function send(controlId: string, arg: number, step = false): Promise<void> {
	if (!cameraId) return
	const asked = cameraId
	const answer = (await api.viscaSend(asked, controlId, arg, step)) as Answer<Record<string, ViscaValue>>
	if (asked !== cameraId) return
	if (answer.error) {
		const row = document.querySelector(`[data-control="${controlId}"]`)
		if (row) showError(row, answer.error)
		return
	}
	values = { ...values, ...answer.result }
	rerender(Object.keys(answer.result ?? {}))
}

async function sendRaw(): Promise<void> {
	if (!cameraId) return
	const input = $<HTMLInputElement>('#raw-input')
	const text = input.value
	if (!text.trim()) return
	const answer = (await api.viscaRaw(cameraId, text)) as Answer<string>
	const line = el('li', {}, `${text.trim()} → ${answer.error ?? answer.result}`)
	if (answer.error) line.className = 'error'
	$('#raw-log').prepend(line)
}

// --- Start -------------------------------------------------------------------

function selectCamera(id: string | undefined): void {
	if (id === cameraId) return
	cameraId = id
	values = {}
	$('#read-at').textContent = ''
	renderCameraPicker()
	renderSections()
	void readAll()
}

async function start(): Promise<void> {
	const init = (await api.init()) as { settings: Settings; state: EngineState; kinds: Record<string, KindInfo> }
	settings = init.settings
	engineState = init.state
	kinds = init.kinds
	sections = (await api.viscaCatalogue()) as ViscaSection[]
	cameraId = new URLSearchParams(location.search).get('camera') ?? undefined

	renderCameraPicker()
	renderSections()
	void readAll()

	$<HTMLSelectElement>('#camera').addEventListener('change', (e) => selectCamera((e.target as HTMLSelectElement).value))
	$('#read').addEventListener('click', () => void readAll())
	api.on('visca-camera', (id) => selectCamera(id as string))
	api.on('settings', (next) => {
		settings = next as Settings
		const before = cameraId
		renderCameraPicker()
		if (cameraId !== before) {
			values = {}
			renderSections()
			void readAll()
		}
	})
	api.on('state', (next) => {
		engineState = next as EngineState
		renderStatus()
	})
}

void start()
