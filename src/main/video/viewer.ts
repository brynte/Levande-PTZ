/*
 * Levande PTZ
 * The stream in a browser: a page that takes the encoded frames over a WebSocket and decodes
 * them itself (WebCodecs), so no player holds back a buffer. Served on the RTSP port, which
 * hands over every connection that opens with an HTTP request.
 */

import type { ViewerTally } from './label.js'
import { randomUUID } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { readFile } from 'node:fs/promises'
import http from 'node:http'
import type net from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'
import { initSegment, mediaSegment, TIMESCALE } from './fmp4.js'
import { NAL_PPS, NAL_SPS, nalType, splitAnnexB } from './h264.js'

/**
 * "h264": raw frames for WebCodecs; "mp4": fragments for Media Source Extensions; "jpeg": a still
 * image per frame, shown as it arrives, for the least delay where WebCodecs is missing
 */
export type ViewerFormat = 'h264' | 'mp4' | 'jpeg'

/** A JPEG viewer with this much unsent skips frames until it has caught up: about two frames */
const MAX_JPEG_BUFFERED = 256 * 1024

/** A frame's length when the next one's time isn't known yet: 1/30 s */
const DEFAULT_DURATION = TIMESCALE / 30

/** Past this much unsent, a viewer skips to the next key frame rather than fall further behind */
const MAX_BUFFERED = 1024 * 1024

export const VIEWER_SOCKET_PATH = '/ws'

export interface ViewerFiles {
	/** The page */
	html: string
	/** Its script, compiled */
	script: string
}

export interface ViewerEvents {
	/** A viewer is waiting for a key frame: the encoder should send one now */
	keyframe: []
	/** The number of viewers changed */
	viewers: [number]
	/** Whether any viewer wants JPEG frames: the capture makes them only then */
	jpeg: [boolean]
}

interface Viewer {
	socket: WebSocket
	/** Where it watches from, and what its page last said about playback: for /stats */
	address: string
	report: unknown
	waitingForKeyframe: boolean
	format: ViewerFormat
	/** The codec it was last told (with its parameter sets for mp4): a new one goes out before the next key frame */
	codec: string | undefined
	/** mp4: fragment number and the first frame's time */
	sequence: number
	startUs: number
	/**
	 * mp4: the newest frame, sent once the next one gives its exact length. A guessed length leaves
	 * gaps in the browser's buffer, and playback stalls at every one.
	 */
	pending: { time: number; keyframe: boolean; nals: Uint8Array[] } | undefined
}

