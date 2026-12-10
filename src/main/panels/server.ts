/**
 * Lets hardware camera controllers drive Levande PTZ's cameras: each camera can have a "panel
 * address", one of this computer's IP addresses, and a controller set up with that address as one
 * of its cameras then drives the real camera through Levande PTZ, whatever make it is, with the
 * movement merged with Levande PTZ's other controllers.
 *
 * - Panasonic AW-RP60 and the like: HTTP on port 80 (aw.ts)
 * - Canon RC-IP100: HTTP on port 80 too, under /-wvhttp-01-/ (xc.ts)
 * - Sony RM-IP500 and the like: VISCA over IP, UDP 52381 (visca.ts)
 *
 * macOS lets an ordinary app open port 80 on every address at once, but not on one, so one HTTP
 * server takes all the addresses and tells the cameras apart by the address a request came in on.
 * UDP 52381 is opened on each panel address.
 */
import dgram from 'node:dgram'
import { EventEmitter } from 'node:events'
import http from 'node:http'
import net from 'node:net'
import { networkInterfaces } from 'node:os'
import type { CameraCommand, Motion } from '../visca/camera.js'
import { answerAw, awCamData, awNotification, newAwState, type AwState, type PanelAnswer } from './aw.js'
import { answerXc, newXcState, type XcState } from './xc.js'
import {
	answerVisca,
	COMPLETION,
	ACK,
	NOT_EXECUTABLE,
	parseViscaIp,
	standInInquiry,
	SYNTAX_ERROR,
	TYPE_COMMAND,
	TYPE_CONTROL,
	TYPE_CONTROL_REPLY,
	TYPE_INQUIRY,
	TYPE_REPLY,
	VISCA_IP_PORT,
	viscaIpPacket,
} from './visca.js'

export const PANEL_HTTP_PORT = 80
const LOG_LINES = 200
/** How long a notification connection to a controller may take */
const NOTIFY_TIMEOUT = 2000
/**
 * A camera a controller set moving is stopped when nothing at all has come from any controller for
 * it this long: an unplugged panel can't send its stop. Panels poll their cameras all the time, so
 * a working one is never this quiet.
 */
export const PANEL_SILENCE = 10_000

/** What the server needs from the rest of the app */
export interface PanelHost {
	setExternalMotion(key: string, cameraId: string, fraction: Partial<Motion>): void
	clearExternalMotion(prefix: string): void
	cameraAction(action: CameraCommand, cameraId: string): void
	inquire(cameraId: string, bytes: number[]): Promise<number[]>
	isVisca(cameraId: string): boolean
}

/** A hardware controller seen, and the camera it last drove: most likely the one picked on it */
export interface PanelPick {
	/** The controller's own IP address */
	address: string
	protocol: 'aw' | 'xc' | 'visca'
	cameraId: string
	/** When it last moved or commanded that camera, ms since 1970 */
	at: number
}

export interface PanelStatus {
	http: { listening: boolean; error: string | undefined }
	/** Every controller seen, by its address, with the camera it last drove */
	picks: PanelPick[]
	/** By camera id: the address, and a problem with it if there is one */
	cameras: Record<string, { address: string; error: string | undefined; controllers: string[] }>
	/** The latest requests from controllers, newest last */
	log: string[]
}

interface PanelEvents {
	status: [PanelStatus]
	/** A controller drove another camera than before: it has probably been switched to it */
	picked: [PanelPick]
}

interface CameraPanel {
	address: string
	udp: dgram.Socket | undefined
	error: string | undefined
	aw: AwState
	xc: XcState
	/** Controllers that asked for Panasonic update notifications, as host:port */
	subscribers: Set<string>
	/** Controllers seen lately, by address */
	controllers: Set<string>
	/** When anything last came for this camera */
	heardAt: number
}

/** This computer's IPv4 addresses, for choosing a panel address */
export function localAddresses(): { address: string; name: string }[] {
	return Object.entries(networkInterfaces()).flatMap(([name, list]) =>
		(list ?? []).filter((i) => i.family === 'IPv4' && !i.internal).map((i) => ({ address: i.address, name })),
	)
}

const plain = (address: string | undefined) => (address ?? '').replace(/^::ffff:/, '')
const hex = (bytes: Iterable<number>) => [...bytes].map((b) => b.toString(16).padStart(2, '0').toUpperCase()).join(' ')

