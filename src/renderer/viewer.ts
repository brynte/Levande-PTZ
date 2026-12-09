/*
 * PTZ Pilot
 * The browser viewer. Where the browser offers WebCodecs (HTTPS, localhost) it decodes the H.264
 * frames itself and draws each one as it comes out; elsewhere (plain http to an address on the
 * network) it plays fragmented MP4 through Media Source Extensions and keeps to the live edge.
 */

export {}

const canvas = document.querySelector<HTMLCanvasElement>('#picture')!
const video = document.querySelector<HTMLVideoElement>('#video')!
const message = document.querySelector<HTMLElement>('#message')!
const info = document.querySelector<HTMLElement>('#info')!

/** Frames queued in the decoder past which a late one is dropped, to stay live */
const MAX_QUEUE = 2
/** Media Source: behind the newest frame by more than this, catch up a little faster… */
const LAG_SPEED_UP = 0.08
/** …and by more than this, jump */
const LAG_JUMP = 0.5

interface Player {
	codec(codec: string): void
	data(data: ArrayBuffer): void
	stop(): void
	/** Picture size, and frames shown since last asked */
	stats(): { width: number; height: number; frames: number }
}

let lastFrameAt = 0

function show(text: string | undefined): void {
	message.textContent = text ?? ''
	message.hidden = !text
}

function shown(): void {
	lastFrameAt = performance.now()
	show(undefined)
}

/** WebCodecs: decode and draw every frame at once */
function decoderPlayer(): Player {
	const context = canvas.getContext('2d', { alpha: false })!
	let decoder: VideoDecoder | undefined
	let codec: string | undefined
	let waitingForKeyframe = true
	let frames = 0
	canvas.hidden = false

	const newDecoder = () => {
		const d = new VideoDecoder({
			output: (frame) => {
				if (canvas.width !== frame.displayWidth || canvas.height !== frame.displayHeight) {
					canvas.width = frame.displayWidth
					canvas.height = frame.displayHeight
				}
				context.drawImage(frame, 0, 0)
				frame.close()
				frames++
				shown()
			},
			error: (e) => {
				console.warn('Decoder error', e)
				// Start over from the next key frame
				decoder = undefined
				waitingForKeyframe = true
			},
		})
		if (codec) d.configure({ codec, optimizeForLatency: true })
		return d
	}

	return {
		codec(next) {
			if (next === codec) return
			codec = next
			decoder?.close()
			decoder = undefined
			waitingForKeyframe = true
		},
		data(data) {
			if (!codec) return
			const bytes = new Uint8Array(data)
			const keyframe = bytes[0] === 1
			const timestamp = new DataView(data).getFloat64(1)
			if (waitingForKeyframe && !keyframe) return
			if (!decoder || decoder.state === 'closed') decoder = newDecoder()
			// Fallen behind: let the queue drain and pick up at the next key frame
			if (!keyframe && decoder.decodeQueueSize > MAX_QUEUE) {
				waitingForKeyframe = true
				return
			}
			waitingForKeyframe = false
			decoder.decode(new EncodedVideoChunk({ type: keyframe ? 'key' : 'delta', timestamp, data: bytes.subarray(9) }))
		},
		stop() {
			if (decoder?.state !== 'closed') decoder?.close()
			decoder = undefined
			codec = undefined
			waitingForKeyframe = true
		},
		stats() {
			const out = { width: canvas.width, height: canvas.height, frames }
			frames = 0
			return out
		},
	}
}