/** "avc1.42E01F": the codec string WebCodecs wants, from the sequence parameter set */
export function codecString(sps: Uint8Array): string {
	const hex = (b: number) => b.toString(16).toUpperCase().padStart(2, '0')
	return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`
}

/** One frame for the page: a flag byte (1 = key frame), the time in microseconds, then Annex B */
export function frameMessage(keyframe: boolean, timestampUs: number, annexB: Uint8Array): Buffer {
	const head = Buffer.alloc(9)
	head[0] = keyframe ? 1 : 0
	head.writeDoubleBE(timestampUs, 1)
	return Buffer.concat([head, annexB])
}

export class ViewerServer extends EventEmitter<ViewerEvents> {
	readonly #http: http.Server
	readonly #ws = new WebSocketServer({ noServer: true, perMessageDeflate: false })
	readonly #viewers = new Set<Viewer>()
	/** Shown over the picture: the camera the controller holding the screen is pointed at */
	/** New each time the app starts, so open pages notice and load the page again */
	readonly #started = randomUUID()
	#label = ''
	#tally: ViewerTally = ''

	constructor(private readonly files: ViewerFiles | undefined) {
		super()
		this.#http = http.createServer((request, response) => void this.#serve(request, response))
		this.#http.on('upgrade', (request, socket, head) => {
			const url = new URL(request.url ?? '/', 'http://x')
			if (url.pathname !== VIEWER_SOCKET_PATH) {
				socket.destroy()
				return
			}
			const asked = url.searchParams.get('format')
			const format: ViewerFormat = asked === 'mp4' || asked === 'jpeg' ? asked : 'h264'
			this.#ws.handleUpgrade(request, socket, head, (ws) =>
				this.#join(ws, format, (request.socket.remoteAddress ?? '').replace(/^::ffff:/, '')),
			)
		})
	}

	get jpegWanted(): boolean {
		return [...this.#viewers].some((v) => v.format === 'jpeg')
	}

	/** One JPEG for every JPEG viewer that has caught up; the rest skip it */
	pushJpeg(image: Uint8Array): void {
		for (const viewer of this.#viewers) {
			if (viewer.format !== 'jpeg' || viewer.socket.readyState !== viewer.socket.OPEN) continue
			if (viewer.socket.bufferedAmount > MAX_JPEG_BUFFERED) continue
			viewer.socket.send(image)
		}
	}

	/** Tell every page what to show over the picture, and each page that joins later */
	setLabel(label: string, tally: ViewerTally = ''): void {
		if (label === this.#label && tally === this.#tally) return
		this.#label = label
		this.#tally = tally
		const message = JSON.stringify({ label, tally })
		for (const viewer of this.#viewers) viewer.socket.send(message)
	}

	get count(): number {
		return this.#viewers.size
	}

	/** Take over a connection whose first bytes, already read, are put back first */
	accept(socket: net.Socket, first: Buffer): void {
		socket.unshift(first)
		this.#http.emit('connection', socket)
	}

	/** A frame for every viewer; parameter sets go in front of key frames by the caller */
	push(
		frame: Uint8Array,
		keyframe: boolean,
		timestampUs: number,
		sps: Uint8Array | undefined,
		pps: Uint8Array | undefined,
	): void {
		const codec = sps ? codecString(sps) : undefined
		let raw: Buffer | undefined
		let nals: Uint8Array[] | undefined
		for (const viewer of this.#viewers) {
			if (viewer.format === 'jpeg' || viewer.socket.readyState !== viewer.socket.OPEN) continue
			if (viewer.waitingForKeyframe) {
				if (!keyframe || !codec || !pps) continue
				viewer.waitingForKeyframe = false
			}
			if (viewer.socket.bufferedAmount > MAX_BUFFERED) {
				viewer.waitingForKeyframe = true
				// mp4: frames left out would leave a gap; the next key frame starts a fresh stream
				viewer.codec = undefined
				viewer.pending = undefined
				this.emit('keyframe')
				continue
			}
			if (viewer.format === 'h264') {
				if (keyframe && viewer.codec !== codec) {
					viewer.codec = codec
					viewer.socket.send(JSON.stringify({ codec }))
				}
				raw ??= frameMessage(keyframe, timestampUs, frame)
				viewer.socket.send(raw)
				continue
			}

			// mp4: a new stream (or new parameter sets) starts with the codec and an init segment
			const parameters =
				keyframe && sps && pps ? `${Buffer.from(sps).toString('hex')}.${Buffer.from(pps).toString('hex')}` : undefined
			if (parameters && viewer.codec !== parameters) {
				this.#flush(viewer, undefined)
				viewer.codec = parameters
				viewer.sequence = 0
				viewer.startUs = timestampUs
				viewer.socket.send(JSON.stringify({ codec }))
				viewer.socket.send(initSegment(sps!, pps!))
			}
			nals ??= splitAnnexB(frame).filter((n) => nalType(n) !== NAL_SPS && nalType(n) !== NAL_PPS && nalType(n) !== 9)
			const time = ((timestampUs - viewer.startUs) * TIMESCALE) / 1e6
			this.#flush(viewer, time)
			viewer.pending = { time, keyframe, nals }
		}
	}

	/** mp4: send the waiting frame, lasting until `nextTime` (a guess if unknown) */
	#flush(viewer: Viewer, nextTime: number | undefined): void {
		const frame = viewer.pending
		if (!frame) return
		viewer.pending = undefined
		const duration = nextTime !== undefined && nextTime > frame.time ? nextTime - frame.time : DEFAULT_DURATION
		viewer.socket.send(mediaSegment(++viewer.sequence, frame.time, duration, frame.keyframe, frame.nals))
	}

	close(): void {
		for (const viewer of this.#viewers) viewer.socket.terminate()
		this.#viewers.clear()
		this.emit('viewers', 0)
		this.emit('jpeg', false)
	}

	#join(socket: WebSocket, format: ViewerFormat, address: string): void {
		const viewer: Viewer = {
			socket,
			address,
			report: undefined,
			format,
			waitingForKeyframe: true,
			codec: undefined,
			sequence: 0,
			startUs: 0,
			pending: undefined,
		}
		this.#viewers.add(viewer)
		socket.send(JSON.stringify({ label: this.#label, tally: this.#tally, started: this.#started }))
		this.emit('viewers', this.#viewers.size)
		if (format === 'jpeg') this.emit('jpeg', true)
		this.emit('keyframe')
		// The page reports how playback goes, once a second
		socket.on('message', (data, binary) => {
			if (binary) return
			try {
				viewer.report = JSON.parse(data.toString())
			} catch {
				// Not ours
			}
		})
		socket.on('error', () => socket.terminate())
		socket.on('close', () => {
			this.#viewers.delete(viewer)
			this.emit('viewers', this.#viewers.size)
			if (format === 'jpeg') this.emit('jpeg', this.jpegWanted)
		})
	}

	async #serve(request: http.IncomingMessage, response: http.ServerResponse): Promise<void> {
		const path = new URL(request.url ?? '/', 'http://x').pathname
		// How playback goes in each viewer, for finding out why one stutters or lags
		if (path === '/stats' && request.method === 'GET') {
			const viewers = [...this.#viewers].map((v) => ({ address: v.address, format: v.format, ...(v.report as object) }))
			response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
			response.end(JSON.stringify(viewers, null, 1))
			return
		}
		const file = path === '/' ? this.files?.html : path === '/viewer.js' ? this.files?.script : undefined
		if (!file || (request.method !== 'GET' && request.method !== 'HEAD')) {
			response.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Not found')
			return
		}
		try {
			const body = await readFile(file)
			response
				.writeHead(200, {
					'Content-Type': path === '/' ? 'text/html; charset=utf-8' : 'text/javascript; charset=utf-8',
					'Cache-Control': 'no-store',
				})
				.end(request.method === 'HEAD' ? undefined : body)
		} catch {
			response.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' }).end('The viewer is missing')
		}
	}
}
