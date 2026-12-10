import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import http from 'node:http'
import net from 'node:net'
import { diagnose, parseLsof, type DiagnoseInput } from '../src/main/support/diagnose.js'
import { logLine } from '../src/main/support/logfile.js'
import { withoutSecrets } from '../src/main/support/report.js'
import { SettingsStore, newCamera, parseSettingsFile, sanitiseSettings } from '../src/main/settings.js'
import { PanelServer, PANEL_SILENCE, type PanelHost } from '../src/main/panels/server.js'

const network = { id: 'en5', name: 'USB LAN', address: '10.168.121.20', netmask: '255.255.255.0' }
const h800 = newCamera({ id: 'h800', name: 'H800', kind: 'sony-udp', host: '10.168.121.131', port: 52381 })

function input(over: Partial<DiagnoseInput> = {}): DiagnoseInput {
	return {
		camera: h800,
		status: { id: 'h800', connected: true, error: undefined, lastReplyAt: undefined },
		networks: [network],
		tcp: async () => ({ reach: 'open' }),
		udp: async () => ({ reach: 'open' }),
		holders: async () => [],
		now: 100_000,
		...over,
	}
}

test('diagnosis: macOS refusing a connected network is the Local Network permission', async () => {
	const d = await diagnose(input({ udp: async () => ({ reach: 'unreachable', code: 'EHOSTUNREACH' }) }))
	assert.equal(d.localNetworkBlocked, true)
	assert.match(d.summary, /Local Network/)
	assert.equal(d.checks.find((c) => c.step === 'Local Network permission')?.state, 'fail')
})

test('diagnosis: no route when the camera is on none of the networks', async () => {
	const d = await diagnose(
		input({
			networks: [{ ...network, address: '192.168.1.5' }],
			udp: async () => ({ reach: 'unreachable', code: 'EHOSTUNREACH' }),
		}),
	)
	assert.equal(d.localNetworkBlocked, false)
	assert.match(d.summary, /no way to 10\.168\.121\.131/)
	assert.equal(d.checks[0].state, 'warn')
})

test('diagnosis: another program on 52381, then a silent camera, then all well', async () => {
	let d = await diagnose(input({ holders: async () => ['Electron (123)'] }))
	assert.match(d.summary, /Another program holds port 52381 \(Electron \(123\)\)/)

	d = await diagnose(input())
	assert.match(d.summary, /does not answer VISCA/)

	d = await diagnose(input({ status: { id: 'h800', connected: true, error: undefined, lastReplyAt: 99_000 } }))
	assert.equal(d.summary, 'The camera answers. All is well.')
	assert.ok(d.checks.every((c) => c.state === 'ok'))
})

test('diagnosis: HTTP cameras, refused and timed out, and a missing address', async () => {
	const panasonic = newCamera({ id: 'p', kind: 'panasonic', host: '10.168.121.140', port: 80 })
	let d = await diagnose(input({ camera: panasonic, tcp: async () => ({ reach: 'refused' }) }))
	assert.match(d.summary, /not on port 80/)
	d = await diagnose(input({ camera: panasonic, tcp: async () => ({ reach: 'timeout' }) }))
	assert.match(d.summary, /does not answer/)
	d = await diagnose(input({ camera: { ...panasonic, host: '' } }))
	assert.equal(d.summary, "Enter the camera's IP address.")
})

test('lsof output names every other holder of the port once', () => {
	const text = 'p100\ncElectron\nf60\np200\ncLevande PTZ\nf3\np300\ncnode\np300\ncnode\n'
	assert.deepEqual(parseLsof(text, 200), ['Electron (100)', 'node (300)'])
})

test('log lines carry local time and level', () => {
	const line = logLine('warn', ['Camera %s gone', 'H800'], new Date(2026, 11, 10, 9, 5, 7, 42))
	assert.equal(line, '2026-12-10 09:05:07.042 warn  Camera H800 gone\n')
})

test('settings: a daily backup, and an unreadable file never overwritten', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'ptz-backup-'))
	try {
		const store = new SettingsStore(dir)
		store.update((s) => s.cameras.push(newCamera({ id: 'a', name: 'A' })))
		const backups = readdirSync(path.join(dir, 'backups'))
		assert.equal(backups.length, 1)
		assert.match(backups[0], /^settings-\d{4}-\d\d-\d\d\.json$/)

		writeFileSync(path.join(dir, 'settings.json'), '{ broken')
		const again = new SettingsStore(dir)
		assert.equal(again.recovered, backups[0])
		assert.equal(again.get().cameras[0].name, 'A')
		assert.ok(readdirSync(dir).some((f) => f.startsWith('settings.json.broken-')))
		// Replacing keeps what was there as a timestamped backup
		again.replace(sanitiseSettings({}))
		assert.equal(again.backups().length, 2)
		assert.equal(again.get().cameras.length, 0)
		assert.ok(existsSync(path.join(dir, 'settings.json')))
	} finally {
		rmSync(dir, { recursive: true, force: true })
	}
})

test('settings files: import refuses what is not settings; reports leave passwords out', () => {
	assert.throws(() => parseSettingsFile('nope'), /not JSON/)
	assert.throws(() => parseSettingsFile('{"a":1}'), /no cameras/)
	const s = sanitiseSettings({ cameras: [newCamera({ id: 'x', kind: 'panasonic', password: 'secret' })] })
	assert.equal(parseSettingsFile(JSON.stringify(s)).cameras[0].password, 'secret')
	assert.equal(withoutSecrets(s).cameras[0].password, '(removed)')
	assert.equal(s.cameras[0].password, 'secret')
})

function freePort(): Promise<number> {
	return new Promise((resolve) => {
		const s = net.createServer().listen(0, '127.0.0.1', () => {
			const port = (s.address() as net.AddressInfo).port
			s.close(() => resolve(port))
		})
	})
}

const get = (port: number, url: string) =>
	new Promise<string>((resolve, reject) => {
		http
			.get({ host: '127.0.0.1', port, path: url }, (r) => {
				let body = ''
				r.on('data', (c) => (body += c))
				r.on('end', () => resolve(body))
			})
			.on('error', reject)
	})

test('panels: a camera moving for a controller that goes quiet is stopped', async () => {
	const cleared: string[] = []
	const host: PanelHost = {
		setExternalMotion: () => {},
		clearExternalMotion: (prefix) => cleared.push(prefix),
		cameraAction: () => {},
		inquire: async () => [],
		isVisca: () => true,
	}
	const server = new PanelServer(host, { http: await freePort(), visca: await freePort() })
	const port = (server as unknown as { ports: { http: number } }).ports.http
	server.apply({ cam1: '127.0.0.1' })
	await new Promise((r) => setTimeout(r, 100))
	try {
		assert.equal(await get(port, '/cgi-bin/aw_ptz?cmd=%23PTS9950&res=1'), 'pTS9950')
		server.checkSilence(Date.now() + 1000)
		assert.deepEqual(cleared, [])
		server.checkSilence(Date.now() + PANEL_SILENCE + 1)
		assert.deepEqual(cleared, ['panel:cam1:'])
		assert.match(server.status.log.at(-1)!, /no word from the controller/)
		// Stopped once is enough
		server.checkSilence(Date.now() + 2 * PANEL_SILENCE)
		assert.equal(cleared.length, 1)
	} finally {
		await server.stop()
	}
})
