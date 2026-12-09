/**
 * Just enough of a Blackmagic ATEM switcher's control protocol to follow its tally: UDP on port
 * 9910, a handshake, an acknowledgement for each packet the switcher wants acknowledged, and the
 * commands that say which source is on program and preview (TlSr), what the inputs are called
 * (InPr) and what the switcher is (_pin). Nothing is ever sent to change the switcher.
 *
 * Each packet: a 12-byte header (5 bits of flags and 11 of length, session id, the packet id being
 * acknowledged, the sender's packet id at bytes 10-11), then commands: a u16 length, two bytes,
 * four letters of name and the command's data.
 */
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'

export const ATEM_PORT = 9910

const FLAG_ACK_REQUEST = 0x01
const FLAG_NEW_SESSION = 0x02
const FLAG_ACK_REPLY = 0x10

const HEADER_LENGTH = 12
/** The opening packet: new session, a client's session id, and the protocol's fixed bytes */
export const HELLO = Buffer.from([
	0x10, 0x14, 0x53, 0xab, 0x00, 0x00, 0x00, 0x00, 0x00, 0x3a, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
])

/** The switcher sends something every half second or so; this long without anything, start again */
const SILENCE_TIMEOUT = 3000
const RETRY_DELAY = 2000

export interface AtemInput {
	id: number
	name: string
}

export interface TallyState {
	/** Sources on program, by ATEM source id (cameras are inputs 1, 2, ...) */
	program: number[]
	preview: number[]
}

export interface AtemStatus {
	host: string
	connected: boolean
	/** As the switcher names itself, e.g. "ATEM Production Studio 4K" */
	model: string | undefined
	/** The switcher's external inputs, for choosing which one a camera is */
	inputs: AtemInput[]
	tally: TallyState
	error: string | undefined
}

interface AtemEvents {
	status: [AtemStatus]
}

/** Acknowledge packet `packetId` in session `session` */
export function ackPacket(session: number, packetId: number): Buffer {
	const buffer = Buffer.alloc(HEADER_LENGTH)
	buffer.writeUInt16BE((FLAG_ACK_REPLY << 11) | HEADER_LENGTH, 0)
	buffer.writeUInt16BE(session, 2)
	buffer.writeUInt16BE(packetId, 4)
	return buffer
}

export interface AtemPacket {
	flags: number
	session: number
	packetId: number
	commands: { name: string; data: Buffer }[]
}

export function parsePacket(packet: Buffer): AtemPacket | undefined {
	if (packet.length < HEADER_LENGTH) return undefined
	const word = packet.readUInt16BE(0)
	const flags = word >> 11
	const length = word & 0x07ff
	if (length !== packet.length) return undefined
	const commands: AtemPacket['commands'] = []
	// A new session's packet carries the handshake, not commands
	if (!(flags & FLAG_NEW_SESSION)) {
		let offset = HEADER_LENGTH
		while (offset + 8 <= packet.length) {
			const size = packet.readUInt16BE(offset)
			if (size < 8 || offset + size > packet.length) break
			commands.push({
				name: packet.toString('latin1', offset + 4, offset + 8),
				data: packet.subarray(offset + 8, offset + size),
			})
			offset += size
		}
	}
	return { flags, session: packet.readUInt16BE(2), packetId: packet.readUInt16BE(10), commands }
}

/** Tally by source: a count, then for each a u16 source id and a byte, bit 0 program, bit 1 preview */
export function parseTallyBySource(data: Buffer): TallyState {
	const program: number[] = []
	const preview: number[] = []
	const count = data.length >= 2 ? data.readUInt16BE(0) : 0
	for (let i = 0; i < count && 2 + i * 3 + 3 <= data.length; i++) {
		const source = data.readUInt16BE(2 + i * 3)
		const flags = data[4 + i * 3]
		if (flags & 0x01) program.push(source)
		if (flags & 0x02) preview.push(source)
	}
	return { program, preview }
}

const nullTerminated = (data: Buffer, start: number, length: number) => {
	const slice = data.subarray(start, start + length)
	const end = slice.indexOf(0)
	return slice.toString('utf8', 0, end < 0 ? slice.length : end).trim()
}

