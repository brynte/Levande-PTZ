import { test } from 'node:test'
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import http from 'node:http'
import net from 'node:net'
import { once } from 'node:events'
import { answerAw, awNotification, newAwState, speedFraction } from '../src/main/panels/aw.js'
import { answerXc, newXcState } from '../src/main/panels/xc.js'
import { answerVisca, parseViscaIp, viscaIpPacket, TYPE_COMMAND, TYPE_INQUIRY } from '../src/main/panels/visca.js'
import { PanelServer, type PanelHost } from '../src/main/panels/server.js'
import { sanitiseSettings } from '../src/main/settings.js'
import type { CameraCommand, Motion } from '../src/main/visca/camera.js'

test('panels, Panasonic: moves, presets, focus, gain and the answers a camera gives', () => {
	const s = newAwState()
	assert.equal(speedFraction('50'), 0)
	assert.equal(speedFraction('99'), 1)
	assert.equal(speedFraction('01'), -1)

	let a = answerAw('aw_ptz', '#PTS9901', s)
	assert.equal(a.reply, 'pTS9901')
	assert.deepEqual(a.motion, { pan: 1, tilt: -1 })
	assert.deepEqual(answerAw('aw_ptz', '#Z50', s), { reply: 'zS50', motion: { zoom: 0 } })
	assert.equal(answerAw('aw_ptz', '#F75', s).motion!.focus, 25 / 49)

	a = answerAw('aw_ptz', '#R07', s)
	assert.equal(a.reply, 's07')
	assert.deepEqual(a.command, { type: 'presetRecall', preset: 7 })
	assert.deepEqual(a.notify, ['q07'])
	assert.equal(answerAw('aw_ptz', '#S', s).reply, 's07')
	assert.deepEqual(answerAw('aw_ptz', '#M03', s).command, { type: 'presetSet', preset: 3 })
	assert.deepEqual(answerAw('aw_ptz', '#D10', s).command, { type: 'autoFocus', enabled: false })
	assert.equal(answerAw('aw_ptz', '#D1', s).reply, 'd10')
	assert.deepEqual(answerAw('aw_ptz', '#APC80008000', s).command, { type: 'home' })
	assert.equal(answerAw('aw_ptz', '#O', s).reply, 'p1')
	assert.equal(answerAw('aw_ptz', '#AXZ555', s).reply, 'eR1:AXZ')

	assert.equal(answerAw('aw_cam', 'QID', s).reply, 'OID:AW-UE150')
	assert.deepEqual(answerAw('aw_cam', 'OSE:69:1', s).command, { type: 'onePushFocus' })
	// Gain is a value on the panel, steps on the camera
	assert.equal(answerAw('aw_cam', 'OGU:08', s).command, undefined)
	assert.deepEqual(answerAw('aw_cam', 'OGU:0B', s).command, { type: 'gain', direction: 1 })
	assert.deepEqual(answerAw('aw_cam', 'OGU:09', s).command, { type: 'gain', direction: -1 })
	assert.equal(answerAw('aw_cam', 'QGU', s).reply, 'OGU:09')
	assert.equal(answerAw('aw_cam', 'XSF:1', s).reply, 'ER1:XSF')

	const n = awNotification('q07')
	assert.equal(n.length, 22 + 2 + 4 + 7 + 24)
	assert.equal(n.readUInt16BE(22), 7 + 8)
	assert.equal(n.toString('latin1', 28, 35), '\r\nq07\r\n')
})

test('panels, Canon XC: control.cgi moves and presets', () => {
	const s = newXcState()
	let a = answerXc('control.cgi', new URLSearchParams('pan=right&pan.speed.dir=10000&tilt=stop'), s)
	assert.deepEqual(a.motion, { pan: 1, tilt: 0 })
	a = answerXc('control.cgi', new URLSearchParams('zoom=wide&zoom.speed.dir=127'), s)
	assert.deepEqual(a.motion, { zoom: -1 })
	a = answerXc('control.cgi', new URLSearchParams('focus.speed=2&focus.action=far'), s)
	assert.deepEqual(a.motion, { focus: 1 })
	assert.deepEqual(answerXc('control.cgi', new URLSearchParams('p=3'), s).command, { type: 'presetRecall', preset: 2 })
	assert.deepEqual(answerXc('preset/set', new URLSearchParams('p=4&name=x'), s).command, {
		type: 'presetSet',
		preset: 3,
	})
	assert.deepEqual(answerXc('control.cgi', new URLSearchParams('pan=0&tilt=0'), s).command, { type: 'home' })
	assert.equal(answerXc('info.cgi', new URLSearchParams('item=c.1.type'), s).reply, 'c.1.type:=CR-N300\n')
	assert.equal(answerXc('other.cgi', new URLSearchParams(), s).status, 404)
})

