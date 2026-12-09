/*
 * Levande PTZ
 * The browser viewer. Where the browser offers WebCodecs (HTTPS, localhost) it decodes the H.264
 * frames itself and draws each one as it comes out; elsewhere (plain http to an address on the
 * network) it plays fragmented MP4 through Media Source Extensions and keeps to the live edge.
 */

export {}

const canvas = document.querySelector<HTMLCanvasElement>('#picture')!
const video = document.querySelector<HTMLVideoElement>('#video')!
const message = document.querySelector<HTMLElement>('#message')!
const info = document.querySelector<HTMLElement>('#info')!
const peakButton = document.querySelector<HTMLButtonElement>('#peaking')!

/** Frames queued in the decoder past which a late one is dropped, to stay live */
const MAX_QUEUE = 2
/**
 * Media Source: how far behind the newest frame to play, in seconds. Too close and every hiccup on
 * the network stalls the picture (and a browser takes its time to start again); so it starts here,
 * grows with each stall and shrinks again while playback runs clean.
 */
const TARGET_START = 0.1
const TARGET_MIN = 0.06
const TARGET_MAX = 0.6
/** Each stall adds this much… */
const TARGET_STEP = 0.04
/** …and every this many seconds without one takes it off again */
const TARGET_CALM = 8
/** Further behind than target + this: jump rather than catch up */
const JUMP_MARGIN = 0.5

interface Player {
	codec(codec: string): void
	data(data: ArrayBuffer): void
	stop(): void
	/** Picture size, and frames shown since last asked */
	stats(): { width: number; height: number; frames: number }
	/** How playback goes, sent back to Levande PTZ (its /stats page) */
	report(): Record<string, unknown>
}

let lastFrameAt = 0

function show(text: string | undefined): void {
	message.textContent = text ?? ''
	message.hidden = !text
}

const cameraLabel = document.getElementById('camera') as HTMLDivElement

const tallyFrame = document.getElementById('tally-frame') as HTMLDivElement

/** The camera the controller is on, over the picture, coloured and framed by its tally */
function showLabel(text: string, tally = ''): void {
	cameraLabel.textContent = text
	cameraLabel.hidden = !text
	cameraLabel.className = tally
	tallyFrame.className = tally
}

function shown(): void {
	lastFrameAt = performance.now()
	show(undefined)
}

// --- Drawing, with focus peaking ------------------------------------------------

/**
 * Focus peaking: edges whose contrast passes the threshold are painted red. Sobel gradient of the
 * brightness, so only the sharpest detail lights up, which is the part in focus. Lower thresholds
 * mark more; the levels step through off, normal and strong.
 */
const PEAK_LEVELS = [
	{ label: 'Peaking off', threshold: 0 },
	{ label: 'Peaking', threshold: 0.8 },
	{ label: 'Peaking strong', threshold: 0.45 },
]
const PEAK_KEY = 'ptz-pilot-viewer-peaking'
let peakLevel = Math.min(PEAK_LEVELS.length - 1, Math.max(0, Number(localStorage.getItem(PEAK_KEY)) || 0))

const VERTEX = `
attribute vec2 a_position;
varying vec2 v_uv;
void main() {
	v_uv = vec2((a_position.x + 1.0) / 2.0, (1.0 - a_position.y) / 2.0);
	gl_Position = vec4(a_position, 0.0, 1.0);
}`

const FRAGMENT = `
precision highp float;
uniform sampler2D u_image;
uniform vec2 u_texel;
uniform float u_threshold;
varying vec2 v_uv;
float luma(float x, float y) {
	return dot(texture2D(u_image, v_uv + vec2(x, y) * u_texel).rgb, vec3(0.299, 0.587, 0.114));
}
void main() {
	vec4 colour = texture2D(u_image, v_uv);
	if (u_threshold > 0.0) {
		float tl = luma(-1.0, -1.0), t = luma(0.0, -1.0), tr = luma(1.0, -1.0);
		float l = luma(-1.0, 0.0), r = luma(1.0, 0.0);
		float bl = luma(-1.0, 1.0), b = luma(0.0, 1.0), br = luma(1.0, 1.0);
		float gx = tr + 2.0 * r + br - tl - 2.0 * l - bl;
		float gy = bl + 2.0 * b + br - tl - 2.0 * t - tr;
		float edge = smoothstep(u_threshold, u_threshold * 1.3, length(vec2(gx, gy)));
		colour.rgb = mix(colour.rgb, vec3(1.0, 0.12, 0.12), edge);
	}
	gl_FragColor = colour;
}`

