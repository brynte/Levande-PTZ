/**
 * The camera side of Panasonic's AW protocol, for a Panasonic remote controller (AW-RP60 and the
 * like) that takes Levande PTZ for one of its cameras. Requests come as HTTP GETs:
 *
 * - `/cgi-bin/aw_ptz?cmd=#PTS5050&res=1` (pan/tilt and lens, commands starting with #)
 * - `/cgi-bin/aw_cam?cmd=QID&res=1` (camera settings, commands with a colon before the data)
 * - `/cgi-bin/event?connect=start&my_port=31004&uid=0` (update notifications to the controller)
 * - `/cgi-bin/man_session?command=get` and `/live/camdata.html`
 *
 * Each command is answered with its echo: the first letter in lower case for #-commands
 * (`#PTS5050` → `pTS5050`), the same text for camera commands. Anything Levande PTZ can't do is
 * answered `eR1:<name>` or `ER1:<name>` (unsupported), as a camera would.
 *
 * Speeds are two digits centred on 50 (01-49 one way, 51-99 the other), becoming fractions of the
 * real camera's top speed. From Panasonic's "Integrated Camera Interface Specifications".
 */
import type { CameraCommand, Motion } from '../visca/camera.js'

/** What Levande PTZ answers as, so the controller treats it as a camera with every function */
export const AW_MODEL = 'AW-UE150'
export const AW_VERSION = 'V01.00'

/** What a panel asks of the real camera: the reply, and a movement, command or notification */
export interface PanelAnswer {
	/** The HTTP body, or the VISCA reply packets */
	reply: string
	/** HTTP status, 200 unless said */
	status?: number
	motion?: Partial<Motion>
	command?: CameraCommand
	/** Sent to the controllers that asked for update notifications */
	notify?: string[]
	/** The controller asked for notifications on this TCP port, or to stop them */
	events?: { connect: boolean; port: number }
}

/** What a camera remembers between a panel's requests */
export interface AwState {
	/** Last preset recalled or stored, 0-based */
	preset: number
	autoFocus: boolean
	/** Last gain value the controller set (OGU), for stepping the real camera's gain */
	gain: number | undefined
	tallyRed: boolean
	tallyGreen: boolean
	lensInfo: boolean
}

export const newAwState = (): AwState => ({
	preset: 0,
	autoFocus: true,
	gain: undefined,
	tallyRed: false,
	tallyGreen: false,
	lensInfo: false,
})

/** "50"-centred digits to -1..1 */
export const speedFraction = (digits: string): number => {
	const value = Number.parseInt(digits, 10)
	if (!Number.isFinite(value) || value < 1 || value > 99) return 0
	return (value - 50) / 49
}

const two = (n: number) => String(n).padStart(2, '0')

const ok = (reply: string, more: Partial<PanelAnswer> = {}): PanelAnswer => ({ reply, ...more })

/** The name of a command, for an error: the letters after # (or before the colon) */
const nameOf = (cmd: string) => (cmd.startsWith('#') ? (cmd.slice(1).match(/^[A-Z]+/i)?.[0] ?? '') : cmd.split(':')[0]!)

/** Answer one `cmd` sent to aw_ptz or aw_cam */
export function answerAw(cgi: 'aw_ptz' | 'aw_cam', cmd: string, state: AwState): PanelAnswer {
	if (cgi === 'aw_ptz') return answerPtz(cmd, state)
	return answerCam(cmd, state)
}

