/**
 * A small RTSP server for one live H.264 stream, so a controller with a screen (a DJI RC Pro, a
 * tablet) can watch the picture in any RTSP player, such as VLC.
 *
 * Players get RTP either over UDP or interleaved in the RTSP connection (TCP). A player starts at
 * the next key frame, and one that falls behind over TCP skips ahead to the next key frame rather
 * than lagging further.
 */
import type { ViewerTally } from './label.js'
import { EventEmitter } from 'node:events'
import dgram from 'node:dgram'
import net from 'node:net'
import { randomBytes } from 'node:crypto'
import { listNetworks, networkName } from '../network.js'
import { ViewerServer, type ViewerFiles } from './viewer.js'
import { fmtp, NAL_IDR, NAL_PPS, NAL_SPS, nalType, RTP_CLOCK, RtpPacketizer, splitAnnexB } from './h264.js'

export const STREAM_PATH = 'live'
/** Unanswered for this long, a UDP player is taken to be gone. Players refresh with any request. */
const SESSION_TIMEOUT = 60
/** Over TCP, more than this waiting to be sent means the player can't keep up */
const MAX_BUFFERED = 2 * 1024 * 1024

export interface RtspStatus {
	listening: boolean
	/** One per network address the stream is offered on */
	urls: string[]
	/** The same addresses for a browser: the viewer page */
	viewerUrls: string[]
	/** The chosen network is not connected: players can't reach the stream until it is */
	networkMissing: string | undefined
	/** RTSP players and browser viewers watching */
	clients: number
	error: string | undefined
}

export interface RtspEvents {
	status: [RtspStatus]
	/** A player is waiting for a key frame: the encoder should send one now */
	keyframe: []
	/** Whether browser viewers want JPEG frames */
	jpeg: [boolean]
}

interface Client {
	session: string
	socket: net.Socket
	transport: 'tcp' | 'udp'
	/** TCP: the interleaved channel for RTP */
	channel: number
	/** UDP: where to send RTP */
	udpHost: string
	udpPort: number
	playing: boolean
	waitingForKeyframe: boolean
	packetizer: RtpPacketizer
	lastSeen: number
}

interface Request {
	method: string
	url: string
	headers: Record<string, string>
}

