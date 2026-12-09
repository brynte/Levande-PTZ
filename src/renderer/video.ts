/**
 * The hidden capture window: reads the capture card, encodes H.264 with WebCodecs (hardware where
 * the system has it) and hands each frame to the main process for the RTSP server.
 */
import type { VideoBridge } from '../preload/video-preload.js'
import type { CaptureReport } from '../main/video/service.js'
import type { VideoSettings } from '../main/settings.js'

declare global {
	interface Window {
		video: VideoBridge
	}
	// Chromium has it; the DOM types don't yet
	class MediaStreamTrackProcessor<T> {
		constructor(init: { track: MediaStreamTrack; maxBufferSize?: number })
		readonly readable: ReadableStream<T>
	}
}

const bridge = window.video
const RETRY_DELAY = 2000
/** A key frame at least this often, so a player that joins or loses packets recovers quickly */
const KEYFRAME_SECONDS = 1
/** Frames waiting for the encoder beyond this are dropped: a live picture should never lag */
const MAX_QUEUE = 2
/** JPEG frames for browser viewers: no wider than this, at this quality */
const JPEG_MAX_WIDTH = 960
const JPEG_QUALITY = 0.7

let run = 0
let settings: VideoSettings | undefined
let wantKeyframe = true
let devices: string[] = []
/** Browser viewers want JPEG frames */
let jpegWanted = false

function report(r: CaptureReport): void {
	bridge.report({ ...r, devices })
}

/** H.264 level for the size and rate, written into the codec string */
function codecFor(width: number, height: number, fps: number): string[] {
	const mbps = Math.ceil(width / 16) * Math.ceil(height / 16) * fps
	const level = mbps <= 40500 ? 0x1e : mbps <= 108000 ? 0x1f : mbps <= 216000 ? 0x20 : mbps <= 245760 ? 0x28 : 0x2a
	const hex = level.toString(16).toUpperCase().padStart(2, '0')
	// Constrained Baseline first: no B-frames, so the least delay, and every player decodes it
	return [`avc1.42E0${hex}`, `avc1.4D00${hex}`, `avc1.6400${hex}`]
}

async function listDevices(): Promise<MediaDeviceInfo[]> {
	const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput')
	devices = all.map((d) => d.label).filter(Boolean)
	return all
}

function pickDevice(all: MediaDeviceInfo[], wanted: string): MediaDeviceInfo | undefined {
	const name = wanted.trim().toLowerCase()
	if (name)
		return all.find((d) => d.label.toLowerCase() === name) ?? all.find((d) => d.label.toLowerCase().includes(name))
	// Nothing chosen: a capture card before the built-in camera or a virtual one
	const builtIn = /facetime|built-in|virtual|obs|iphone|continuity|desk view/i
	return all.find((d) => !builtIn.test(d.label)) ?? all[0]
}