function answerPtz(cmd: string, state: AwState): PanelAnswer {
	const unsupported = (): PanelAnswer => ok(`eR1:${nameOf(cmd)}`)
	let m: RegExpMatchArray | null
	if ((m = cmd.match(/^#PTS(\d\d)(\d\d)$/)))
		return ok(`pTS${m[1]}${m[2]}`, { motion: { pan: speedFraction(m[1]!), tilt: speedFraction(m[2]!) } })
	if ((m = cmd.match(/^#P(\d\d)$/))) return ok(`pS${m[1]}`, { motion: { pan: speedFraction(m[1]!) } })
	if ((m = cmd.match(/^#T(\d\d)$/))) return ok(`tS${m[1]}`, { motion: { tilt: speedFraction(m[1]!) } })
	if ((m = cmd.match(/^#Z(\d\d)$/))) return ok(`zS${m[1]}`, { motion: { zoom: speedFraction(m[1]!) } })
	if ((m = cmd.match(/^#F(\d\d)$/))) return ok(`fS${m[1]}`, { motion: { focus: speedFraction(m[1]!) } })
	if ((m = cmd.match(/^#R(\d\d)$/))) {
		state.preset = Number(m[1])
		// The camera answers at once and posts q<nn> when it gets there; Levande PTZ can't tell when
		return ok(`s${m[1]}`, { command: { type: 'presetRecall', preset: state.preset }, notify: [`q${m[1]}`] })
	}
	if ((m = cmd.match(/^#M(\d\d)$/))) {
		state.preset = Number(m[1])
		return ok(`s${m[1]}`, { command: { type: 'presetSet', preset: state.preset } })
	}
	if (cmd === '#S') return ok(`s${two(state.preset)}`)
	if ((m = cmd.match(/^#D1([01])$/))) {
		state.autoFocus = m[1] === '1'
		return ok(`d1${m[1]}`, { command: { type: 'autoFocus', enabled: state.autoFocus }, notify: [`d1${m[1]}`] })
	}
	if (cmd === '#D1') return ok(`d1${state.autoFocus ? 1 : 0}`)
	if ((m = cmd.match(/^#DA([01])$/))) {
		state.tallyRed = m[1] === '1'
		return ok(`dA${m[1]}`)
	}
	if (cmd === '#DA') return ok(`dA${state.tallyRed ? 1 : 0}`)
	// Power: always on. A controller's standby is not passed on to the real camera.
	if (cmd === '#O' || cmd === '#O1') return ok('p1')
	if (cmd === '#O0') return ok('p1')
	if ((m = cmd.match(/^#APC([0-9A-F]{4})([0-9A-F]{4})$/i))) {
		const home = m[1]!.toUpperCase() === '8000' && m[2]!.toUpperCase() === '8000'
		return home ? ok(`aPC${m[1]}${m[2]}`, { command: { type: 'home' } }) : unsupported()
	}
	if (cmd === '#APC') return ok('aPC80008000')
	if ((m = cmd.match(/^#LPC([01])$/))) {
		state.lensInfo = m[1] === '1'
		return ok(`lPC${m[1]}`)
	}
	// Positions aren't known; the wide end and mid focus and iris
	if (cmd === '#LPI') return ok('lPI555800800')
	return unsupported()
}

function answerCam(cmd: string, state: AwState): PanelAnswer {
	let m: RegExpMatchArray | null
	if (cmd === 'QID') return ok(`OID:${AW_MODEL}`)
	if (cmd === 'QSV') return ok(`OSV:${AW_VERSION}`)
	if (cmd === 'OSE:69:1') return ok(cmd, { command: { type: 'onePushFocus' } })
	if ((m = cmd.match(/^TL([RG]):([01])$/))) {
		if (m[1] === 'R') state.tallyRed = m[2] === '1'
		else state.tallyGreen = m[2] === '1'
		return ok(cmd)
	}
	if (cmd === 'QLR') return ok(`TLR:${state.tallyRed ? 1 : 0}`)
	if (cmd === 'QLG') return ok(`TLG:${state.tallyGreen ? 1 : 0}`)
	// Gain as a value: the real camera's gain can only be stepped, so step it towards the change
	if ((m = cmd.match(/^OGU:([0-9A-F]{2})$/i))) {
		const value = Number.parseInt(m[1]!, 16)
		const before = state.gain
		state.gain = value
		const step = before === undefined || value === before ? undefined : value > before ? 1 : -1
		return ok(cmd, step ? { command: { type: 'gain', direction: step } } : {})
	}
	if (cmd === 'QGU') return ok(`OGU:${(state.gain ?? 8).toString(16).toUpperCase().padStart(2, '0')}`)
	return ok(`ER1:${nameOf(cmd)}`)
}

/** Everything a controller reads in one go at the start: what Levande PTZ can say for certain */
export function awCamData(state: AwState): string {
	return [
		'p1',
		`OID:${AW_MODEL}`,
		`OSV:${AW_VERSION}`,
		`d1${state.autoFocus ? 1 : 0}`,
		`s${two(state.preset)}`,
		`dA${state.tallyRed ? 1 : 0}`,
		`TLR:${state.tallyRed ? 1 : 0}`,
		`TLG:${state.tallyGreen ? 1 : 0}`,
		'lPI555800800',
	]
		.map((line) => `${line}\r\n`)
		.join('')
}

/**
 * An update notification as sent to a controller's TCP port: 22 reserved bytes, a 2-byte size,
 * 4 reserved bytes, the text between CR LFs, then 24 reserved bytes. The size counts the text and
 * 8 bytes more.
 */
export function awNotification(text: string): Buffer {
	const info = Buffer.from(`\r\n${text}\r\n`, 'latin1')
	const packet = Buffer.alloc(22 + 2 + 4 + info.length + 24)
	packet.writeUInt16BE(info.length + 8, 22)
	info.copy(packet, 28)
	return packet
}
