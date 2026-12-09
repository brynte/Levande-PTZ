import { test } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { WebSocket } from 'ws'
import { RtspServer } from '../src/main/video/rtsp.js'
import { codecString, frameMessage } from '../src/main/video/viewer.js'
import { initSegment, mediaSegment, spsSize } from '../src/main/video/fmp4.js'

const SPS = Uint8Array.from([0x67, 0x42, 0xe0, 0x1f, 0xda, 0x01, 0x40, 0x16, 0xec])
const PPS = Uint8Array.from([0x68, 0xce, 0x3c, 0x80])
const start = Buffer.from([0, 0, 0, 1])
const annexB = (...nals: Uint8Array[]) => Buffer.concat(nals.flatMap((n) => [start, Buffer.from(n)]))
const idr = Uint8Array.from([0x65, 1, 2, 3])
const slice = Uint8Array.from([0x41, 9, 8])

test('viewer: codec string and frame message', () => {
	assert.equal(codecString(SPS), 'avc1.42E01F')
	const m = frameMessage(true, 1234.5, Uint8Array.from([7, 8]))
	assert.equal(m[0], 1)
	assert.equal(m.readDoubleBE(1), 1234.5)
	assert.deepEqual([...m.subarray(9)], [7, 8])
})

test('viewer: the page over HTTP on the RTSP port, frames from a key frame over the WebSocket', async () => {
	const server = new RtspServer({
		html: path.resolve('src/renderer/viewer.html'),
		script: path.resolve('dist/renderer/viewer.js'),
	})
	let keyframeAsked = 0
	server.on('keyframe', () => keyframeAsked++)
	await server.start(0)
	try {
		const base = `http://127.0.0.1:${server.port}`
		const page = await fetch(`${base}/`)
		assert.equal(page.status, 200)
		assert.match(await page.text(), /<canvas id="picture">/)
		const script = await fetch(`${base}/viewer.js`)
		assert.equal(script.status, 200)
		assert.match(script.headers.get('content-type') ?? '', /javascript/)
		assert.equal((await fetch(`${base}/secret`)).status, 404)

		const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`)
		const messages: (string | Buffer)[] = []
		socket.on('message', (data, binary) => {
			const text = binary ? undefined : data.toString()
			// The camera label is tested on its own
			if (!text?.startsWith('{"label"')) messages.push(text ?? (data as Buffer))
		})
		await new Promise((resolve) => socket.once('open', resolve))
		await new Promise((resolve) => setTimeout(resolve, 50))
		assert.equal(server.status.clients, 1)
		assert.ok(keyframeAsked >= 1)

		// A delta before any key frame is held back; the key frame comes with its parameter sets
		server.push(annexB(slice), 0)
		server.push(annexB(SPS, PPS, idr), 33_000)
		server.push(annexB(idr), 1_000_000)
		server.push(annexB(slice), 1_033_000)
		await new Promise((resolve) => setTimeout(resolve, 100))

		assert.equal(messages[0], JSON.stringify({ codec: 'avc1.42E01F' }))
		const frames = messages.slice(1) as Buffer[]
		assert.equal(frames.length, 3)
		assert.deepEqual(
			frames.map((f) => [f[0], f.readDoubleBE(1)]),
			[
				[1, 33_000],
				[1, 1_000_000],
				[0, 1_033_000],
			],
		)
		// A key frame sent without its parameter sets gets them in front
		assert.deepEqual(frames[1].subarray(9), annexB(SPS, PPS, idr))

		socket.close()
		await new Promise((resolve) => setTimeout(resolve, 100))
		assert.equal(server.status.clients, 0)
	} finally {
		await server.stop()
	}
})

/** Top-level boxes, and those inside the given container types, as "path:size" */
function boxes(
	data: Buffer,
	containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'dinf']),
) {
	const out: string[] = []
	const walk = (from: number, to: number, prefix: string) => {
		let at = from
		while (at < to) {
			const size = data.readUInt32BE(at)
			const type = data.toString('latin1', at + 4, at + 8)
			assert.ok(size >= 8 && at + size <= to, `${prefix}${type} fits`)
			out.push(`${prefix}${type}`)
			if (containers.has(type)) walk(at + 8, at + size, `${prefix}${type}/`)
			at += size
		}
	}
	walk(0, data.length, '')
	return out
}

test('fmp4: picture size from the encoder SPS, cropping applied', () => {
	// Chrome's encoder at 1280 × 720: 80 × 45 macroblocks, no cropping
	assert.deepEqual(spsSize(Buffer.from('J0IAH4mKMAoAt01AQcBB4QCE0A==', 'base64')), { width: 1280, height: 720 })
	// 1920 × 1080: 68 rows of macroblocks cropped by 8 lines (x264, High profile)
	const sps1080 = Buffer.from('Z2QAKKzZQHgCJ+XARAAAAwAEAAADAPA8YMZY', 'base64')
	assert.deepEqual(spsSize(sps1080), { width: 1920, height: 1080 })
})

test('fmp4: init and media segments are well formed', () => {
	const init = initSegment(SPS, PPS)
	assert.deepEqual(boxes(init), [
		'ftyp',
		'moov',
		'moov/mvhd',
		'moov/trak',
		'moov/trak/tkhd',
		'moov/trak/mdia',
		'moov/trak/mdia/mdhd',
		'moov/trak/mdia/hdlr',
		'moov/trak/mdia/minf',
		'moov/trak/mdia/minf/vmhd',
		'moov/trak/mdia/minf/dinf',
		'moov/trak/mdia/minf/dinf/dref',
		'moov/trak/mdia/minf/stbl',
		'moov/trak/mdia/minf/stbl/stsd',
		'moov/trak/mdia/minf/stbl/stts',
		'moov/trak/mdia/minf/stbl/stsc',
		'moov/trak/mdia/minf/stbl/stsz',
		'moov/trak/mdia/minf/stbl/stco',
		'moov/mvex',
		'moov/mvex/trex',
	])
	const segment = mediaSegment(3, 9000, 3000, true, [idr])
	assert.deepEqual(boxes(segment), [
		'moof',
		'moof/mfhd',
		'moof/traf',
		'moof/traf/tfhd',
		'moof/traf/tfdt',
		'moof/traf/trun',
		'mdat',
	])
	// trun's data offset points at the sample: the NAL unit with its length in front
	const trun = segment.indexOf('trun')
	const offset = segment.readUInt32BE(trun + 12)
	assert.deepEqual([...segment.subarray(offset, offset + 8)], [0, 0, 0, 4, ...idr])
	assert.equal(segment.readUInt32BE(segment.indexOf('mfhd') + 8), 3)
	assert.equal(Number(segment.readBigUInt64BE(segment.indexOf('tfdt') + 8)), 9000)
})

test('viewer: an mp4 viewer gets the codec, an init segment, then a fragment per frame', async () => {
	const server = new RtspServer()
	await server.start(0)
	try {
		const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?format=mp4`)
		const messages: (string | Buffer)[] = []
		socket.on('message', (data, binary) => {
			const text = binary ? undefined : data.toString()
			// The camera label is tested on its own
			if (!text?.startsWith('{"label"')) messages.push(text ?? (data as Buffer))
		})
		await new Promise((resolve) => socket.once('open', resolve))
		await new Promise((resolve) => setTimeout(resolve, 50))

		server.push(annexB(slice), 0)
		server.push(annexB(SPS, PPS, idr), 1_000_000)
		server.push(annexB(slice), 1_033_000)
		server.push(annexB(slice), 1_053_000)
		await new Promise((resolve) => setTimeout(resolve, 100))

		assert.equal(messages[0], JSON.stringify({ codec: 'avc1.42E01F' }))
		// Each frame goes out when the next arrives: the last one still waits
		assert.equal(messages.length, 4)
		const [init, first, second] = messages.slice(1) as Buffer[]
		assert.equal(init.toString('latin1', 4, 8), 'ftyp')
		assert.equal(first.toString('latin1', 4, 8), 'moof')
		// Times count from the first frame, each lasting until the next, so the buffer has no gaps
		const trun = (s: Buffer) => s.indexOf('trun')
		assert.equal(Number(second.readBigUInt64BE(second.indexOf('tfdt') + 8)), 2970)
		assert.equal(first.readUInt32BE(trun(first) + 16), 2970)
		assert.equal(second.readUInt32BE(trun(second) + 16), 1800)
		// The key frame's sample holds only the picture, no parameter sets
		const offset = first.readUInt32BE(first.indexOf('trun') + 12)
		assert.equal(first.length - offset, 4 + idr.length)
		socket.close()
	} finally {
		await server.stop()
	}
})

