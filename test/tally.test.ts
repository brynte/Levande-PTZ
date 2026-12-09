import { test } from 'node:test'
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import { once } from 'node:events'
import {
	AtemTally,
	HELLO,
	ackPacket,
	parsePacket,
	parseTallyBySource,
	setAuxPacket,
	type AtemStatus,
} from '../src/main/tally/atem.js'
import { AuxFollower, TallyDriver, wantedTally } from '../src/main/tally/driver.js'
import { sanitiseSettings } from '../src/main/settings.js'

/** A switcher's packet: flags, session, its packet id, then commands */
function packet(flags: number, session: number, packetId: number, commands: [string, Buffer][] = []): Buffer {
	const body = Buffer.concat(
		commands.map(([name, data]) => {
			const head = Buffer.alloc(8)
			head.writeUInt16BE(8 + data.length, 0)
			head.write(name, 4, 'latin1')
			return Buffer.concat([head, data])
		}),
	)
	const header = Buffer.alloc(12)
	header.writeUInt16BE((flags << 11) | (12 + body.length), 0)
	header.writeUInt16BE(session, 2)
	header.writeUInt16BE(packetId, 10)
	return Buffer.concat([header, body])
}

function tallyBySource(entries: [number, number][]): Buffer {
	const data = Buffer.alloc(2 + entries.length * 3)
	data.writeUInt16BE(entries.length, 0)
	entries.forEach(([source, flags], i) => {
		data.writeUInt16BE(source, 2 + i * 3)
		data[4 + i * 3] = flags
	})
	return data
}

function inputProperties(id: number, name: string): Buffer {
	const data = Buffer.alloc(36)
	data.writeUInt16BE(id, 0)
	data.write(name, 2, 'utf8')
	return data
}

test('ATEM: packets, acks and tally by source', () => {
	assert.deepEqual(
		parseTallyBySource(
			tallyBySource([
				[1, 1],
				[2, 2],
				[3, 3],
				[4, 0],
			]),
		),
		{ program: [1, 3], preview: [2, 3] },
	)
	const ack = ackPacket(0x8001, 7)
	assert.deepEqual([...ack], [0x80, 0x0c, 0x80, 0x01, 0x00, 0x07, 0, 0, 0, 0, 0, 0])
	const p = parsePacket(packet(0x01, 0x8001, 5, [['TlSr', tallyBySource([[1, 1]])]]))!
	assert.equal(p.packetId, 5)
	assert.deepEqual(
		p.commands.map((c) => c.name),
		['TlSr'],
	)
	// A wrong length is not a packet
	assert.equal(parsePacket(Buffer.alloc(11)), undefined)
})

test('ATEM: connects, acknowledges, follows tally and input names, and notices silence', async () => {
	const switcher = dgram.createSocket('udp4')
	switcher.bind(0, '127.0.0.1')
	await once(switcher, 'listening')
	const port = switcher.address().port
	const received: Buffer[] = []
	switcher.on('message', (message, from) => {
		received.push(message)
		if (message.equals(HELLO)) {
			switcher.send(packet(0x02, 0x53ab, 0), from.port, from.address)
			switcher.send(
				packet(0x01, 0x8001, 1, [
					['_pin', Buffer.from('ATEM Test\0')],
					['InPr', inputProperties(1, 'Cam 1')],
					['InPr', inputProperties(2, 'Cam 2')],
					['InPr', inputProperties(1000, 'Bars')],
					[
						'TlSr',
						tallyBySource([
							[1, 1],
							[2, 2],
						]),
					],
					['AuxS', Buffer.from([0, 0, 0, 1])],
				]),
				from.port,
				from.address,
			)
		}
	})

	const atem = new AtemTally(port)
	const statuses: AtemStatus[] = []
	atem.on('status', (s) => statuses.push(s))
	try {
		atem.setHost('127.0.0.1')
		await new Promise((resolve) => setTimeout(resolve, 200))
		const s = atem.status
		assert.equal(s.connected, true)
		assert.equal(s.model, 'ATEM Test')
		assert.deepEqual(s.inputs, [
			{ id: 1, name: 'Cam 1' },
			{ id: 2, name: 'Cam 2' },
		])
		assert.deepEqual(s.tally, { program: [1], preview: [2] })
		// Both the handshake and the state packet were acknowledged
		const acks = received.filter((m) => m.length === 12 && m[0] >> 3 === 0x10)
		assert.deepEqual(
			acks.map((m) => m.readUInt16BE(4)),
			[0, 1],
		)
		assert.deepEqual(s.aux, [1])

		// Setting the aux: one CAuS in the switcher's session; none when it's already there
		assert.equal(atem.setAux(0, 1), false)
		assert.equal(atem.setAux(0, 2), true)
		await new Promise((resolve) => setTimeout(resolve, 100))
		const set = received.map(parsePacket).filter((p) => p?.commands[0]?.name === 'CAuS')
		assert.equal(set.length, 1)
		assert.equal(set[0]!.session, 0x8001)
		assert.deepEqual([...set[0]!.commands[0]!.data], [1, 0, 0, 2])

		// Silence: tally is dropped and the status says so
		await new Promise((resolve) => setTimeout(resolve, 3300))
		assert.equal(atem.status.connected, false)
		assert.deepEqual(atem.status.tally.program, [])
	} finally {
		atem.stop()
		switcher.close()
	}
})