interface Painter {
	/** Draw one frame, sized `width` × `height`, peaking as set now */
	draw(source: TexImageSource, width: number, height: number): void
	/** Whether this painter can show peaking at all */
	readonly peaks: boolean
}

function sizeCanvas(width: number, height: number): void {
	if (canvas.width !== width || canvas.height !== height) {
		canvas.width = width
		canvas.height = height
	}
}

/** WebGL: the frame goes up as a texture and the shader adds peaking on the way out */
function glPainter(): Painter | undefined {
	const gl = canvas.getContext('webgl', { alpha: false, antialias: false, depth: false, desynchronized: true })
	if (!gl) return undefined
	const shader = (type: number, source: string) => {
		const s = gl.createShader(type)!
		gl.shaderSource(s, source)
		gl.compileShader(s)
		return s
	}
	const program = gl.createProgram()!
	gl.attachShader(program, shader(gl.VERTEX_SHADER, VERTEX))
	gl.attachShader(program, shader(gl.FRAGMENT_SHADER, FRAGMENT))
	gl.linkProgram(program)
	if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined
	gl.useProgram(program)

	gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW)
	const position = gl.getAttribLocation(program, 'a_position')
	gl.enableVertexAttribArray(position)
	gl.vertexAttribPointer(position, 2, gl.FLOAT, false, 0, 0)

	gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
	gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
	const texel = gl.getUniformLocation(program, 'u_texel')
	const threshold = gl.getUniformLocation(program, 'u_threshold')

	return {
		peaks: true,
		draw(source, width, height) {
			sizeCanvas(width, height)
			gl.viewport(0, 0, width, height)
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, source)
			gl.uniform2f(texel, 1 / width, 1 / height)
			gl.uniform1f(threshold, PEAK_LEVELS[peakLevel].threshold)
			gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4)
		},
	}
}

/** Without WebGL: plain drawing, no peaking */
function plainPainter(): Painter {
	const context = canvas.getContext('2d', { alpha: false })!
	return {
		peaks: false,
		draw(source, width, height) {
			sizeCanvas(width, height)
			context.drawImage(source as CanvasImageSource, 0, 0)
		},
	}
}

let painterMade: Painter | undefined
function painter(): Painter {
	painterMade ??= glPainter() ?? plainPainter()
	return painterMade
}