test('viewer: a JPEG viewer asks for JPEG frames and gets only those', async () => {
	const server = new RtspServer()
	const wanted: boolean[] = []
	server.on('jpeg', (on) => wanted.push(on))
	await server.start(0)
	try {
		const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?format=jpeg`)
		const messages: Buffer[] = []
		socket.on('message', (data, binary) => binary && messages.push(data as Buffer))
		await new Promise((resolve) => socket.once('open', resolve))
		await new Promise((resolve) => setTimeout(resolve, 50))
		assert.equal(server.jpegWanted, true)
		assert.equal(wanted.at(-1), true)

		server.push(annexB(SPS, PPS, idr), 0)
		server.pushJpeg(Uint8Array.from([0xff, 0xd8, 1, 0xff, 0xd9]))
		await new Promise((resolve) => setTimeout(resolve, 100))
		assert.deepEqual(
			messages.map((m) => [...m]),
			[[0xff, 0xd8, 1, 0xff, 0xd9]],
		)

		socket.close()
		await new Promise((resolve) => setTimeout(resolve, 100))
		assert.equal(server.jpegWanted, false)
		assert.equal(wanted.at(-1), false)
	} finally {
		await server.stop()
	}
})

test('viewer: pages get the camera label on joining and when it changes', async () => {
	const server = new RtspServer()
	await server.start(0)
	try {
		server.setLabel('Cam 1')
		const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws?format=jpeg`)
		const labels: string[] = []
		socket.on('message', (data, binary) => {
			if (!binary) {
				const m = JSON.parse(data.toString()) as { label: string; tally: string }
				labels.push(m.tally ? `${m.label} ${m.tally}` : m.label)
			}
		})
		await new Promise((resolve) => socket.once('open', resolve))
		await new Promise((resolve) => setTimeout(resolve, 50))
		server.setLabel('Cam 1')
		server.setLabel('Cam 2')
		server.setLabel('Cam 2', 'program')
		await new Promise((resolve) => setTimeout(resolve, 50))
		assert.deepEqual(labels, ['Cam 1', 'Cam 2', 'Cam 2 program'])
		socket.close()
	} finally {
		await server.stop()
	}
})
