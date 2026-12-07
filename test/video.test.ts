import { test } from 'node:test'
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import net from 'node:net'
import { fmtp, payloadsFor, RtpPacketizer, splitAnnexB } from '../src/main/video/h264.js'
import { RtspServer } from '../src/main/video/rtsp.js'
import { sanitiseVideo } from '../src/main/settings.js'

const SPS = Uint8Array.from([0x67, 0x42, 0xe0, 0x1f, 0xda, 0x01, 0x40, 0x16, 0xec])
const PPS = Uint8Array.from([0x68, 0xce, 0x3c, 0x80])
const idr = (size: number) => Uint8Array.from({ length: size }, (_, i) => (i === 0 ? 0x65 : (i % 251) + 1))
const slice = Uint8Array.from([0x41, 0x9a, 0x02, 0x03])

const annexB = (...nals: Uint8Array[]) =>
	Buffer.concat(nals.flatMap((n, i) => [Buffer.from(i % 2 ? [0, 0, 1] : [0, 0, 0, 1]), Buffer.from(n)]))

test('h264: Annex B splits into NAL units, 3- and 4-byte start codes', () => {
	const nals = splitAnnexB(annexB(SPS, PPS, idr(20)))
	assert.deepEqual(
		nals.map((n) => Buffer.from(n).toString('hex')),
		[SPS, PPS, idr(20)].map((n) => Buffer.from(n).toString('hex')),
	)
})

test('h264: a big NAL unit becomes FU-A fragments that put it back together', () => {
	const nal = idr(3000)
	const parts = payloadsFor(nal, 1400)
	assert.equal(parts.length, 3)
	assert.ok(parts.every((p) => p.length <= 1400))
	assert.equal(parts[0][0] & 0x1f, 28, 'FU-A')
	assert.equal(parts[0][1], 0x80 | 5, 'start bit and the type')
	assert.equal(parts[2][1], 0x40 | 5, 'end bit')
	const rebuilt = Buffer.concat([
		Buffer.from([(parts[0][0] & 0xe0) | (parts[0][1] & 0x1f)]),
		...parts.map((p) => p.subarray(2)),
	])
	assert.deepEqual(rebuilt, Buffer.from(nal))
	assert.equal(payloadsFor(slice, 1400)[0], slice, 'small ones go as they are')
})

test('h264: RTP packets count up and mark the end of the frame', () => {
	const p = new RtpPacketizer()
	const first = p.seq
	const packets = p.packets([SPS, PPS, idr(3000)], 90000)
	assert.equal(packets.length, 5)
	assert.equal(packets[0].readUInt16BE(2), first)
	assert.equal(packets[4].readUInt16BE(2), (first + 4) & 0xffff)
	assert.deepEqual(
		packets.map((pk) => pk[1] >> 7),
		[0, 0, 0, 0, 1],
	)
	assert.equal(packets[0].readUInt32BE(4), 90000)
	assert.match(fmtp(SPS, PPS), /profile-level-id=42E01F;sprop-parameter-sets=Z0LgH9oBQBbs,aM48gA==/)
})

test('video settings: unknown sizes and rates fall back, numbers are clamped', () => {
	const v = sanitiseVideo({ width: 1000, height: 10, fps: 7, bitrate: 99, port: 80, enabled: true } as never)
	assert.deepEqual([v.width, v.height, v.fps, v.bitrate, v.port, v.enabled], [1280, 720, 30, 20, 1024, true])
	assert.equal(sanitiseVideo({ width: 1920, height: 1080 } as never).width, 1920)
})

/** A tiny RTSP client: send a request, read the reply's head and body */
function rtspClient(port: number) {
	const socket = net.connect(port, '127.0.0.1')
	let buffer = Buffer.alloc(0)
	let cseq = 0
	const waiters: (() => void)[] = []
	socket.on('data', (d) => {
		buffer = Buffer.concat([buffer, d])
		waiters.splice(0).forEach((w) => w())
	})
	const more = () => new Promise<void>((resolve) => waiters.push(resolve))

	return {
		socket,
		async request(method: string, url: string, headers: Record<string, string> = {}) {
			const lines = [
				`${method} ${url} RTSP/1.0`,
				`CSeq: ${++cseq}`,
				...Object.entries(headers).map(([k, v]) => `${k}: ${v}`),
			]
			socket.write(lines.join('\r\n') + '\r\n\r\n')
			for (;;) {
				const end = buffer.indexOf('\r\n\r\n')
				if (end >= 0) {
					const head = buffer.subarray(0, end).toString()
					const length = Number(head.match(/Content-Length: (\d+)/i)?.[1] ?? 0)
					if (buffer.length >= end + 4 + length) {
						const body = buffer.subarray(end + 4, end + 4 + length).toString()
						buffer = buffer.subarray(end + 4 + length)
						return { head, body }
					}
				}
				await more()
			}
		},
		/** The next interleaved packet */
		async interleaved() {
			for (;;) {
				if (buffer.length >= 4 && buffer[0] === 0x24) {
					const length = buffer.readUInt16BE(2)
					if (buffer.length >= 4 + length) {
						const channel = buffer[1]
						const packet = buffer.subarray(4, 4 + length)
						buffer = buffer.subarray(4 + length)
						return { channel, packet }
					}
				}
				await more()
			}
		},
	}
}

