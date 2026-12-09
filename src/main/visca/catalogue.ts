/**
 * The VISCA camera commands, laid out for the VISCA window: every function Sony's VISCA command
 * list gives a PTZ camera, grouped as a camera's menu would group them. Bytes are what goes
 * between the address byte (8x) and the FF terminator; inquiries likewise (09 ...), their
 * answers the data bytes between `y0 50` and FF.
 *
 * Cameras differ in what they take: one that lacks a function answers "Syntax error" or
 * "Command not executable", which the window shows beside it. Shutter, iris, gain and the
 * like are steps of the camera's own table, so they show as numbers, and the ranges here are
 * generous: a camera refuses a step it doesn't have.
 */

/** A row of buttons, each sending one command */
export interface ViscaButtons {
	kind: 'buttons'
	id: string
	label: string
	buttons: { label: string; bytes: number[] }[]
	note?: string
}

/** One of several settings, read back from the first byte of the inquiry's answer */
export interface ViscaChoice {
	kind: 'choice'
	id: string
	label: string
	inquiry?: number[]
	options: { label: string; value: number; bytes: number[] }[]
	note?: string
}

/**
 * A number, set directly as `nibbles` half-bytes after `prefix` and read back from the low
 * nibbles of the inquiry's answer, with optional step buttons beside it
 */
export interface ViscaLevel {
	kind: 'level'
	id: string
	label: string
	min: number
	max: number
	prefix: number[]
	nibbles: number
	/** Half-bytes of zero between the prefix and the value, where the camera wants them (00 00 0p 0q) */
	padding?: number
	inquiry?: number[]
	steps?: { label: string; bytes: number[] }[]
	/** Show the value in hex, as positions such as zoom and focus are documented */
	hex?: boolean
	/** Values are signed, two's complement over the nibbles, such as pan and tilt */
	signed?: boolean
	/** The value goes as one whole byte, as preset numbers do, not a half-byte per byte */
	wholeByte?: boolean
	note?: string
}

/** Something to read only, decoded as `decode` says */
export interface ViscaReadout {
	kind: 'readout'
	id: string
	label: string
	inquiry: number[]
	decode: 'version' | 'panTilt' | 'hex'
	note?: string
}

export type ViscaControl = ViscaButtons | ViscaChoice | ViscaLevel | ViscaReadout

export interface ViscaSection {
	id: string
	label: string
	controls: ViscaControl[]
}

const ON = 0x02
const OFF = 0x03

/** On/off, the usual 02/03 pair, read back with `inquiry` */
function onOff(id: string, label: string, set: number[], inquiry: number[], note?: string): ViscaChoice {
	return {
		kind: 'choice',
		id,
		label,
		inquiry,
		options: [
			{ label: 'On', value: ON, bytes: [...set, ON] },
			{ label: 'Off', value: OFF, bytes: [...set, OFF] },
		],
		note,
	}
}

/** Reset / up / down on one command byte, as shutter, iris, gain and many others have */
function steps(command: number): { label: string; bytes: number[] }[] {
	return [
		{ label: '−', bytes: [0x01, 0x04, command, 0x03] },
		{ label: '+', bytes: [0x01, 0x04, command, 0x02] },
		{ label: 'Reset', bytes: [0x01, 0x04, command, 0x00] },
	]
}

/** A level set as 00 00 0p 0q after `direct`, stepped with `step`, read with 09 04 `direct` */
function byteLevel(id: string, label: string, step: number, direct: number, max: number, note?: string): ViscaLevel {
	return {
		kind: 'level',
		id,
		label,
		min: 0,
		max,
		prefix: [0x01, 0x04, direct],
		padding: 2,
		nibbles: 2,
		inquiry: [0x09, 0x04, direct],
		steps: steps(step),
		note,
	}
}

/** A pan/tilt drive at medium speed, for moving through the camera's own menu */
const drive = (pan: number, tilt: number) => [0x01, 0x06, 0x01, 0x08, 0x08, pan, tilt]
const DRIVE_STOP = drive(0x03, 0x03)