async function start(config: VideoSettings): Promise<void> {
	const myRun = ++run
	const stale = () => myRun !== run
	report({ state: 'starting' })

	let stream: MediaStream | undefined
	let encoder: VideoEncoder | undefined
	try {
		// Labels only show once the page may use the camera, so open the default first if needed
		let all = await listDevices()
		if (all.length && all.every((d) => !d.label)) {
			const probe = await navigator.mediaDevices.getUserMedia({ video: true })
			probe.getTracks().forEach((t) => t.stop())
			all = await listDevices()
		}
		const device = pickDevice(all, config.device)
		if (!device)
			throw new Error(config.device ? `No capture device called "${config.device}"` : 'No capture device found')

		stream = await navigator.mediaDevices.getUserMedia({
			video: {
				deviceId: { exact: device.deviceId },
				width: { ideal: config.width },
				height: { ideal: config.height },
				frameRate: { ideal: config.fps },
			},
		})
		if (stale()) return
		const track = stream.getVideoTracks()[0]

		const { width, height, fps } = config
		const base = {
			width,
			height,
			bitrate: Math.round(config.bitrate * 1_000_000),
			framerate: fps,
			latencyMode: 'realtime' as const,
			hardwareAcceleration: 'prefer-hardware' as const,
			avc: { format: 'annexb' as const },
		}
		let chosen: VideoEncoderConfig | undefined
		for (const codec of codecFor(width, height, fps)) {
			const { supported } = await VideoEncoder.isConfigSupported({ ...base, codec })
			if (supported) {
				chosen = { ...base, codec }
				break
			}
		}
		if (!chosen) throw new Error(`This computer can't encode H.264 at ${width}×${height}`)

		let encoded = 0
		let since = performance.now()
		/** JPEG: time from the frame's arrival to its bytes going out, summed over the last second */
		let jpegMs = 0
		let jpegs = 0
		encoder = new VideoEncoder({
			output: (chunk) => {
				const data = new Uint8Array(chunk.byteLength)
				chunk.copyTo(data)
				bridge.frame(data, chunk.timestamp)
				encoded++
				const now = performance.now()
				if (now - since >= 1000) {
					report({
						state: 'running',
						device: device.label,
						width,
						height,
						fps: Math.round((encoded * 1000) / (now - since)),
						jpegMs: jpegs ? Math.round(jpegMs / jpegs) : undefined,
					})
					jpegMs = jpegs = 0
					encoded = 0
					since = now
				}
			},
			error: (e) => fail(e),
		})
		encoder.configure(chosen)
		report({ state: 'running', device: device.label, width, height, fps: 0 })

		// A scaling step for when the card won't give the size asked for
		let canvas: OffscreenCanvas | undefined
		let context: OffscreenCanvasRenderingContext2D | null = null
		let lastKey = -Infinity
		// JPEG for browser viewers: one at a time, a frame that comes while one is made is skipped
		const jpegWidth = Math.min(width, JPEG_MAX_WIDTH)
		const jpegHeight = Math.round((height * jpegWidth) / width / 2) * 2
		const jpegCanvas = new OffscreenCanvas(jpegWidth, jpegHeight)
		const jpegContext = jpegCanvas.getContext('2d')!
		let jpegBusy = false
		const makeJpeg = (frame: VideoFrame) => {
			if (!jpegWanted || jpegBusy) return
			jpegBusy = true
			const began = performance.now()
			jpegContext.drawImage(frame, 0, 0, jpegWidth, jpegHeight)
			void jpegCanvas
				.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY })
				.then((blob) => blob.arrayBuffer())
				.then((data) => {
					if (stale()) return
					bridge.jpeg(new Uint8Array(data))
					jpegMs += performance.now() - began
					jpegs++
				})
				.catch(() => undefined)
				.finally(() => (jpegBusy = false))
		}

		const reader = new MediaStreamTrackProcessor<VideoFrame>({ track, maxBufferSize: 1 }).readable.getReader()
		track.addEventListener('ended', () => fail(new Error(`${device.label} was disconnected`)))

		for (;;) {
			const { value: frame, done } = await reader.read()
			if (done || stale()) {
				frame?.close()
				break
			}
			makeJpeg(frame)
			if (encoder.state !== 'configured' || encoder.encodeQueueSize > MAX_QUEUE) {
				frame.close()
				continue
			}
			let input = frame
			if (frame.displayWidth !== width || frame.displayHeight !== height) {
				canvas ??= new OffscreenCanvas(width, height)
				context ??= canvas.getContext('2d')
				context!.drawImage(frame, 0, 0, width, height)
				input = new VideoFrame(canvas, { timestamp: frame.timestamp })
				frame.close()
			}
			const keyFrame = wantKeyframe || input.timestamp - lastKey >= KEYFRAME_SECONDS * 1_000_000
			if (keyFrame) {
				wantKeyframe = false
				lastKey = input.timestamp
			}
			encoder.encode(input, { keyFrame })
			input.close()
		}
	} catch (e) {
		fail(e)
	} finally {
		if (encoder && encoder.state !== 'closed') encoder.close()
		stream?.getTracks().forEach((t) => t.stop())
	}

	function fail(e: unknown): void {
		if (stale()) return
		run++
		const message = e instanceof Error ? e.message : String(e)
		report({ state: 'error', error: message })
		setTimeout(() => {
			if (settings && run === myRun + 1) void start(settings)
		}, RETRY_DELAY)
	}
}

bridge.onKeyframe(() => (wantKeyframe = true))
bridge.onJpeg((wanted) => (jpegWanted = wanted))
void bridge.jpegWanted().then((wanted) => (jpegWanted = wanted))
bridge.onConfig((config) => {
	settings = config as VideoSettings
	void start(settings)
})
navigator.mediaDevices.addEventListener('devicechange', () => void listDevices().then(() => undefined))

void (async () => {
	settings = (await bridge.config()) as VideoSettings | undefined
	if (settings) void start(settings)
})()
