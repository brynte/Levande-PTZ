/**
 * What the VISCA window asks of a camera: read every setting the catalogue can ask about, send
 * one control's command and read its section back, or send any message typed in hex.
 */
import type { CameraCommand } from './camera.js'
import {
	VISCA_CATALOGUE,
	decodeAnswer,
	findControl,
	levelBytes,
	parseHex,
	toHex,
	type ViscaControl,
	type ViscaValue,
} from './catalogue.js'

export interface PanelEngine {
	cameraAction(action: CameraCommand, cameraId: string): void
	inquire(cameraId: string, bytes: number[]): Promise<number[]>
}

/** Give up reading the rest after this many unanswered inquiries in a row: the camera is not there */
const MAX_SILENT = 2
/** Let a command take effect before reading its section back */
const SETTLE_MS = 300
/** Zoom and focus drives and the menu's pan/tilt steps stop on their own after this */
const NUDGE_MS = 200

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

const readable = (c: ViscaControl): c is ViscaControl & { inquiry: number[] } => 'inquiry' in c && !!c.inquiry

/** Ask the camera for each readable control in `ids` (every one when left out), one at a time */
export async function readControls(
	engine: PanelEngine,
	cameraId: string,
	ids?: string[],
): Promise<Record<string, ViscaValue>> {
	const controls = VISCA_CATALOGUE.flatMap((s) => s.controls)
		.filter(readable)
		.filter((c) => !ids || ids.includes(c.id))
	const values: Record<string, ViscaValue> = {}
	let silent = 0
	for (const control of controls) {
		if (silent >= MAX_SILENT) {
			values[control.id] = { error: 'The camera did not answer' }
			continue
		}
		try {
			values[control.id] = { value: decodeAnswer(control, await engine.inquire(cameraId, control.inquiry)) }
			silent = 0
		} catch (e) {
			const error = (e as Error).message
			if (error === 'The camera did not answer') silent++
			values[control.id] = {
				error: error === 'Syntax error' ? 'The camera does not know this inquiry (Syntax error)' : error,
			}
		}
	}
	return values
}

/** The message a control sends for `arg`: a button's index, an option's value, or a level */
export function controlBytes(control: ViscaControl, arg: number): number[] {
	switch (control.kind) {
		case 'buttons': {
			const button = control.buttons[arg]
			if (!button) throw new RangeError('No such button')
			return button.bytes
		}
		case 'choice': {
			const option = control.options.find((o) => o.value === arg)
			if (!option) throw new RangeError('No such setting')
			return option.bytes
		}
		case 'level':
			return levelBytes(control, arg)
		case 'readout':
			throw new RangeError(`${control.label} is read only`)
	}
}

/** A level's step button, by index: these sit beside the number */
export function stepBytes(control: ViscaControl, index: number): number[] {
	const step = control.kind === 'level' ? control.steps?.[index] : undefined
	if (!step) throw new RangeError('No such step')
	return step.bytes
}

/**
 * The stop to follow a drive with, if `bytes` starts one: zoom and focus at standard speed, and
 * the pan/tilt steps that move through the camera's menu. Held, they would run to the end stop.
 */
export function stopAfter(bytes: number[]): number[] | undefined {
	const [a, b, c, d] = bytes
	if (a === 0x01 && b === 0x04 && c === 0x07 && (d === 0x02 || d === 0x03)) return [0x01, 0x04, 0x07, 0x00]
	if (a === 0x01 && b === 0x04 && c === 0x08 && (d === 0x02 || d === 0x03)) return [0x01, 0x04, 0x08, 0x00]
	if (a === 0x01 && b === 0x06 && c === 0x01 && !(bytes[5] === 0x03 && bytes[6] === 0x03))
		return [0x01, 0x06, 0x01, bytes[3], bytes[4], 0x03, 0x03]
	return undefined
}

/** Send one control's command (or one of its steps), then read its section back */
export async function sendControl(
	engine: PanelEngine,
	cameraId: string,
	controlId: string,
	arg: number,
	step = false,
): Promise<Record<string, ViscaValue>> {
	const control = findControl(controlId)
	if (!control) throw new RangeError('No such control')
	const bytes = step ? stepBytes(control, arg) : controlBytes(control, arg)
	engine.cameraAction({ type: 'visca', bytes }, cameraId)
	const stop = stopAfter(bytes)
	if (stop) {
		await sleep(NUDGE_MS)
		engine.cameraAction({ type: 'visca', bytes: stop }, cameraId)
	}
	await sleep(SETTLE_MS)
	const section = VISCA_CATALOGUE.find((s) => s.controls.includes(control))!
	return readControls(
		engine,
		cameraId,
		section.controls.map((c) => c.id),
	)
}

/** A message typed in hex: an inquiry (09 ...) answers with its data, a command is just sent */
export async function sendRaw(engine: PanelEngine, cameraId: string, text: string): Promise<string> {
	const bytes = parseHex(text)
	if (bytes[0] === 0x09) return `Answer: ${toHex(await engine.inquire(cameraId, bytes)) || '(empty)'}`
	engine.cameraAction({ type: 'visca', bytes }, cameraId)
	return `Sent ${toHex(bytes)}`
}