/** Input properties: the source id, then its long name (20 bytes) and short name (4) */
export function parseInputProperties(data: Buffer): AtemInput | undefined {
	if (data.length < 22) return undefined
	return { id: data.readUInt16BE(0), name: nullTerminated(data, 2, 20) }
}

/** Follows one switcher's tally until stopped, reconnecting whenever it goes quiet */
export class AtemTally extends EventEmitter<AtemEvents> {
	#host = ''
	#socket: dgram.Socket | undefined
	#watchdog: ReturnType<typeof setTimeout> | undefined
	#retry: ReturnType<typeof setTimeout> | undefined
	#inputs = new Map<number, string>()
	#status: AtemStatus = {
		host: '',
		connected: false,
		model: undefined,
		inputs: [],
		tally: { program: [], preview: [] },
		error: undefined,
	}

	constructor(private readonly port = ATEM_PORT) {
		super()
	}

	get status(): AtemStatus {
		return this.#status
	}

	/** Follow the switcher at `host`, or none with '' */
	setHost(host: string): void {
		const next = host.trim()
		if (next === this.#host) return
		this.#host = next
		this.#close()
		this.#inputs.clear()
		this.#set({ host: next, connected: false, model: undefined, inputs: [], tally: { program: [], preview: [] }, error: undefined })
		if (next) this.#connect()
	}

	stop(): void {
		this.#host = ''
		this.#close()
	}

	#set(change: Partial<AtemStatus>): void {
		this.#status = { ...this.#status, ...change }
		this.emit('status', this.#status)
	}

	#close(): void {
		clearTimeout(this.#watchdog)
		clearTimeout(this.#retry)
		const socket = this.#socket
		this.#socket = undefined
		try {
			socket?.close()
		} catch {
			// Already closed
		}
	}

	#connect(): void {
		const host = this.#host
		const socket = dgram.createSocket('udp4')
		this.#socket = socket
		socket.on('error', (e) => {
			if (this.#socket !== socket) return
			this.#lost(e.message)
		})
		socket.on('message', (message) => {
			if (this.#socket !== socket) return
			this.#receive(socket, message)
		})
		socket.send(HELLO, this.port, host)
		this.#watch()
	}

	/** Start again if the switcher stays quiet */
	#watch(): void {
		clearTimeout(this.#watchdog)
		this.#watchdog = setTimeout(
			() => this.#lost(this.#status.connected ? 'The switcher stopped answering' : 'No answer from the switcher'),
			SILENCE_TIMEOUT,
		)
	}

	#lost(error: string): void {
		this.#close()
		this.#set({ connected: false, tally: { program: [], preview: [] }, error })
		if (this.#host) this.#retry = setTimeout(() => this.#connect(), RETRY_DELAY)
	}

	#receive(socket: dgram.Socket, message: Buffer): void {
		const packet = parsePacket(message)
		if (!packet) return
		this.#watch()
		if (packet.flags & FLAG_NEW_SESSION) {
			socket.send(ackPacket(packet.session, packet.packetId), this.port, this.#host)
			return
		}
		if (packet.flags & FLAG_ACK_REQUEST) socket.send(ackPacket(packet.session, packet.packetId), this.port, this.#host)

		const change: Partial<AtemStatus> = {}
		for (const { name, data } of packet.commands) {
			if (name === 'TlSr') change.tally = parseTallyBySource(data)
			else if (name === '_pin') change.model = nullTerminated(data, 0, 44)
			else if (name === 'InPr') {
				const input = parseInputProperties(data)
				// External inputs only: black, bars, colours, media players and the like are 0 and 1000+
				if (input && input.id > 0 && input.id < 1000) this.#inputs.set(input.id, input.name)
			}
		}
		if (packet.commands.some((c) => c.name === 'InPr'))
			change.inputs = [...this.#inputs].sort(([a], [b]) => a - b).map(([id, name]) => ({ id, name }))
		if (!this.#status.connected || this.#status.error) {
			change.connected = true
			change.error = undefined
		}
		const tallyChanged = change.tally && JSON.stringify(change.tally) !== JSON.stringify(this.#status.tally)
		if (!tallyChanged) delete change.tally
		if (Object.keys(change).length) this.#set(change)
	}
}