export const VISCA_CATALOGUE: ViscaSection[] = [
	{
		id: 'system',
		label: 'Power and system',
		controls: [
			{
				kind: 'choice',
				id: 'power',
				label: 'Power',
				inquiry: [0x09, 0x04, 0x00],
				options: [
					{ label: 'On', value: ON, bytes: [0x01, 0x04, 0x00, ON] },
					{ label: 'Standby', value: OFF, bytes: [0x01, 0x04, 0x00, OFF] },
				],
			},
			{ kind: 'readout', id: 'version', label: 'Model', inquiry: [0x09, 0x00, 0x02], decode: 'version' },
			{
				kind: 'choice',
				id: 'tally',
				label: 'Tally lamp',
				inquiry: [0x09, 0x7e, 0x01, 0x0a],
				options: [
					{ label: 'On', value: ON, bytes: [0x01, 0x7e, 0x01, 0x0a, 0x00, ON] },
					{ label: 'Off', value: OFF, bytes: [0x01, 0x7e, 0x01, 0x0a, 0x00, OFF] },
				],
			},
			{
				kind: 'buttons',
				id: 'cancel',
				label: 'Interface',
				buttons: [
					{ label: 'Clear command buffers', bytes: [0x01, 0x00, 0x01] },
					{ label: 'Lens initialise', bytes: [0x01, 0x04, 0x19, 0x01] },
					{ label: 'Camera reset', bytes: [0x01, 0x04, 0x19, 0x03] },
				],
				note: 'Lens initialise and camera reset re-home the lens and take a few seconds',
			},
		],
	},
	{
		id: 'zoom',
		label: 'Zoom',
		controls: [
			{
				kind: 'level',
				id: 'zoomPosition',
				label: 'Zoom position',
				min: 0,
				max: 0x7ac0,
				prefix: [0x01, 0x04, 0x47],
				nibbles: 4,
				inquiry: [0x09, 0x04, 0x47],
				hex: true,
				steps: [
					{ label: 'Wide', bytes: [0x01, 0x04, 0x07, 0x03] },
					{ label: 'Stop', bytes: [0x01, 0x04, 0x07, 0x00] },
					{ label: 'Tele', bytes: [0x01, 0x04, 0x07, 0x02] },
				],
				note: '0000 is wide; optical zoom ends at 4000 on most Sony cameras, digital beyond',
			},
			onOff('digitalZoom', 'Digital zoom', [0x01, 0x04, 0x06], [0x09, 0x04, 0x06]),
		],
	},
	{
		id: 'focus',
		label: 'Focus',
		controls: [
			{
				kind: 'choice',
				id: 'focusMode',
				label: 'Focus mode',
				inquiry: [0x09, 0x04, 0x38],
				options: [
					{ label: 'Auto', value: ON, bytes: [0x01, 0x04, 0x38, ON] },
					{ label: 'Manual', value: OFF, bytes: [0x01, 0x04, 0x38, OFF] },
				],
			},
			{
				kind: 'buttons',
				id: 'focusActions',
				label: 'Focus',
				buttons: [
					{ label: 'One-push AF', bytes: [0x01, 0x04, 0x18, 0x01] },
					{ label: 'Infinity', bytes: [0x01, 0x04, 0x18, 0x02] },
					{ label: 'Near', bytes: [0x01, 0x04, 0x08, 0x03] },
					{ label: 'Stop', bytes: [0x01, 0x04, 0x08, 0x00] },
					{ label: 'Far', bytes: [0x01, 0x04, 0x08, 0x02] },
				],
			},
			{
				kind: 'level',
				id: 'focusPosition',
				label: 'Focus position',
				min: 0,
				max: 0xffff,
				prefix: [0x01, 0x04, 0x48],
				nibbles: 4,
				inquiry: [0x09, 0x04, 0x48],
				hex: true,
				note: 'Takes effect in manual focus. The range depends on the lens.',
			},
			{
				kind: 'choice',
				id: 'afMode',
				label: 'AF mode',
				inquiry: [0x09, 0x04, 0x57],
				options: [
					{ label: 'Normal', value: 0x00, bytes: [0x01, 0x04, 0x57, 0x00] },
					{ label: 'Interval', value: 0x01, bytes: [0x01, 0x04, 0x57, 0x01] },
					{ label: 'Zoom trigger', value: 0x02, bytes: [0x01, 0x04, 0x57, 0x02] },
				],
			},
			{
				kind: 'choice',
				id: 'afSensitivity',
				label: 'AF sensitivity',
				inquiry: [0x09, 0x04, 0x58],
				options: [
					{ label: 'Normal', value: ON, bytes: [0x01, 0x04, 0x58, ON] },
					{ label: 'Low', value: OFF, bytes: [0x01, 0x04, 0x58, OFF] },
				],
			},
		],
	},
	{
		id: 'exposure',
		label: 'Exposure',
		controls: [
			{
				kind: 'choice',
				id: 'aeMode',
				label: 'Exposure mode',
				inquiry: [0x09, 0x04, 0x39],
				options: [
					{ label: 'Full auto', value: 0x00, bytes: [0x01, 0x04, 0x39, 0x00] },
					{ label: 'Manual', value: 0x03, bytes: [0x01, 0x04, 0x39, 0x03] },
					{ label: 'Shutter priority', value: 0x0a, bytes: [0x01, 0x04, 0x39, 0x0a] },
					{ label: 'Iris priority', value: 0x0b, bytes: [0x01, 0x04, 0x39, 0x0b] },
					{ label: 'Bright', value: 0x0d, bytes: [0x01, 0x04, 0x39, 0x0d] },
				],
				note: 'Shutter, iris and gain can only be set in the modes that leave them to you',
			},
			byteLevel('shutter', 'Shutter', 0x0a, 0x4a, 0x21),
			byteLevel('iris', 'Iris', 0x0b, 0x4b, 0x1f),
			byteLevel('gain', 'Gain', 0x0c, 0x4c, 0x0f),
			{
				kind: 'level',
				id: 'gainLimit',
				label: 'Gain limit',
				min: 4,
				max: 0x0f,
				prefix: [0x01, 0x04, 0x2c],
				nibbles: 1,
				inquiry: [0x09, 0x04, 0x2c],
			},
			byteLevel('bright', 'Bright', 0x0d, 0x4d, 0x1f, 'In Bright mode'),
			onOff('expComp', 'Exposure compensation', [0x01, 0x04, 0x3e], [0x09, 0x04, 0x3e]),
			byteLevel('expCompLevel', 'Compensation level', 0x0e, 0x4e, 0x0e, '07 is 0'),
			onOff('backlight', 'Backlight compensation', [0x01, 0x04, 0x33], [0x09, 0x04, 0x33]),
			onOff('spotlight', 'Spotlight compensation', [0x01, 0x04, 0x3a], [0x09, 0x04, 0x3a]),
			onOff('wdr', 'Wide dynamic range', [0x01, 0x04, 0x3d], [0x09, 0x04, 0x3d]),
		],
	},
	{
		id: 'whiteBalance',
		label: 'White balance',
		controls: [
			{
				kind: 'choice',
				id: 'wbMode',
				label: 'White balance',
				inquiry: [0x09, 0x04, 0x35],
				options: [
					{ label: 'Auto', value: 0x00, bytes: [0x01, 0x04, 0x35, 0x00] },
					{ label: 'Indoor (3200 K)', value: 0x01, bytes: [0x01, 0x04, 0x35, 0x01] },
					{ label: 'Outdoor (5600 K)', value: 0x02, bytes: [0x01, 0x04, 0x35, 0x02] },
					{ label: 'One-push', value: 0x03, bytes: [0x01, 0x04, 0x35, 0x03] },
					{ label: 'Auto tracking (ATW)', value: 0x04, bytes: [0x01, 0x04, 0x35, 0x04] },
					{ label: 'Manual', value: 0x05, bytes: [0x01, 0x04, 0x35, 0x05] },
					{ label: 'Outdoor auto', value: 0x06, bytes: [0x01, 0x04, 0x35, 0x06] },
					{ label: 'Sodium lamp auto', value: 0x07, bytes: [0x01, 0x04, 0x35, 0x07] },
					{ label: 'Sodium lamp', value: 0x08, bytes: [0x01, 0x04, 0x35, 0x08] },
				],
			},
			{
				kind: 'buttons',
				id: 'wbTrigger',
				label: 'One-push white balance',
				buttons: [{ label: 'Take white now', bytes: [0x01, 0x04, 0x10, 0x05] }],
				note: 'In One-push mode, with the camera on something white',
			},
			byteLevel('rGain', 'Red gain', 0x03, 0x43, 0xff, 'In Manual white balance'),
			byteLevel('bGain', 'Blue gain', 0x04, 0x44, 0xff, 'In Manual white balance'),
		],
	},
	{
		id: 'picture',
		label: 'Picture',
		controls: [
			byteLevel('aperture', 'Sharpness (aperture)', 0x02, 0x42, 0x0f),
			{
				kind: 'level',
				id: 'chroma',
				label: 'Colour level',
				min: 0,
				max: 0x0f,
				prefix: [0x01, 0x04, 0x49],
				padding: 3,
				nibbles: 1,
				inquiry: [0x09, 0x04, 0x49],
			},
			{
				kind: 'level',
				id: 'noiseReduction',
				label: 'Noise reduction',
				min: 0,
				max: 5,
				prefix: [0x01, 0x04, 0x53],
				nibbles: 1,
				inquiry: [0x09, 0x04, 0x53],
				note: '0 is off',
			},
			{
				kind: 'level',
				id: 'gamma',
				label: 'Gamma',
				min: 0,
				max: 0x0f,
				prefix: [0x01, 0x04, 0x5b],
				nibbles: 1,
				inquiry: [0x09, 0x04, 0x5b],
			},
			onOff('highResolution', 'High resolution', [0x01, 0x04, 0x52], [0x09, 0x04, 0x52]),
			{
				kind: 'choice',
				id: 'defog',
				label: 'Defog',
				inquiry: [0x09, 0x04, 0x37],
				options: [
					{ label: 'On', value: ON, bytes: [0x01, 0x04, 0x37, ON, 0x00] },
					{ label: 'Off', value: OFF, bytes: [0x01, 0x04, 0x37, OFF, 0x00] },
				],
			},
			{
				kind: 'choice',
				id: 'pictureEffect',
				label: 'Picture effect',
				inquiry: [0x09, 0x04, 0x63],
				options: [
					{ label: 'Off', value: 0x00, bytes: [0x01, 0x04, 0x63, 0x00] },
					{ label: 'Negative', value: 0x02, bytes: [0x01, 0x04, 0x63, 0x02] },
					{ label: 'Black and white', value: 0x04, bytes: [0x01, 0x04, 0x63, 0x04] },
				],
			},
			onOff('stabilizer', 'Image stabilizer', [0x01, 0x04, 0x34], [0x09, 0x04, 0x34]),
			onOff('freeze', 'Freeze picture', [0x01, 0x04, 0x62], [0x09, 0x04, 0x62]),
		],
	},
	{
		id: 'orientation',
		label: 'Mounting and night',
		controls: [
			onOff('mirror', 'Mirror (left/right)', [0x01, 0x04, 0x61], [0x09, 0x04, 0x61]),
			onOff('flip', 'Flip (upside down)', [0x01, 0x04, 0x66], [0x09, 0x04, 0x66]),
			onOff('irCut', 'Night mode (IR cut filter out)', [0x01, 0x04, 0x01], [0x09, 0x04, 0x01]),
			onOff('autoIr', 'Automatic night mode', [0x01, 0x04, 0x51], [0x09, 0x04, 0x51]),
		],
	},
	{
		id: 'panTilt',
		label: 'Pan and tilt',
		controls: [
			{
				kind: 'readout',
				id: 'panTiltPosition',
				label: 'Position',
				inquiry: [0x09, 0x06, 0x12],
				decode: 'panTilt',
			},
			{
				kind: 'buttons',
				id: 'panTiltActions',
				label: 'Pan and tilt',
				buttons: [
					{ label: 'Home', bytes: [0x01, 0x06, 0x04] },
					{ label: 'Reset (recalibrate)', bytes: [0x01, 0x06, 0x05] },
					{ label: 'Stop', bytes: DRIVE_STOP },
				],
			},
		],
	},
	{
		id: 'presets',
		label: 'Presets',
		controls: [
			{
				kind: 'level',
				id: 'presetRecall',
				label: 'Recall preset',
				min: 0,
				// FF would end the message
				max: 0xfe,
				prefix: [0x01, 0x04, 0x3f, 0x02],
				nibbles: 2,
				wholeByte: true,
				note: 'Numbered from 0 on the wire: preset 1 in the main window is 0 here',
			},
			{
				kind: 'level',
				id: 'presetSet',
				label: 'Save preset',
				min: 0,
				// FF would end the message
				max: 0xfe,
				prefix: [0x01, 0x04, 0x3f, 0x01],
				nibbles: 2,
				wholeByte: true,
			},
			{
				kind: 'level',
				id: 'presetReset',
				label: 'Clear preset',
				min: 0,
				// FF would end the message
				max: 0xfe,
				prefix: [0x01, 0x04, 0x3f, 0x00],
				nibbles: 2,
				wholeByte: true,
			},
		],
	},
	{
		id: 'menu',
		label: 'Camera menu (on the picture)',
		controls: [
			{
				kind: 'buttons',
				id: 'menuShow',
				label: 'Menu',
				buttons: [
					{ label: 'Open', bytes: [0x01, 0x06, 0x06, ON] },
					{ label: 'Close', bytes: [0x01, 0x06, 0x06, OFF] },
					{ label: 'Open/close', bytes: [0x01, 0x06, 0x06, 0x10] },
				],
			},
			{
				kind: 'buttons',
				id: 'menuMove',
				label: 'Move',
				buttons: [
					{ label: 'Up', bytes: drive(0x03, 0x01) },
					{ label: 'Down', bytes: drive(0x03, 0x02) },
					{ label: 'Left', bytes: drive(0x01, 0x03) },
					{ label: 'Right', bytes: drive(0x02, 0x03) },
					{ label: 'Enter', bytes: [0x01, 0x7e, 0x01, 0x02, 0x00, 0x01] },
				],
				note: 'The arrows are pan/tilt moves, which the camera reads as menu steps while its menu is open',
			},
		],
	},
]