test('panels, VISCA: drive, zoom, presets answered here; the rest passed on', () => {
	const v = (...bytes: number[]) => Buffer.from([0x81, ...bytes, 0xff])
	let a = answerVisca(v(0x01, 0x06, 0x01, 0x18, 0x17, 0x02, 0x01), false)
	assert.ok('replies' in a)
	assert.deepEqual(a.motion, { pan: 1, tilt: 1 })
	a = answerVisca(v(0x01, 0x06, 0x01, 0x0c, 0x0c, 0x03, 0x03), false)
	assert.ok('replies' in a && a.motion!.pan === 0 && a.motion!.tilt === 0)
	a = answerVisca(v(0x01, 0x04, 0x07, 0x37), false)
	assert.ok('replies' in a && a.motion!.zoom === -1)
	a = answerVisca(v(0x01, 0x04, 0x3f, 0x02, 0x05), false)
	assert.ok('replies' in a)
	assert.deepEqual(a.command, { type: 'presetRecall', preset: 5 })
	assert.deepEqual(answerVisca(v(0x01, 0x04, 0x47, 0x01), false), { forward: [0x01, 0x04, 0x47, 0x01], inquiry: false })
	assert.deepEqual(answerVisca(v(0x09, 0x04, 0x00), true), { forward: [0x09, 0x04, 0x00], inquiry: true })
	const packet = viscaIpPacket(TYPE_COMMAND, 7, [0x81, 0x01, 0x06, 0x04, 0xff])
	assert.deepEqual(parseViscaIp(packet), {
		type: TYPE_COMMAND,
		sequence: 7,
		payload: Buffer.from([0x81, 0x01, 0x06, 0x04, 0xff]),
	})
})

test('panel addresses in settings: known cameras, IPv4, one camera per address', () => {
	const s = sanitiseSettings({
		cameras: [
			{ id: 'a', name: 'A', kind: 'sony-udp', host: '10.0.0.2' },
			{ id: 'b', name: 'B', kind: 'panasonic', host: '10.0.0.3' },
		],
		panels: { a: '10.0.0.50', b: '10.0.0.50', gone: '10.0.0.51' },
	} as never)
	assert.deepEqual(s.panels, { a: '10.0.0.50' })
})

function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const s = net.createServer().listen(0, '127.0.0.1', () => {
			const port = (s.address() as net.AddressInfo).port
			s.close(() => resolve(port))
		})
	})
}

const get = (port: number, path: string) =>
	new Promise<{ status: number; body: string }>((resolve, reject) => {
		http
			.get({ host: '127.0.0.1', port, path }, (r) => {
				let body = ''
				r.on('data', (c) => (body += c))
				r.on('end', () => resolve({ status: r.statusCode ?? 0, body }))
			})
			.on('error', reject)
	})