export class PanelServer extends EventEmitter<PanelEvents> {
	#http: http.Server | undefined
	#httpError: string | undefined
	readonly #cameras = new Map<string, CameraPanel>()
	readonly #log: string[] = []
	readonly #picks = new Map<string, PanelPick>()
	#emitTimer: ReturnType<typeof setTimeout> | undefined
	/** Cameras a controller has moving, by camera id */
	readonly #moving = new Set<string>()
	#watchdog: ReturnType<typeof setInterval> | undefined

	constructor(
		private readonly host: PanelHost,
		private readonly ports = { http: PANEL_HTTP_PORT, visca: VISCA_IP_PORT },
	) {
		super()
	}

	get status(): PanelStatus {
		const cameras: PanelStatus['cameras'] = {}
		for (const [id, c] of this.#cameras)
			cameras[id] = { address: c.address, error: c.error, controllers: [...c.controllers] }
		return {
			http: { listening: !!this.#http?.listening, error: this.#httpError },
			picks: [...this.#picks.values()].sort((a, b) => a.address.localeCompare(b.address, undefined, { numeric: true })),
			cameras,
			log: [...this.#log],
		}
	}

	/** Take these panel addresses, by camera id; '' or missing for none */
	apply(addresses: Record<string, string>): void {
		const wanted = new Map(Object.entries(addresses).filter(([, a]) => a.trim()))
		for (const [id, camera] of [...this.#cameras]) {
			if (wanted.get(id) === camera.address) continue
			this.#drop(id, camera)
		}
		for (const [id, address] of wanted) if (!this.#cameras.has(id)) this.#add(id, address.trim())
		if (this.#cameras.size && !this.#http) this.#startHttp()
		if (!this.#cameras.size && this.#http) this.#stopHttp()
		this.#changed()
	}

	async stop(): Promise<void> {
		for (const [id, camera] of [...this.#cameras]) this.#drop(id, camera)
		this.#stopHttp()
		clearTimeout(this.#emitTimer)
		clearInterval(this.#watchdog)
	}

	#add(cameraId: string, address: string): void {
		const camera: CameraPanel = {
			address,
			udp: undefined,
			error: undefined,
			aw: newAwState(),
			xc: newXcState(),
			subscribers: new Set(),
			controllers: new Set(),
			heardAt: Date.now(),
		}
		this.#cameras.set(cameraId, camera)
		if (!localAddresses().some((a) => a.address === address) && address !== '127.0.0.1')
			camera.error = 'Not an address of this computer: add it in the network settings'
		// Beside the Sony cameras' own socket on 52381 on every address: with both reusable, a
		// datagram to the panel address comes here and the cameras' replies go there
		const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true })
		camera.udp = udp
		udp.on('error', (e: NodeJS.ErrnoException) => {
			camera.error =
				e.code === 'EADDRNOTAVAIL'
					? 'Not an address of this computer: add it in the network settings'
					: e.code === 'EADDRINUSE'
						? `UDP ${this.ports.visca} on this address is taken by another program`
						: e.message
			this.#changed()
		})
		udp.on('listening', () => {
			if (camera.error?.startsWith('UDP') || camera.error?.startsWith('Not an')) camera.error = undefined
			this.#changed()
		})
		udp.on('message', (message, from) => this.#onVisca(cameraId, camera, udp, message, from))
		udp.bind(this.ports.visca, address)
	}

	#drop(cameraId: string, camera: CameraPanel): void {
		this.#cameras.delete(cameraId)
		try {
			camera.udp?.close()
		} catch {
			// Never bound
		}
		this.host.clearExternalMotion(`panel:${cameraId}:`)
	}

	#startHttp(): void {
		const server = http.createServer((request, response) => this.#onHttp(request, response))
		this.#http = server
		this.#httpError = undefined
		server.on('error', (e: NodeJS.ErrnoException) => {
			this.#httpError =
				e.code === 'EADDRINUSE'
					? `Port ${this.ports.http} is taken by another program, so Panasonic and Canon controllers can't connect`
					: e.code === 'EACCES'
						? `Not allowed to open port ${this.ports.http}`
						: e.message
			this.#changed()
		})
		server.on('listening', () => this.#changed())
		server.listen(this.ports.http, '0.0.0.0')
	}

	#stopHttp(): void {
		this.#http?.close()
		this.#http = undefined
		this.#httpError = undefined
	}

	#cameraAt(address: string): [string, CameraPanel] | undefined {
		for (const entry of this.#cameras) if (entry[1].address === address) return entry
		return undefined
	}

	#record(camera: CameraPanel, from: string, line: string): void {
		camera.controllers.add(from)
		camera.heardAt = Date.now()
		const time = new Date().toTimeString().slice(0, 8)
		this.#log.push(`${time} ${from} → ${camera.address}: ${line}`)
		if (this.#log.length > LOG_LINES) this.#log.splice(0, this.#log.length - LOG_LINES)
		this.#changed()
	}

	/** Status changes come in bursts with a panel's requests: tell at most every 200 ms */
	#changed(): void {
		if (this.#emitTimer) return
		this.#emitTimer = setTimeout(() => {
			this.#emitTimer = undefined
			this.emit('status', this.status)
		}, 200)
	}

	#act(
		cameraId: string,
		from: string,
		protocol: PanelPick['protocol'],
		answer: Pick<PanelAnswer, 'motion' | 'command'>,
	): void {
		if (answer.motion) this.host.setExternalMotion(`panel:${cameraId}:${protocol}`, cameraId, answer.motion)
		if (answer.command) this.host.cameraAction(answer.command, cameraId)
		// A move (not a stop) or a command means the controller is working this camera
		const moving = answer.motion && Object.values(answer.motion).some((v) => v !== 0)
		if (moving) {
			this.#moving.add(cameraId)
			this.#watchdog ??= setInterval(() => this.checkSilence(), 1000)
			this.#watchdog.unref?.()
		} else if (answer.motion) this.#moving.delete(cameraId)
		if (moving || answer.command) this.#pick(from, protocol, cameraId)
	}

	/** Stop cameras whose controllers have gone quiet mid-move; public for tests */
	checkSilence(now = Date.now()): void {
		for (const cameraId of [...this.#moving]) {
			const camera = this.#cameras.get(cameraId)
			if (camera && now - camera.heardAt < PANEL_SILENCE) continue
			this.#moving.delete(cameraId)
			this.host.clearExternalMotion(`panel:${cameraId}:`)
			if (camera) {
				const time = new Date(now).toTimeString().slice(0, 8)
				this.#log.push(`${time} no word from the controller for ${PANEL_SILENCE / 1000} s: camera stopped`)
				this.#changed()
			}
		}
		if (this.#moving.size === 0) {
			clearInterval(this.#watchdog)
			this.#watchdog = undefined
		}
	}

	/** Remember the camera a controller drove; tell when it is another than before */
	#pick(from: string, protocol: PanelPick['protocol'], cameraId: string): void {
		const before = this.#picks.get(from)
		const pick = { address: from, protocol, cameraId, at: Date.now() }
		this.#picks.set(from, pick)
		if (before?.cameraId !== cameraId) this.emit('picked', pick)
		this.#changed()
	}

	/** The camera each controller last drove, by the controller's address */
	get picked(): Record<string, string> {
		return Object.fromEntries([...this.#picks].map(([address, p]) => [address, p.cameraId]))
	}

	// --- HTTP: Panasonic and Canon --------------------------------------------------

	#onHttp(request: http.IncomingMessage, response: http.ServerResponse): void {
		const send = (status: number, body: string) => {
			response.writeHead(status, { 'Content-Type': 'text/plain', Connection: 'close' }).end(body)
		}
		const local = plain(request.socket.localAddress)
		const from = plain(request.socket.remoteAddress)
		const found = this.#cameraAt(local)
		if (!found) return send(404, 'No camera at this address')
		const [cameraId, camera] = found
		const url = new URL(request.url ?? '/', 'http://camera')
		const path = url.pathname

		let answer: PanelAnswer
		if (path === '/cgi-bin/aw_ptz' || path === '/cgi-bin/aw_cam') {
			const cmd = url.searchParams.get('cmd') ?? ''
			answer = answerAw(path === '/cgi-bin/aw_ptz' ? 'aw_ptz' : 'aw_cam', cmd, camera.aw)
			this.#record(camera, from, `${cmd} → ${answer.reply}`)
			this.#act(cameraId, from, 'aw', answer)
			for (const text of answer.notify ?? []) this.#notify(camera, text)
		} else if (path === '/cgi-bin/event') {
			const port = Number(url.searchParams.get('my_port'))
			const connect = url.searchParams.get('connect') === 'start'
			if (Number.isInteger(port) && port > 0 && port < 65536) {
				if (connect) camera.subscribers.add(`${from}:${port}`)
				else camera.subscribers.delete(`${from}:${port}`)
			}
			this.#record(camera, from, `event ${connect ? 'start' : 'stop'} ${port}`)
			answer = { reply: '', status: 204 }
		} else if (path === '/cgi-bin/man_session') {
			answer = { reply: `Event session:${camera.subscribers.size}` }
			this.#record(camera, from, 'man_session')
		} else if (path === '/live/camdata.html') {
			answer = { reply: awCamData(camera.aw) }
			this.#record(camera, from, 'camdata.html')
		} else if (path.startsWith('/-wvhttp-01-/')) {
			answer = answerXc(path.slice('/-wvhttp-01-/'.length), url.searchParams, camera.xc)
			this.#record(camera, from, `${path.slice(13)}${url.search} → ${answer.status ?? 200} ${answer.reply.trim()}`)
			this.#act(cameraId, from, 'xc', answer)
		} else {
			this.#record(camera, from, `${request.url} → 404`)
			answer = { reply: 'Not found', status: 404 }
		}
		send(answer.status ?? 200, answer.reply)
	}

	/** Post a Panasonic update notification to each controller that asked for them */
	#notify(camera: CameraPanel, text: string): void {
		const packet = awNotification(text)
		for (const subscriber of camera.subscribers) {
			const i = subscriber.lastIndexOf(':')
			const socket = net.connect({ host: subscriber.slice(0, i), port: Number(subscriber.slice(i + 1)) })
			socket.setTimeout(NOTIFY_TIMEOUT, () => socket.destroy())
			socket.on('error', () => socket.destroy())
			socket.on('connect', () => socket.end(packet))
		}
	}

	// --- VISCA over IP: Sony ----------------------------------------------------------

	#onVisca(cameraId: string, camera: CameraPanel, udp: dgram.Socket, message: Buffer, from: dgram.RemoteInfo): void {
		const parsed = parseViscaIp(message)
		if (!parsed) return
		const reply = (type: number, payload: number[]) =>
			udp.send(viscaIpPacket(type, parsed.sequence, payload), from.port, from.address)

		if (parsed.type === TYPE_CONTROL) {
			// Reset the sequence number (01), or an error report: acknowledged either way
			this.#record(camera, from.address, `control ${hex(parsed.payload)}`)
			return reply(TYPE_CONTROL_REPLY, [0x01])
		}
		if (parsed.type !== TYPE_COMMAND && parsed.type !== TYPE_INQUIRY) {
			this.#record(camera, from.address, `type ${parsed.type.toString(16)} ${hex(parsed.payload)} ignored`)
			return
		}

		const inquiry = parsed.type === TYPE_INQUIRY
		const ask = answerVisca(parsed.payload, inquiry)
		const log = (answer: number[][]) =>
			this.#record(camera, from.address, `${hex(parsed.payload)} → ${answer.map(hex).join(', ')}`)

		if ('replies' in ask) {
			this.#act(cameraId, from.address, 'visca', ask)
			log(ask.replies)
			for (const r of ask.replies) reply(TYPE_REPLY, r)
			return
		}
		if (!this.host.isVisca(cameraId)) {
			const stand = inquiry ? standInInquiry(ask.forward) : undefined
			const answer = stand ?? (inquiry ? SYNTAX_ERROR : NOT_EXECUTABLE)
			log([answer])
			return reply(TYPE_REPLY, answer)
		}
		if (!inquiry) {
			// Straight on to the VISCA camera; its own acknowledgement isn't waited for
			this.host.cameraAction({ type: 'visca', bytes: ask.forward }, cameraId)
			this.#pick(from.address, 'visca', cameraId)
			log([ACK, COMPLETION])
			reply(TYPE_REPLY, ACK)
			reply(TYPE_REPLY, COMPLETION)
			return
		}
		this.host.inquire(cameraId, ask.forward).then(
			(data) => {
				const answer = [0x90, 0x50, ...data, 0xff]
				log([answer])
				reply(TYPE_REPLY, answer)
			},
			() => {
				log([SYNTAX_ERROR])
				reply(TYPE_REPLY, SYNTAX_ERROR)
			},
		)
	}
}
