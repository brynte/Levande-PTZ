import { test } from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import { listNetworks, networkFor, parseHardwarePorts, type NetworkInfo } from '../src/main/network.js'
import { RtspServer } from '../src/main/video/rtsp.js'
import { sanitiseVideo } from '../src/main/settings.js'

const wifi: NetworkInfo = { id: 'en0', name: 'Wi-Fi', address: '10.170.121.130', netmask: '255.255.255.0' }
const cable: NetworkInfo = { id: 'en5', name: 'USB LAN', address: '10.168.121.20', netmask: '255.255.255.0' }
const wide: NetworkInfo = { id: 'en7', name: 'Studio', address: '172.16.4.2', netmask: '255.255.240.0' }

test('network: a camera is reached over the network whose subnet holds its address', () => {
	assert.equal(networkFor('10.168.121.131', [wifi, cable])?.id, 'en5')
	assert.equal(networkFor(' 10.170.121.7 ', [wifi, cable])?.id, 'en0')
	assert.equal(networkFor('172.16.15.200', [wifi, cable, wide])?.id, 'en7')
	assert.equal(networkFor('172.16.16.1', [wide]), undefined)
	assert.equal(networkFor('192.168.0.100', [wifi, cable]), undefined)
	assert.equal(networkFor('camera.local', [wifi, cable]), undefined)
	assert.equal(networkFor('10.168.121.300', [cable]), undefined)
})

test('network: macOS hardware ports name the interfaces', () => {
	const names = parseHardwarePorts(
		'\nHardware Port: USB 10/100/1000 LAN\nDevice: en5\nEthernet Address: c8:4d\n\n' +
			'Hardware Port: Ethernet Adapter (en4)\nDevice: en4\n\nHardware Port: Wi-Fi\nDevice: en0\n',
	)
	assert.deepEqual(Object.fromEntries(names), { en5: 'USB 10/100/1000 LAN', en4: 'Ethernet Adapter', en0: 'Wi-Fi' })
})

test('video settings: the network is kept, every network by default', () => {
	assert.equal(sanitiseVideo({}).network, '')
	assert.equal(sanitiseVideo({ network: 'en0' }).network, 'en0')
})

test('rtsp: limited to one network, it offers only that one and turns away players from others', async () => {
	const server = new RtspServer()
	await server.start(0)
	// Read afresh each time: an assertion on one reading would narrow its type for the next
	const status = () => server.status
	try {
		const all = status().urls.length
		assert.equal(all, listNetworks().length)
		assert.equal(status().networkMissing, undefined)

		server.setNetwork('nosuch9')
		assert.deepEqual(status().urls, [])
		assert.equal(status().networkMissing, 'nosuch9')

		// A player reaching one of this computer's real addresses is on another network now
		const other = listNetworks()[0]
		if (other) {
			const socket = net.connect(server.port, other.address)
			const closed = await new Promise<boolean>((resolve) => {
				socket.on('close', () => resolve(true))
				socket.on('error', () => undefined)
				socket.on('data', () => resolve(false))
				socket.on('connect', () => socket.write('OPTIONS * RTSP/1.0\r\nCSeq: 1\r\n\r\n'))
			})
			assert.ok(closed)

			// …and welcome once that network is the chosen one
			server.setNetwork(other.id)
			assert.ok(status().urls.includes(`rtsp://${other.address}:${server.port}/live`))
			const reply = await new Promise<string>((resolve, reject) => {
				const s = net.connect(server.port, other.address, () => s.write('OPTIONS * RTSP/1.0\r\nCSeq: 1\r\n\r\n'))
				s.on('data', (d) => {
					resolve(d.toString())
					s.destroy()
				})
				s.on('error', reject)
			})
			assert.match(reply, /^RTSP\/1.0 200/)
		}

		// The computer itself may always watch
		server.setNetwork('nosuch9')
		const local = await new Promise<string>((resolve, reject) => {
			const s = net.connect(server.port, '127.0.0.1', () => s.write('OPTIONS * RTSP/1.0\r\nCSeq: 1\r\n\r\n'))
			s.on('data', (d) => {
				resolve(d.toString())
				s.destroy()
			})
			s.on('error', reject)
		})
		assert.match(local, /^RTSP\/1.0 200/)
	} finally {
		await server.stop()
	}
})