test('aux: follows the wanted source, retries until confirmed, then leaves the switcher be', () => {
	assert.deepEqual(
		[...setAuxPacket(0x8001, 3, 0, 2)],
		[0x08, 0x18, 0x80, 0x01, 0, 0, 0, 0, 0, 0, 0, 3, 0, 12, 0, 0, 0x43, 0x41, 0x75, 0x53, 1, 0, 0, 2],
	)
	const sent: [number, number][] = []
	const aux = new AuxFollower((index, source) => sent.push([index, source]))
	aux.update(1, 2, true, [1])
	assert.deepEqual(sent, [[0, 2]])
	aux.update(1, 2, true, [1]) // not yet there, but no retry asked
	aux.update(1, 2, true, [1], true) // retry
	assert.deepEqual(sent, [
		[0, 2],
		[0, 2],
	])
	aux.update(1, 2, true, [2]) // confirmed
	aux.update(1, 2, true, [5], true) // changed on the switcher: left alone
	assert.equal(sent.length, 2)
	aux.update(1, 3, true, [5]) // a new camera
	assert.deepEqual(sent.at(-1), [0, 3])
	// Off, no input or no switcher: nothing
	sent.length = 0
	aux.update(0, 4, true, [5])
	aux.update(1, undefined, true, [5])
	aux.update(1, 4, false, [])
	assert.deepEqual(sent, [])
	// Reconnecting sends again
	aux.update(1, 4, true, [5])
	assert.deepEqual(sent, [[0, 4]])
})

test('tally: the camera on program lit, the others dark, only on change', () => {
	const settings = sanitiseSettings({
		cameras: [
			{ id: 'a', name: 'A', kind: 'sony-udp', host: '10.0.0.2' },
			{ id: 'b', name: 'B', kind: 'sony-udp', host: '10.0.0.3' },
			{ id: 'c', name: 'C', kind: 'panasonic', host: '10.0.0.4' },
			{ id: 'd', name: 'D', kind: 'sony-udp', host: '10.0.0.5' },
		],
		tally: { atemHost: '10.0.0.9', inputs: { a: 1, b: 2, c: 3, gone: 4 } },
	} as never)
	assert.deepEqual(settings.tally.inputs, { a: 1, b: 2, c: 3 })
	const visca = (kind: string) => kind !== 'panasonic'
	const on = wantedTally(settings, { connected: true, tally: { program: [1], preview: [2] } }, visca)
	assert.deepEqual(
		[...on],
		[
			['a', true],
			['b', false],
		],
	)
	// Without the switcher every lamp goes out
	const lost = wantedTally(settings, { connected: false, tally: { program: [1], preview: [] } }, visca)
	assert.deepEqual(
		[...lost],
		[
			['a', false],
			['b', false],
		],
	)

	const sent: [string, boolean][] = []
	const driver = new TallyDriver((id, lit) => sent.push([id, lit]))
	driver.update(on)
	driver.update(on)
	assert.deepEqual(sent, [
		['a', true],
		['b', false],
	])
	driver.update(on, true)
	assert.equal(sent.length, 4)
	// A camera whose input is taken away goes dark once
	sent.length = 0
	driver.update(new Map([['b', false]]))
	assert.deepEqual(sent, [['a', false]])
})