test('rtsp: a player over TCP gets the description and the stream from a key frame', async () => {
	const server = new RtspServer()
	await server.start(0)
	let keyframeAsked = 0
	server.on('keyframe', () => keyframeAsked++)
	const url = `rtsp://127.0.0.1:${server.port}/live`
	const c = rtspClient(server.port)
	try {
		assert.match((await c.request('OPTIONS', url)).head, /200 OK[\s\S]*DESCRIBE/)
		assert.match((await c.request('DESCRIBE', url)).head, /503/, 'nothing to describe before the first frame')

		server.push(annexB(SPS, PPS, idr(10)), 0)
		const describe = await c.request('DESCRIBE', url, { Accept: 'application/sdp' })
		assert.match(describe.head, /200 OK/)
		assert.match(describe.body, /m=video 0 RTP\/AVP 96/)
		assert.match(describe.body, /sprop-parameter-sets=Z0LgH9oBQBbs,aM48gA==/)

		const setup = await c.request('SETUP', `${url}/trackID=0`, { Transport: 'RTP/AVP/TCP;unicast;interleaved=0-1' })
		assert.match(setup.head, /Transport: RTP\/AVP\/TCP;unicast;interleaved=0-1/)
		const session = setup.head.match(/Session: (\w+)/)![1]
		const play = await c.request('PLAY', url, { Session: session })
		assert.match(play.head, /200 OK/)
		assert.equal(server.status.clients, 1)
		assert.ok(keyframeAsked > 0, 'a new player asks the encoder for a key frame')

		server.push(annexB(slice), 33_333) // Skipped: the player waits for a key frame
		server.push(annexB(idr(10)), 66_667) // Sent with the parameter sets in front
		const packets = [await c.interleaved(), await c.interleaved(), await c.interleaved()]
		assert.deepEqual(
			packets.map((p) => p.packet[12] & 0x1f),
			[7, 8, 5],
		)
		assert.equal(packets[2].packet[1] >> 7, 1, 'marker on the last')
		assert.equal(packets[0].packet.readUInt32BE(4), 6000, '90 kHz clock')
	} finally {
		c.socket.destroy()
		await server.stop()
	}
})

test('rtsp: a player over UDP gets RTP at its port, and an unknown path is refused', async () => {
	const server = new RtspServer()
	await server.start(0)
	const receiver = dgram.createSocket('udp4')
	await new Promise<void>((resolve) => receiver.bind(0, '127.0.0.1', resolve))
	const rtpPort = receiver.address().port
	const c = rtspClient(server.port)
	const url = `rtsp://127.0.0.1:${server.port}/live`
	try {
		server.push(annexB(SPS, PPS, idr(10)), 0)
		assert.match((await c.request('DESCRIBE', `rtsp://127.0.0.1:${server.port}/other`)).head, /404/)
		const setup = await c.request('SETUP', `${url}/trackID=0`, {
			Transport: `RTP/AVP;unicast;client_port=${rtpPort}-${rtpPort + 1}`,
		})
		assert.match(setup.head, new RegExp(`client_port=${rtpPort}-${rtpPort + 1};server_port=\\d+-\\d+`))
		const session = setup.head.match(/Session: (\w+)/)![1]
		await c.request('PLAY', url, { Session: session })

		const got = new Promise<Buffer>((resolve) => receiver.once('message', resolve))
		server.push(annexB(SPS, PPS, idr(10)), 0)
		const packet = await got
		assert.equal(packet[1] & 0x7f, 96)

		assert.match((await c.request('TEARDOWN', url, { Session: session })).head, /200 OK/)
		assert.equal(server.status.clients, 0)
	} finally {
		c.socket.destroy()
		receiver.close()
		await server.stop()
	}
})