test('panel server: HTTP and VISCA over IP reach the camera behind the address', async () => {
	const moves: [string, string, Partial<Motion>][] = []
	const actions: [CameraCommand, string][] = []
	const asked: number[][] = []
	const host: PanelHost = {
		setExternalMotion: (key, cameraId, fraction) => moves.push([key, cameraId, fraction]),
		clearExternalMotion: () => {},
		cameraAction: (action, cameraId) => actions.push([action, cameraId]),
		inquire: async (_id, bytes) => {
			asked.push(bytes)
			return [0x02]
		},
		isVisca: () => true,
	}
	const ports = { http: await freePort(), visca: await freePort() }
	const server = new PanelServer(host, ports)
	const picked: string[] = []
	server.on('picked', (p) => picked.push(`${p.address} ${p.protocol} ${p.cameraId}`))
	server.apply({ cam1: '127.0.0.1' })
	await new Promise((resolve) => setTimeout(resolve, 100))

	// The controller asks for notifications, then recalls a preset: q05 is posted to it
	const listener = net.createServer()
	listener.listen(0, '127.0.0.1')
	await once(listener, 'listening')
	const notifyPort = (listener.address() as net.AddressInfo).port
	const posted = new Promise<Buffer>((resolve) =>
		listener.on('connection', (socket) => {
			const chunks: Buffer[] = []
			socket.on('data', (c) => chunks.push(c))
			socket.on('end', () => resolve(Buffer.concat(chunks)))
		}),
	)
	const udp = dgram.createSocket('udp4')
	try {
		assert.equal((await get(ports.http, `/cgi-bin/event?connect=start&my_port=${notifyPort}&uid=0`)).status, 204)
		assert.deepEqual(await get(ports.http, '/cgi-bin/aw_ptz?cmd=%23PTS7550&res=1'), { status: 200, body: 'pTS7550' })
		assert.deepEqual(moves.at(-1), ['panel:cam1:aw', 'cam1', { pan: 25 / 49, tilt: 0 }])
		assert.equal((await get(ports.http, '/cgi-bin/aw_ptz?cmd=%23R05&res=1')).body, 's05')
		assert.deepEqual(actions.at(-1), [{ type: 'presetRecall', preset: 5 }, 'cam1'])
		assert.equal((await posted).toString('latin1', 28, 35), '\r\nq05\r\n')
		assert.equal((await get(ports.http, '/-wvhttp-01-/control.cgi?zoom=tele&zoom.speed.dir=127')).status, 200)
		assert.deepEqual(moves.at(-1), ['panel:cam1:xc', 'cam1', { zoom: 1 }])

		// VISCA over IP: a drive answered here, an inquiry asked of the camera
		const replies: Buffer[] = []
		udp.on('message', (m) => replies.push(m))
		udp.bind(0, '127.0.0.1')
		await once(udp, 'listening')
		udp.send(
			viscaIpPacket(TYPE_COMMAND, 1, [0x81, 0x01, 0x06, 0x01, 0x18, 0x17, 0x01, 0x03, 0xff]),
			ports.visca,
			'127.0.0.1',
		)
		udp.send(viscaIpPacket(TYPE_INQUIRY, 2, [0x81, 0x09, 0x04, 0x00, 0xff]), ports.visca, '127.0.0.1')
		await new Promise((resolve) => setTimeout(resolve, 200))
		assert.deepEqual(moves.at(-1), ['panel:cam1:visca', 'cam1', { pan: -1, tilt: 0 }])
		assert.deepEqual(asked, [[0x09, 0x04, 0x00]])
		const got = replies.map((r) => parseViscaIp(r)!).map((p) => [p.sequence, [...p.payload]])
		assert.deepEqual(got, [
			[1, [0x90, 0x41, 0xff]],
			[1, [0x90, 0x51, 0xff]],
			[2, [0x90, 0x50, 0x02, 0xff]],
		])
		assert.ok(server.status.log.some((l) => l.includes('#PTS7550 → pTS7550')))

		// The camera each controller last drove: told once per change of camera
		assert.deepEqual(picked, ['127.0.0.1 aw cam1'])
		assert.deepEqual(server.picked, { '127.0.0.1': 'cam1' })
		assert.equal(server.status.picks[0]!.protocol, 'visca')
	} finally {
		udp.close()
		listener.close()
		await server.stop()
	}
})

test('panel addresses on the Mac: candidates, ports and the admin script', async () => {
	const { addLines, candidates, hardwarePorts } = await import('../src/main/panels/addresses.js')
	const list = candidates('10.168.121.92', '255.255.255.0')
	assert.equal(list[0], '10.168.121.200')
	assert.equal(list.at(-1), '10.168.121.250')
	const small = candidates('192.168.1.5', '255.255.255.240')
	assert.ok(
		small.every((ip) => ip.startsWith('192.168.1.') && Number(ip.split('.')[3]) < 15 && Number(ip.split('.')[3]) > 0),
	)
	const ports = hardwarePorts(
		'Hardware Port: Ethernet Adapter (en4)\nDevice: en4\n\nHardware Port: Wi-Fi\nDevice: en0\n',
	)
	assert.equal(ports.get('en4'), 'Ethernet Adapter (en4)')
	assert.equal(ports.get('en0'), 'Wi-Fi')
	assert.deepEqual(addLines('10.0.0.201', '255.255.255.0', 'en4', 'Ethernet Adapter (en4)', '10.0.0.1'), [
		"/usr/sbin/networksetup -createnetworkservice 'Levande PTZ 10.0.0.201' 'Ethernet Adapter (en4)'",
		"/usr/sbin/networksetup -setmanual 'Levande PTZ 10.0.0.201' 10.0.0.201 255.255.255.0 10.0.0.1",
		"(/sbin/ifconfig 'en4' alias 10.0.0.201 netmask 255.255.255.0 || true)",
	])
})