/** Media Source Extensions: append each fragment, play at the newest frame */
function mediaSourcePlayer(): Player {
	let source: MediaSource | undefined
	let buffer: SourceBuffer | undefined
	let queue: ArrayBuffer[] = []
	let frames = 0
	video.hidden = false

	const countFrames = () => {
		frames++
		shown()
		video.requestVideoFrameCallback(countFrames)
	}
	// Older browsers lack the per-frame callback: playing time moving on is the next best sign
	if (typeof video.requestVideoFrameCallback === 'function') video.requestVideoFrameCallback(countFrames)
	else (video as HTMLVideoElement).addEventListener('timeupdate', shown)

	const keepLive = () => {
		if (!buffer || buffer.updating || !video.buffered.length) return
		const end = video.buffered.end(video.buffered.length - 1)
		const lag = end - video.currentTime
		if (lag > LAG_JUMP) video.currentTime = end - 0.02
		video.playbackRate = lag > LAG_SPEED_UP ? 1.1 : 1
		// Keep a few seconds behind, no more
		const start = video.buffered.start(0)
		if (video.currentTime - start > 10) buffer.remove(start, video.currentTime - 5)
		if (video.paused) void video.play().catch(() => undefined)
	}

	const next = () => {
		if (!buffer || buffer.updating || !queue.length) return
		try {
			buffer.appendBuffer(queue.shift()!)
		} catch (e) {
			// Full or broken: start over at the next init segment
			console.warn('Append failed', e)
			queue = []
		}
	}

	return {
		codec(codec) {
			const type = `video/mp4; codecs="${codec}"`
			if (!MediaSource.isTypeSupported(type)) {
				show(`This browser cannot play ${codec}`)
				return
			}
			queue = []
			buffer = undefined
			source = new MediaSource()
			const opening = source
			video.src = URL.createObjectURL(opening)
			opening.addEventListener('sourceopen', () => {
				if (opening !== source) return
				URL.revokeObjectURL(video.src)
				buffer = opening.addSourceBuffer(type)
				buffer.mode = 'segments'
				buffer.addEventListener('updateend', () => {
					keepLive()
					next()
				})
				next()
			})
		},
		data(data) {
			if (!source) return
			queue.push(data)
			// Way behind (a slow network): drop what waits, the next key frame's fragment starts clean
			if (queue.length > 60) queue = queue.slice(-1)
			next()
		},
		stop() {
			source = undefined
			buffer = undefined
			queue = []
			video.removeAttribute('src')
			video.load()
		},
		stats() {
			const out = { width: video.videoWidth, height: video.videoHeight, frames }
			frames = 0
			return out
		},
	}
}

function connect(player: Player, format: 'h264' | 'mp4'): void {
	const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
	const socket = new WebSocket(`${protocol}//${location.host}/ws?format=${format}`)
	socket.binaryType = 'arraybuffer'
	socket.onopen = () => show('Waiting for the picture…')
	socket.onmessage = (event) => {
		if (typeof event.data === 'string') {
			const config = JSON.parse(event.data) as { codec?: string }
			if (config.codec) player.codec(config.codec)
		} else player.data(event.data as ArrayBuffer)
	}
	socket.onclose = () => {
		player.stop()
		show('Lost the connection to PTZ Pilot. Trying again…')
		setTimeout(() => connect(player, format), 1000)
	}
}

function start(): void {
	let player: Player
	if (typeof VideoDecoder !== 'undefined') {
		player = decoderPlayer()
		connect(player, 'h264')
	} else if (typeof MediaSource !== 'undefined') {
		player = mediaSourcePlayer()
		connect(player, 'mp4')
	} else {
		show(
			'This browser cannot play the stream. Use a recent Chrome, Edge or Safari, ' +
				`or open rtsp://${location.hostname}:${location.port}/live in an RTSP player.`,
		)
		return
	}

	// Frame rate and size in a corner, and a note when the picture stops
	setInterval(() => {
		const { width, height, frames } = player.stats()
		const stale = !lastFrameAt || performance.now() - lastFrameAt > 2000
		if (lastFrameAt && stale && message.hidden) show('No picture: is the capture card connected?')
		info.hidden = stale || !width
		info.textContent = `${width} × ${height} · ${frames} fps`
	}, 1000)
}

// A tap fills the screen (and leaves it again)
document.addEventListener('click', () => {
	if (document.fullscreenElement) void document.exitFullscreen()
	else void document.documentElement.requestFullscreen?.().catch(() => undefined)
})

start()