export function findControl(id: string): ViscaControl | undefined {
	for (const section of VISCA_CATALOGUE) {
		const control = section.controls.find((c) => c.id === id)
		if (control) return control
	}
	return undefined
}

/** The bytes for a level's value: prefix, any zero padding, then the value a half-byte each */
export function levelBytes(level: ViscaLevel, value: number): number[] {
	if (!Number.isInteger(value) || value < level.min || value > level.max)
		throw new RangeError(`${level.label} goes from ${level.min} to ${level.max}`)
	if (level.wholeByte) return [...level.prefix, value]
	const raw = value < 0 ? value + 16 ** level.nibbles : value
	const nibbles = Array.from({ length: level.nibbles }, (_, i) => (raw >> (4 * (level.nibbles - 1 - i))) & 0x0f)
	return [...level.prefix, ...Array<number>(level.padding ?? 0).fill(0), ...nibbles]
}

/** A number from the low half of each byte, highest first: 0p 0q 0r 0s → 0xpqrs */
export function fromNibbles(bytes: number[], signed = false): number {
	const value = bytes.reduce((v, b) => v * 16 + (b & 0x0f), 0)
	const top = 16 ** bytes.length
	return signed && value >= top / 2 ? value - top : value
}

/** A value read back for the window: a number, the option's label, or text */
export type ViscaValue = { value: number | string } | { error: string }

