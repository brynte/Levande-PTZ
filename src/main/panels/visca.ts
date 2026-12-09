/**
 * The camera side of Sony's VISCA over IP, for a Sony remote controller (RM-IP500 and the like)
 * that takes Levande PTZ for one of its cameras. UDP on port 52381; each message has an 8-byte header
 * (payload type, payload length, sequence number) and a VISCA message `8x ... FF`.
 *
 * Commands are acknowledged (`90 41 FF`) and completed (`90 51 FF`). Moves, presets, focus and gain
 * become Levande PTZ's own commands, so they work on any make of camera. Anything else goes to a VISCA
 * camera as it is, inquiries too; for other cameras it gets a syntax error, as a camera would give.
 */
import type { CameraCommand, Motion } from '../visca/camera.js'

export const VISCA_IP_PORT = 52381

export const TYPE_COMMAND = 0x0100
export const TYPE_INQUIRY = 0x0110
export const TYPE_REPLY = 0x0111
export const TYPE_DEVICE_SETTING = 0x0120
export const TYPE_CONTROL = 0x0200
export const TYPE_CONTROL_REPLY = 0x0201

const MAX_PAN = 0x18
const MAX_TILT = 0x17
const MAX_ZOOM_FOCUS = 7

export interface ViscaIpMessage {
	type: number
	sequence: number
	payload: Buffer
}

export function parseViscaIp(message: Buffer): ViscaIpMessage | undefined {
	if (message.length < 8) return undefined
	const length = message.readUInt16BE(2)
	if (length < 1 || 8 + length > message.length) return undefined
	return { type: message.readUInt16BE(0), sequence: message.readUInt32BE(4), payload: message.subarray(8, 8 + length) }
}

export function viscaIpPacket(type: number, sequence: number, payload: number[]): Buffer {
	const header = Buffer.alloc(8)
	header.writeUInt16BE(type, 0)
	header.writeUInt16BE(payload.length, 2)
	header.writeUInt32BE(sequence >>> 0, 4)
	return Buffer.concat([header, Buffer.from(payload)])
}

export const ACK = [0x90, 0x41, 0xff]
export const COMPLETION = [0x90, 0x51, 0xff]
export const SYNTAX_ERROR = [0x90, 0x60, 0x02, 0xff]
export const NOT_EXECUTABLE = [0x90, 0x61, 0x41, 0xff]

/** What a VISCA message from a panel asks of the camera */
export type ViscaAsk =
	/** Answered here: these reply payloads */
	| { replies: number[][]; motion?: Partial<Motion>; command?: CameraCommand }
	/** For the real camera: a command to pass on (bytes between the address and FF), or an inquiry */
	| { forward: number[]; inquiry: boolean }

const direction = (code: number, forward: number, back: number) => (code === forward ? 1 : code === back ? -1 : 0)

/** The camera-side meaning of one VISCA message: `8x ... FF` */
export function answerVisca(message: Buffer, inquiry: boolean): ViscaAsk {
	const bytes = [...message]
	if (bytes.length < 3 || (bytes[0]! & 0xf0) !== 0x80 || bytes.at(-1) !== 0xff) return { replies: [SYNTAX_ERROR] }
	const body = bytes.slice(1, -1)
	if (inquiry) return { forward: body, inquiry: true }

	const done = (more: { motion?: Partial<Motion>; command?: CameraCommand } = {}): ViscaAsk => ({
		replies: [ACK, COMPLETION],
		...more,
	})
	const [a, b, c, d, e, f, g] = body
	// Pan-tilt drive: 01 06 01 VV WW 0p 0t
	if (a === 0x01 && b === 0x06 && c === 0x01 && body.length === 7) {
		const pan = direction(f!, 0x02, 0x01) * (Math.min(d!, MAX_PAN) / MAX_PAN)
		const tilt = direction(g!, 0x01, 0x02) * (Math.min(e!, MAX_TILT) / MAX_TILT)
		return done({ motion: { pan, tilt } })
	}
	// Home: 01 06 04
	if (a === 0x01 && b === 0x06 && c === 0x04 && body.length === 3) return done({ command: { type: 'home' } })
	// Zoom 01 04 07 xx and focus 01 04 08 xx: 00 stop, 02/03 standard, 2p tele/far, 3p wide/near
	if (a === 0x01 && b === 0x04 && (c === 0x07 || c === 0x08) && body.length === 4) {
		const key = c === 0x07 ? 'zoom' : 'focus'
		let speed = 0
		if (d === 0x02) speed = 0.5
		else if (d === 0x03) speed = -0.5
		else if ((d! & 0xf0) === 0x20) speed = ((d! & 0x0f) + 1) / (MAX_ZOOM_FOCUS + 1)
		else if ((d! & 0xf0) === 0x30) speed = -((d! & 0x0f) + 1) / (MAX_ZOOM_FOCUS + 1)
		return done({ motion: { [key]: speed } })
	}
	// Presets: 01 04 3F 01 pp (set), 02 pp (recall)
	if (a === 0x01 && b === 0x04 && c === 0x3f && body.length === 5 && (d === 0x01 || d === 0x02))
		return done({ command: { type: d === 0x02 ? 'presetRecall' : 'presetSet', preset: e! } })
	// Focus mode: 01 04 38 02 auto, 03 manual; one-push: 01 04 18 01
	if (a === 0x01 && b === 0x04 && c === 0x38 && (d === 0x02 || d === 0x03) && body.length === 4)
		return done({ command: { type: 'autoFocus', enabled: d === 0x02 } })
	if (a === 0x01 && b === 0x04 && c === 0x18 && d === 0x01 && body.length === 4)
		return done({ command: { type: 'onePushFocus' } })
	// Gain up/down: 01 04 0C 02/03
	if (a === 0x01 && b === 0x04 && c === 0x0c && (d === 0x02 || d === 0x03) && body.length === 4)
		return done({ command: { type: 'gain', direction: d === 0x02 ? 1 : -1 } })
	// Iris up/down: 01 04 0B 02/03, so a Sony panel's iris reaches Panasonic cameras too
	if (a === 0x01 && b === 0x04 && c === 0x0b && (d === 0x02 || d === 0x03) && body.length === 4)
		return done({ command: { type: 'iris', direction: d === 0x02 ? 1 : -1 } })
	// Tally from a panel: acknowledged, Levande PTZ's tally comes from the ATEM
	if (a === 0x01 && b === 0x7e && c === 0x01 && d === 0x0a) return done()
	void f
	return { forward: body, inquiry: false }
}

/** Answers to the inquiries a panel asks every camera, for cameras that don't speak VISCA */
export function standInInquiry(body: number[]): number[] | undefined {
	const is = (...expected: number[]) => body.length === expected.length && expected.every((v, i) => body[i] === v)
	// Power: on
	if (is(0x09, 0x04, 0x00)) return [0x90, 0x50, 0x02, 0xff]
	// Version: Sony, a made-up model, ROM 1.00, 8 sockets
	if (is(0x09, 0x00, 0x02)) return [0x90, 0x50, 0x00, 0x01, 0x05, 0x1a, 0x01, 0x00, 0x02, 0xff]
	// Focus mode: auto
	if (is(0x09, 0x04, 0x38)) return [0x90, 0x50, 0x02, 0xff]
	return undefined
}