export class RtspServer extends EventEmitter<RtspEvents> {
	#server: net.Server | undefined
	#udp: dgram.Socket | undefined
	#udpPort = 0
	#port = 0
	readonly #clients = new Map<string, Client>()
	#sps: Uint8Array | undefined
	#pps: Uint8Array | undefined
	#status: RtspStatus = {
		listening: false,
		urls: [],
		viewerUrls: [],
		networkMissing: undefined,
		clients: 0,
		error: undefined,
	}
	readonly #viewer: ViewerServer

	/** With the viewer's files, browsers get the page at http://<address>:<port>/ */
	constructor(viewerFiles?: ViewerFiles) {
		super()
		this.#viewer = new ViewerServer(viewerFiles)
		this.#viewer.on('keyframe', () => this.emit('keyframe'))
		this.#viewer.on('viewers', () => this.#setStatus({}))
		this.#viewer.on('jpeg', (wanted) => this.emit('jpeg', wanted))
	}
	/** The interface to offer the stream on; empty = every one */
	#network = ''
	#sweep: ReturnType<typeof setInterval> | undefined

	get status(): RtspStatus {
		return this.#status
	}

	/** Whether a player could be told what the stream is: the parameter sets have arrived */
	get ready(): boolean {
		return !!this.#sps && !!this.#pps
	}

	/** Offer the stream on one network only (an interface such as "en0"), or on all with "" */
	setNetwork(network: string): void {
		this.#network = network
		for (const client of this.#clients.values()) if (!this.#allowed(client.socket)) client.socket.destroy()
		if (this.#server) this.#refreshUrls()
	}

	/** What browser viewers show over the picture */
	setLabel(label: string, tally: ViewerTally = ''): void {
		this.#viewer.setLabel(label, tally)
	}

	#allowed(socket: net.Socket): boolean {
		if (!this.#network) return true
		const local = (socket.localAddress ?? '').replace(/^::ffff:/, '')
		// The computer itself may always watch
		if (local === '127.0.0.1') return true
		return listNetworks().some((n) => n.id === this.#network && n.address === local)
	}

	#refreshUrls(): void {
		const offered = listNetworks().filter((n) => !this.#network || n.id === this.#network)
		const current = offered.map((n) => `rtsp://${n.address}:${this.#port}/${STREAM_PATH}`)
		const viewerUrls = offered.map((n) => `http://${n.address}:${this.#port}/`)
		const missing = this.#network && offered.length === 0 ? networkName(this.#network) : undefined
		if (current.join() !== this.#status.urls.join() || missing !== this.#status.networkMissing)
			this.#setStatus({ urls: current, viewerUrls, networkMissing: missing })
	}

	async start(port: number): Promise<void> {
		await this.stop()
		this.#port = port
		try {
			this.#udp = await bindUdp()
			this.#udpPort = this.#udp.address().port
			const server = net.createServer((socket) => this.#connection(socket))
			await new Promise<void>((resolve, reject) => {
				server.once('error', reject)
				server.listen(port, () => {
					server.off('error', reject)
					resolve()
				})
			})
			server.on('error', (e) => this.#setStatus({ error: e.message }))
			this.#server = server
			this.#port = (server.address() as net.AddressInfo).port
			this.#sweep = setInterval(() => this.#dropIdle(), 5000)
			this.#setStatus({ listening: true, error: undefined })
			this.#refreshUrls()
		} catch (e) {
			await this.stop()
			const message = (e as NodeJS.ErrnoException).code === 'EADDRINUSE' ? `Port ${port} is in use` : String(e)
			this.#setStatus({ error: message })
		}
	}

	get port(): number {
		return this.#port
	}

	async stop(): Promise<void> {
		clearInterval(this.#sweep)
		for (const client of this.#clients.values()) client.socket.destroy()
		this.#clients.clear()
		const server = this.#server
		this.#server = undefined
		this.#udp?.close()
		this.#udp = undefined
		if (server) await new Promise<void>((resolve) => server.close(() => resolve()))
		this.#sps = this.#pps = undefined
		this.#viewer.close()
		this.#setStatus({ listening: false, urls: [], viewerUrls: [], networkMissing: undefined, clients: 0 })
	}

	get jpegWanted(): boolean {
		return this.#viewer.jpegWanted
	}

	/** One frame as a JPEG, for browser viewers in JPEG mode */
	pushJpeg(image: Uint8Array): void {
		this.#viewer.pushJpeg(image)
	}

	/** One encoded frame, Annex B, with its capture time in microseconds */
	push(frame: Uint8Array, timestampUs: number): void {
		const nals = splitAnnexB(frame)
		const keyframe = nals.some((n) => nalType(n) === NAL_IDR)
		for (const nal of nals) {
			if (nalType(nal) === NAL_SPS) this.#sps = Uint8Array.from(nal)
			if (nalType(nal) === NAL_PPS) this.#pps = Uint8Array.from(nal)
		}
		const timestamp = Math.round((timestampUs * RTP_CLOCK) / 1e6)

		if (this.#viewer.count) {
			const withSets =
				keyframe && !nals.some((n) => nalType(n) === NAL_SPS) && this.ready
					? Buffer.concat([annexB(this.#sps!), annexB(this.#pps!), Buffer.from(frame)])
					: frame
			this.#viewer.push(withSets, keyframe, timestampUs, this.#sps, this.#pps)
		}

		for (const client of this.#clients.values()) {
			if (!client.playing) continue
			if (client.waitingForKeyframe) {
				if (!keyframe) continue
				client.waitingForKeyframe = false
			}
			// A key frame starts with its parameter sets, so a player that joined late can decode it
			const sendNals =
				keyframe && !nals.some((n) => nalType(n) === NAL_SPS) && this.ready ? [this.#sps!, this.#pps!, ...nals] : nals
			const packets = client.packetizer.packets(sendNals, timestamp)
			if (client.transport === 'udp') {
				for (const packet of packets) this.#udp?.send(packet, client.udpPort, client.udpHost)
			} else {
				if (client.socket.writableLength > MAX_BUFFERED) {
					client.waitingForKeyframe = true
					this.emit('keyframe')
					continue
				}
				for (const packet of packets) {
					const head = Buffer.from([0x24, client.channel, packet.length >> 8, packet.length & 0xff])
					client.socket.write(Buffer.concat([head, packet]))
				}
			}
		}
	}

	#setStatus(change: Partial<RtspStatus>): void {
		const playing = [...this.#clients.values()].filter((c) => c.playing).length
		this.#status = { ...this.#status, ...change, clients: playing + this.#viewer.count }
		this.emit('status', this.#status)
	}

	#dropIdle(): void {
		// Networks come and go (a cable pulled, another Wi-Fi): keep the addresses current
		this.#refreshUrls()
		const now = Date.now()
		for (const [session, client] of this.#clients) {
			// Over TCP the connection itself says when the player leaves
			if (client.transport === 'udp' && now - client.lastSeen > SESSION_TIMEOUT * 1500) {
				this.#clients.delete(session)
				this.#setStatus({})
			}
		}
	}

	#connection(socket: net.Socket): void {
		// Came in over another network than the one chosen
		if (!this.#allowed(socket)) {
			socket.destroy()
			return
		}
		socket.setNoDelay(true)
		let buffer = Buffer.alloc(0)
		const sessions = new Set<string>()

		const onData = (chunk: Buffer) => {
			buffer = Buffer.concat([buffer, chunk])
			for (;;) {
				// Interleaved RTCP from the player: skip it
				if (buffer[0] === 0x24) {
					if (buffer.length < 4) return
					const length = 4 + buffer.readUInt16BE(2)
					if (buffer.length < length) return
					buffer = buffer.subarray(length)
					continue
				}
				const end = buffer.indexOf('\r\n\r\n')
				if (end < 0) {
					if (buffer.length > 16384) socket.destroy()
					return
				}
				const head = buffer.subarray(0, end).toString('latin1')
				const request = parseRequest(head)
				const length = Number(request?.headers['content-length'] ?? 0)
				if (buffer.length < end + 4 + length) return
				buffer = buffer.subarray(end + 4 + length)
				if (!request) {
					socket.write('RTSP/1.0 400 Bad Request\r\n\r\n')
					continue
				}
				this.#handle(request, socket, sessions)
			}
		}
		// A browser asks over HTTP on the same port: the viewer page takes that connection
		socket.once('data', (first: Buffer) => {
			if (/^(GET|HEAD) \S+ HTTP\/1\.[01]\r?\n/.test(first.subarray(0, 2048).toString('latin1'))) {
				socket.off('close', gone)
				socket.off('error', destroy)
				this.#viewer.accept(socket, first)
				return
			}
			socket.on('data', onData)
			onData(first)
		})
		const gone = () => {
			for (const session of sessions) this.#clients.delete(session)
			if (sessions.size) this.#setStatus({})
			sessions.clear()
		}
		const destroy = () => socket.destroy()
		socket.on('close', gone)
		socket.on('error', destroy)
	}

	#handle(request: Request, socket: net.Socket, sessions: Set<string>): void {
		const cseq = request.headers['cseq'] ?? '0'
		const reply = (code: string, headers: Record<string, string> = {}, body = '') => {
			const lines = [`RTSP/1.0 ${code}`, `CSeq: ${cseq}`, 'Server: Levande PTZ']
			for (const [name, value] of Object.entries(headers)) lines.push(`${name}: ${value}`)
			if (body) lines.push(`Content-Length: ${Buffer.byteLength(body)}`)
			socket.write(`${lines.join('\r\n')}\r\n\r\n${body}`)
		}
		const sessionId = request.headers['session']?.split(';')[0].trim()
		const client = sessionId ? this.#clients.get(sessionId) : undefined
		if (client) client.lastSeen = Date.now()

		if (!request.method.match(/^(OPTIONS|GET_PARAMETER|SET_PARAMETER)$/) && !pathMatches(request.url)) {
			reply('404 Not Found')
			return
		}

		switch (request.method) {
			case 'OPTIONS':
				reply('200 OK', { Public: 'OPTIONS, DESCRIBE, SETUP, PLAY, TEARDOWN, GET_PARAMETER' })
				return
			case 'GET_PARAMETER':
			case 'SET_PARAMETER':
				reply('200 OK', sessionId ? { Session: sessionId } : {})
				return
			case 'DESCRIBE': {
				if (!this.ready) {
					// Asked before the first frame: the picture isn't running yet
					this.emit('keyframe')
					reply('503 Service Unavailable', { 'Retry-After': '1' })
					return
				}
				const base = request.url.replace(/\/$/, '') + '/'
				reply('200 OK', { 'Content-Type': 'application/sdp', 'Content-Base': base }, this.#sdp(socket))
				return
			}
			case 'SETUP': {
				const transport = request.headers['transport'] ?? ''
				const next: Client = client ?? {
					session: randomBytes(8).toString('hex'),
					socket,
					transport: 'tcp',
					channel: 0,
					udpHost: (socket.remoteAddress ?? '').replace(/^::ffff:/, ''),
					udpPort: 0,
					playing: false,
					waitingForKeyframe: true,
					packetizer: new RtpPacketizer(),
					lastSeen: Date.now(),
				}
				let answer: string
				const interleaved = transport.match(/interleaved=(\d+)/)
				const clientPorts = transport.match(/client_port=(\d+)/)
				if (/RTP\/AVP\/TCP/i.test(transport)) {
					next.transport = 'tcp'
					next.channel = interleaved ? Number(interleaved[1]) : 0
					answer = `RTP/AVP/TCP;unicast;interleaved=${next.channel}-${next.channel + 1}`
				} else if (clientPorts && this.#udp) {
					next.transport = 'udp'
					next.udpPort = Number(clientPorts[1])
					const rtcp = next.udpPort + 1
					answer = `RTP/AVP;unicast;client_port=${next.udpPort}-${rtcp};server_port=${this.#udpPort}-${this.#udpPort + 1}`
				} else {
					reply('461 Unsupported Transport')
					return
				}
				this.#clients.set(next.session, next)
				sessions.add(next.session)
				answer += `;ssrc=${next.packetizer.ssrc.toString(16).toUpperCase().padStart(8, '0')}`
				reply('200 OK', { Transport: answer, Session: `${next.session};timeout=${SESSION_TIMEOUT}` })
				return
			}
			case 'PLAY': {
				if (!client) {
					reply('454 Session Not Found')
					return
				}
				client.playing = true
				client.waitingForKeyframe = true
				reply('200 OK', {
					Session: client.session,
					Range: 'npt=0.000-',
					'RTP-Info': `url=${request.url.replace(/\/$/, '')}/trackID=0;seq=${client.packetizer.seq};rtptime=0`,
				})
				this.#setStatus({})
				this.emit('keyframe')
				return
			}
			case 'TEARDOWN':
				if (client) {
					this.#clients.delete(client.session)
					sessions.delete(client.session)
					this.#setStatus({})
				}
				reply('200 OK')
				return
			default:
				reply('501 Not Implemented')
		}
	}

	#sdp(socket: net.Socket): string {
		const address = socket.localAddress?.replace(/^::ffff:/, '') ?? '0.0.0.0'
		const family = address.includes(':') ? 'IP6' : 'IP4'
		return (
			[
				'v=0',
				`o=- ${Date.now()} 1 IN ${family} ${address}`,
				's=Levande PTZ',
				`c=IN ${family} 0.0.0.0`,
				't=0 0',
				'a=control:*',
				'a=range:npt=0-',
				`m=video 0 RTP/AVP 96`,
				'a=rtpmap:96 H264/90000',
				fmtp(this.#sps!, this.#pps!),
				'a=control:trackID=0',
				'a=recvonly',
			].join('\r\n') + '\r\n'
		)
	}
}

function parseRequest(head: string): Request | undefined {
	const [first, ...lines] = head.split('\r\n')
	const match = first.match(/^([A-Z_]+) (\S+) RTSP\/1\.0$/)
	if (!match) return undefined
	const headers: Record<string, string> = {}
	for (const line of lines) {
		const colon = line.indexOf(':')
		if (colon > 0) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim()
	}
	return { method: match[1], url: match[2], headers }
}

/** The stream, or one of its tracks; `*` and the bare server also lead to it */
const START_CODE = Buffer.from([0, 0, 0, 1])

function annexB(nal: Uint8Array): Buffer {
	return Buffer.concat([START_CODE, nal])
}

function pathMatches(url: string): boolean {
	if (url === '*') return true
	let path: string
	try {
		path = new URL(url).pathname
	} catch {
		return false
	}
	const parts = path.split('/').filter(Boolean)
	return parts.length === 0 || parts[0] === STREAM_PATH
}

function bindUdp(): Promise<dgram.Socket> {
	return new Promise((resolve, reject) => {
		const socket = dgram.createSocket('udp4')
		socket.once('error', reject)
		socket.bind(0, () => {
			socket.off('error', reject)
			// A player that went away answers with ICMP errors; nothing to do about those
			socket.on('error', () => undefined)
			resolve(socket)
		})
	})
}