const hex = (bytes: number[]) => bytes.map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')

/** Turn the answer to a control's inquiry into what the window shows */
export function decodeAnswer(control: ViscaControl, data: number[]): number | string {
	switch (control.kind) {
		case 'choice':
			return data[0] ?? -1
		case 'level':
			return fromNibbles(data.slice(-(control.nibbles + (control.padding ?? 0))), control.signed)
		case 'readout':
			switch (control.decode) {
				case 'version':
					// Vendor (2 bytes), model (2), ROM version (2), sockets (1)
					return data.length >= 6
						? `vendor ${hex(data.slice(0, 2))}, model ${hex(data.slice(2, 4))}, ROM ${hex(data.slice(4, 6))}`
						: hex(data)
				case 'panTilt': {
					// Pan as five or four nibbles, then tilt as four
					const tilt = fromNibbles(data.slice(-4), true)
					const pan = fromNibbles(data.slice(0, data.length - 4), true)
					return `pan ${pan}, tilt ${tilt}`
				}
				case 'hex':
					return hex(data)
			}
			break
		case 'buttons':
			return hex(data)
	}
	return hex(data)
}

/** Parse "81 01 04 07 02 FF", "01 04 07 02" or "01040702" into the message body */
export function parseHex(text: string): number[] {
	const clean = text.replace(/[^0-9a-fA-F]/g, '')
	if (!clean || clean.length % 2) throw new RangeError('Give whole bytes in hex, such as 01 04 07 02')
	let bytes = clean.match(/../g)!.map((b) => parseInt(b, 16))
	// Leave out an address byte and terminator, if given
	if (bytes[0] >= 0x80 && bytes[0] <= 0x8f) bytes = bytes.slice(1)
	if (bytes.at(-1) === 0xff) bytes = bytes.slice(0, -1)
	return bytes
}

export { hex as toHex }