/** WebCodecs: decode and draw every frame at once */
function decoderPlayer(): Player {
	const paint = painter()
	let decoder: VideoDecoder | undefined
	let codec: string | undefined
	let waitingForKeyframe = true
	let frames = 0
	canvas.hidden = false

	const newDecoder = () => {
		const d = new VideoDecoder({
			output: (frame) => {
				paint.draw(frame, frame.displayWidth, frame.displayHeight)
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
		report: () => ({ mode: 'webcodecs', decodeQueue: decoder?.decodeQueueSize ?? 0 }),
	}
}

/** Media Source Extensions: append each fragment, play at the newest frame */
function mediaSourcePlayer(): Player {
	let source: MediaSource | undefined
	let buffer: SourceBuffer | undefined
	let queue: ArrayBuffer[] = []
	let frames = 0
	let countedFrames = 0
	/** For the report: stalls waiting for data, and jumps to the newest frame */
	let waits = 0
	let jumps = 0
	let target = TARGET_START
	let lastWait = performance.now()
	video.addEventListener('waiting', () => {
		waits++
		// Ran dry: keep more in hand from now on
		if (video.readyState > 0) target = Math.min(TARGET_MAX, target + TARGET_STEP)
		lastWait = performance.now()
	})
	video.hidden = false

	// With peaking on, each frame the video shows is drawn again through the shader, over it
	let lastTime = -1
	const repaint = () => {
		const peaking = peakLevel > 0 && painter().peaks
		canvas.hidden = !peaking
		if (peaking && video.readyState >= 2 && video.currentTime !== lastTime && video.videoWidth) {
			lastTime = video.currentTime
			painter().draw(video, video.videoWidth, video.videoHeight)
		}
		requestAnimationFrame(repaint)
	}
	requestAnimationFrame(repaint)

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
		if (performance.now() - lastWait > TARGET_CALM * 1000) {
			target = Math.max(TARGET_MIN, target - TARGET_STEP / 2)
			lastWait = performance.now()
		}
		if (lag > target + JUMP_MARGIN) {
			video.currentTime = end - target
			jumps++
		}
		// Ease towards the target: a little faster when behind, a little slower when too close
		const rate =
			lag > target * 1.5
				? 1.08
				: lag > target * 1.15
					? 1.03
					: lag < target * 0.5
						? 0.92
						: lag < target * 0.85
							? 0.97
							: 1
		if (video.playbackRate !== rate) video.playbackRate = rate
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
			// A new source starts the element's frame counts over
			countedFrames = 0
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
			countedFrames = 0
			source = undefined
			buffer = undefined
			queue = []
			video.removeAttribute('src')
			video.load()
		},
		stats() {
			// Without the per-frame callback (Firefox before 132), the decoder's count of shown frames
			const quality = video.getVideoPlaybackQuality?.()
			if (typeof video.requestVideoFrameCallback !== 'function' && quality) {
				const total = quality.totalVideoFrames - quality.droppedVideoFrames
				frames = total - countedFrames
				countedFrames = total
			}
			const out = { width: video.videoWidth, height: video.videoHeight, frames }
			frames = 0
			return out
		},
		report() {
			const ranges = video.buffered.length
			const quality = video.getVideoPlaybackQuality?.()
			return {
				mode: 'mse',
				lag: ranges ? +(video.buffered.end(ranges - 1) - video.currentTime).toFixed(3) : null,
				ranges,
				readyState: video.readyState,
				paused: video.paused,
				rate: video.playbackRate,
				queued: queue.length,
				shown: quality?.totalVideoFrames,
				dropped: quality?.droppedVideoFrames,
				waits,
				jumps,
				target: +target.toFixed(3),
			}
		},
	}
}

/** The app's start this page was loaded under; a different one means the page may be out of date */
let serverStarted: string | undefined

function connect(player: Player, format: 'h264' | 'mp4' | 'jpeg'): void {
	let socket: WebSocket | undefined
	let retry: ReturnType<typeof setTimeout> | undefined

	const open = () => {
		clearTimeout(retry)
		if (socket || document.hidden) return
		const protocol = location.protocol === 'https:' ? 'wss:' : 'ws:'
		const current = new WebSocket(`${protocol}//${location.host}/ws?format=${format}`)
		socket = current
		current.binaryType = 'arraybuffer'
		let reporting: ReturnType<typeof setInterval> | undefined
		current.onopen = () => {
			show('Waiting for the picture…')
			reporting = setInterval(
				() => current.send(JSON.stringify({ agent: navigator.userAgent, ...player.report() })),
				1000,
			)
		}
		current.onmessage = (event) => {
			if (typeof event.data === 'string') {
				const config = JSON.parse(event.data) as { codec?: string; label?: string; tally?: string; started?: string }
				if (config.started) {
					// The app was restarted, perhaps updated: load this page again
					if (serverStarted && serverStarted !== config.started) return location.reload()
					serverStarted = config.started
				}
				if (config.codec) player.codec(config.codec)
				if (config.label !== undefined) showLabel(config.label, config.tally)
			} else player.data(event.data as ArrayBuffer)
		}
		current.onclose = () => {
			clearInterval(reporting)
			player.stop()
			if (socket !== current) return
			socket = undefined
			show('Lost the connection to Levande PTZ. Trying again…')
			retry = setTimeout(open, 1000)
		}
	}

	// A tab in the background lets go of the stream, so it doesn't take the network and the decoder
	document.addEventListener('visibilitychange', () => {
		if (!document.hidden) {
			open()
			return
		}
		const current = socket
		socket = undefined
		clearTimeout(retry)
		current?.close()
	})
	open()
}

/** JPEG: every frame a still image, drawn as soon as it is decoded; a newer one replaces a waiting one */
function jpegPlayer(): Player {
	const paint = painter()
	let frames = 0
	let decoding = false
	let waiting: ArrayBuffer | undefined
	/** For the report: decode and draw time, gaps between arrivals, images skipped for a newer one */
	let decodeMs = 0
	let decoded = 0
	let lastArrival = 0
	let maxGap = 0
	let skipped = 0
	canvas.hidden = false

	const decode = (data: ArrayBuffer) => {
		decoding = true
		const began = performance.now()
		createImageBitmap(new Blob([data], { type: 'image/jpeg' }))
			.then((image) => {
				paint.draw(image, image.width, image.height)
				image.close()
				frames++
				decodeMs += performance.now() - began
				decoded++
				shown()
			})
			.catch(() => undefined)
			.finally(() => {
				decoding = false
				const next = waiting
				waiting = undefined
				if (next) decode(next)
			})
	}

	return {
		codec: () => undefined,
		data(data) {
			const now = performance.now()
			if (lastArrival) maxGap = Math.max(maxGap, now - lastArrival)
			lastArrival = now
			if (decoding) {
				if (waiting) skipped++
				waiting = data
			} else decode(data)
		},
		stop() {
			waiting = undefined
		},
		stats() {
			const out = { width: canvas.width, height: canvas.height, frames }
			frames = 0
			return out
		},
		report() {
			const out = {
				mode: 'jpeg',
				decodeMs: decoded ? Math.round(decodeMs / decoded) : null,
				maxGapMs: Math.round(maxGap),
				skipped,
			}
			decodeMs = decoded = maxGap = skipped = 0
			return out
		},
	}
}

type Mode = 'jpeg' | 'video'
const MODE_KEY = 'ptz-pilot-viewer-mode'

/**
 * Where WebCodecs is there, video decoded frame by frame is both quick and light. Elsewhere the
 * choice is the user's: JPEG for the least delay (the default), or video through the browser's
 * player for far less data on a weak network.
 */
function chosenMode(): Mode {
	return localStorage.getItem(MODE_KEY) === 'video' ? 'video' : 'jpeg'
}

function start(): void {
	let player: Player
	let label: string
	let switchable = false
	if (typeof VideoDecoder !== 'undefined') {
		player = decoderPlayer()
		label = 'video'
		connect(player, 'h264')
	} else if (chosenMode() === 'jpeg' || typeof MediaSource === 'undefined') {
		player = jpegPlayer()
		label = 'least delay'
		switchable = typeof MediaSource !== 'undefined'
		connect(player, 'jpeg')
	} else {
		player = mediaSourcePlayer()
		label = 'less data'
		switchable = true
		connect(player, 'mp4')
	}

	// A tap on the corner switches between least delay and less data
	if (switchable) {
		info.classList.add('switch')
		info.addEventListener('click', (event) => {
			event.stopPropagation()
			localStorage.setItem(MODE_KEY, chosenMode() === 'jpeg' ? 'video' : 'jpeg')
			location.reload()
		})
	}

	// Frame rate, size and mode in a corner, and a note when the picture stops
	setInterval(() => {
		const { width, height, frames } = player.stats()
		const stale = !lastFrameAt || performance.now() - lastFrameAt > 2000
		if (lastFrameAt && stale && message.hidden) show('No picture: is the capture card connected?')
		info.hidden = stale || !width
		info.textContent = `${width} × ${height} · ${frames} fps · ${label}${switchable ? ' (tap to switch)' : ''}`
	}, 1000)

	// Peaking steps through its levels with a tap; the choice stays on this device
	if (painter().peaks) {
		const label = () => (peakButton.textContent = PEAK_LEVELS[peakLevel].label)
		label()
		peakButton.classList.toggle('on', peakLevel > 0)
		peakButton.hidden = false
		peakButton.addEventListener('click', (event) => {
			event.stopPropagation()
			peakLevel = (peakLevel + 1) % PEAK_LEVELS.length
			localStorage.setItem(PEAK_KEY, String(peakLevel))
			peakButton.classList.toggle('on', peakLevel > 0)
			label()
		})
	}
}

// A tap fills the screen (and leaves it again)
document.addEventListener('click', () => {
	if (document.fullscreenElement) void document.exitFullscreen()
	else void document.documentElement.requestFullscreen?.().catch(() => undefined)
})

start()
