import { test } from 'node:test'
import assert from 'node:assert/strict'
import dgram from 'node:dgram'
import { EventEmitter, once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { Engine, scaleMotion } from '../src/main/engine.js'
import { SettingsStore, newCamera, sanitiseSettings } from '../src/main/settings.js'
import { onAirCameras } from '../src/main/tally/driver.js'
import { broadcastAddress, kindFor, parseSonyReply } from '../src/main/discover.js'
import { Profiles, withProfile, profileData } from '../src/main/profiles.js'
import { GAMEPAD_AXES, GAMEPAD_BUTTONS } from '../src/main/controllers/gamepad.js'
import type { ControllerSource, ControllerSourceEvents } from '../src/main/controllers/types.js'

const hex = (b: Buffer) => b.toString('hex').replace(/(..)(?!$)/g, '$1 ')
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

class FakeSource extends EventEmitter<ControllerSourceEvents> implements ControllerSource {
	start(): void {}
	async stop(): Promise<void> {}
}

/** A bare-VISCA UDP camera that records every command */
async function fakeCamera() {
	const socket = dgram.createSocket('udp4')
	socket.bind(0, '127.0.0.1')
	await once(socket, 'listening')
	const seen: string[] = []
	socket.on('message', (data) => seen.push(hex(data)))
	return {
		port: socket.address().port,
		panTilts: () => seen.filter((s) => s.startsWith('81 01 06 01')),
		recalls: () => seen.filter((s) => s.startsWith('81 01 04 3f 02')),
		close: () => socket.close(),
	}
}

async function rig() {
	const dir = mkdtempSync(path.join(tmpdir(), 'levande-ptz-live-'))
	const camA = await fakeCamera()
	const camB = await fakeCamera()
	const store = new SettingsStore(dir)
	const a = newCamera({ name: 'A', kind: 'udp', host: '127.0.0.1', port: camA.port, sendInterval: 5 })
	const b = newCamera({ name: 'B', kind: 'udp', host: '127.0.0.1', port: camB.port, sendInterval: 5 })
	store.update((s) => {
		s.cameras = [a, b]
		s.activeCameraId = a.id
	})
	const source = new FakeSource()
	const engine = new Engine(store, [source])
	const refused: [string, string][] = []
	engine.on('refused', (id, why) => refused.push([id, why]))
	engine.start()
	source.emit('connected', { id: 'pad', kind: 'gamepad', name: 'pad', axes: GAMEPAD_AXES, buttons: GAMEPAD_BUTTONS })
	return {
		a,
		b,
		camA,
		camB,
		engine,
		source,
		refused,
		async close() {
			await engine.stop()
			camA.close()
			camB.close()
			rmSync(dir, { recursive: true, force: true })
		},
	}
}

test('scaleMotion: slower, but never to a standstill', () => {
	assert.deepEqual(scaleMotion({ pan: 24, tilt: -20, zoom: 7, focus: 0 }, 0.5), {
		pan: 12,
		tilt: -10,
		zoom: 4,
		focus: 0,
	})
	assert.deepEqual(scaleMotion({ pan: 1, tilt: -1, zoom: 0, focus: 0 }, 0.1), { pan: 1, tilt: -1, zoom: 0, focus: 0 })
	const same = { pan: 5, tilt: 5, zoom: 5, focus: 5 }
	assert.equal(scaleMotion(same, 1), same)
})

test('onAirCameras: the cameras whose ATEM input is on program', () => {
	const settings = {
		cameras: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as never,
		tally: { inputs: { a: 1, b: 2 } } as never,
	}
	assert.deepEqual(onAirCameras(settings, { connected: true, tally: { program: [2], preview: [1] } } as never), ['b'])
	assert.deepEqual(onAirCameras(settings, { connected: false, tally: { program: [2], preview: [] } } as never), [])
})

test('lock: a locked camera is not moved and says why; unlocked it moves again', async () => {
	const r = await rig()
	r.engine.setLocked(r.a.id, true)
	r.source.emit('input', 'pad', { axes: { leftX: -1 }, buttons: {} })
	await sleep(40)
	assert.ok(!r.camA.panTilts().some((s) => s.startsWith('81 01 06 01 18')), 'A never pans')
	assert.deepEqual(r.refused.at(-1), [r.a.id, 'locked'])

	r.engine.cameraAction({ type: 'presetRecall', preset: 2 }, r.a.id)
	await sleep(20)
	assert.equal(r.camA.recalls().length, 0, 'no preset on a locked camera')

	r.engine.setLocked(r.a.id, false)
	r.source.emit('input', 'pad', { axes: { leftX: -1 }, buttons: {} })
	await sleep(40)
	assert.equal(r.camA.panTilts().at(-1), '81 01 06 01 18 01 01 03 ff')
	await r.close()
})

test('live: slower on air, locked when asked, presets kept off when asked', async () => {
	const r = await rig()
	r.engine.updateSettings((s) => {
		s.onAir = { speed: 50, lock: false, protectPresets: true }
	})
	r.engine.setOnAir([r.a.id])
	r.source.emit('input', 'pad', { axes: { leftX: -1 }, buttons: {} })
	await sleep(40)
	assert.equal(r.camA.panTilts().at(-1), '81 01 06 01 0c 01 01 03 ff', 'half speed on air')

	r.engine.cameraAction({ type: 'presetRecall', preset: 0 }, r.a.id)
	await sleep(20)
	assert.equal(r.camA.recalls().length, 0)
	assert.deepEqual(r.refused.at(-1), [r.a.id, 'live-preset'])

	// Off air: full speed and presets again
	r.engine.setOnAir([])
	await sleep(40)
	assert.equal(r.camA.panTilts().at(-1), '81 01 06 01 18 01 01 03 ff')
	r.engine.cameraAction({ type: 'presetRecall', preset: 0 }, r.a.id)
	await sleep(20)
	assert.equal(r.camA.recalls().length, 1)

	// Lock the live camera
	r.engine.updateSettings((s) => {
		s.onAir.lock = true
	})
	r.engine.setOnAir([r.a.id])
	await sleep(40)
	assert.equal(r.camA.panTilts().at(-1), '81 01 06 01 01 01 03 03 ff', 'stopped once it goes live')
	assert.equal(r.engine.lockedReason(r.a.id), 'live-locked')
	assert.equal(r.engine.lockedReason(r.b.id), undefined)
	await r.close()
})

test('scenes: every camera to its preset, the locked one stays', async () => {
	const r = await rig()
	r.engine.updateSettings((s) => {
		s.scenes = [{ id: 'talare', name: 'Talare', presets: { [r.a.id]: 1, [r.b.id]: 4 } }]
	})
	assert.equal(r.engine.recallScene('talare'), true)
	await sleep(30)
	assert.deepEqual(r.camA.recalls(), ['81 01 04 3f 02 01 ff'])
	assert.deepEqual(r.camB.recalls(), ['81 01 04 3f 02 04 ff'])

	r.engine.setLocked(r.b.id, true)
	r.engine.recallScene('talare')
	await sleep(30)
	assert.equal(r.camA.recalls().length, 2)
	assert.equal(r.camB.recalls().length, 1, 'B is locked')
	assert.equal(r.engine.recallScene('nope'), false)
	await r.close()
})

test('settings: scenes, locks and live settings are cleaned up', () => {
	const base = sanitiseSettings({})
	const s = sanitiseSettings({
		...base,
		cameras: [newCamera({ name: 'A', id: 'a' } as never)],
		locked: ['a', 'gone', 'a', 3],
		onAir: { speed: 500, lock: 'yes', protectPresets: true },
		scenes: [{ id: 's', name: '', presets: { a: 3, gone: 1, b: -1 } }, 'junk'],
		ui: { language: 'xx' },
	} as never)
	assert.deepEqual(s.locked, ['a'])
	assert.equal(s.onAir.speed, 100)
	assert.equal(s.onAir.lock, false)
	assert.equal(s.onAir.protectPresets, true)
	assert.equal(s.scenes.length, 1)
	assert.deepEqual(s.scenes[0]!.presets, { a: 3 })
	assert.equal(s.ui.language, 'sv')
})

test('discovery: Sony replies, broadcast addresses and makers', () => {
	const reply = Buffer.from(
		'\x02MAC:08-00-46-aa-bb-cc\xffMODEL:IPCARD\xffSOFTVERSION:2.10\xffIPADR:10.168.121.131\xffMASK:255.255.255.0\xffNAME:H800#1\xff\x03',
		'latin1',
	)
	const f = parseSonyReply(reply)!
	assert.equal(f.IPADR, '10.168.121.131')
	assert.equal(f.NAME, 'H800#1')
	assert.equal(parseSonyReply(Buffer.from('\x02ENQ:network\xff\x03', 'latin1')), undefined)
	assert.equal(broadcastAddress({ address: '10.168.121.20', netmask: '255.255.255.0' }), '10.168.121.255')
	assert.equal(broadcastAddress({ address: '172.16.5.9', netmask: '255.255.240.0' }), '172.16.15.255')
	assert.equal(kindFor('Panasonic AW-UE150').kind, 'panasonic')
	assert.equal(kindFor('Canon CR-N500').kind, 'canon')
	assert.equal(kindFor('SONY BRC-H800').kind, 'sony-udp')
	assert.equal(kindFor('Someone IPC').kind, 'onvif')
})

test('profiles: saved under a name, loaded back, controllers kept', () => {
	const dir = mkdtempSync(path.join(tmpdir(), 'levande-ptz-profiles-'))
	const profiles = new Profiles(dir)
	const a = newCamera({ name: 'Rådman 1' })
	const now = sanitiseSettings({
		...sanitiseSettings({}),
		cameras: [a],
		controllers: [{ id: 'pad', kind: 'gamepad', name: 'Pad', cameraId: a.id } as never],
	} as never)
	const [saved] = profiles.save('Rådman', now)
	assert.equal(saved!.name, 'Rådman')
	assert.equal(saved!.cameras, 1)
	// The same name replaces it
	assert.equal(profiles.save('rådman', now).length, 1)

	// Elsewhere: other cameras, a new controller
	const b = newCamera({ name: 'Konserthuset 1' })
	const elsewhere = sanitiseSettings({
		...now,
		cameras: [b],
		controllers: [
			...now.controllers.map((c) => ({ ...c, cameraId: b.id })),
			{ id: 'dji', kind: 'gamepad', name: 'DJI', cameraId: b.id } as never,
		],
	} as never)
	const back = profiles.apply(profiles.list()[0]!.id, elsewhere)
	assert.deepEqual(
		back.cameras.map((c) => c.name),
		['Rådman 1'],
	)
	assert.equal(back.controllers.find((c) => c.id === 'pad')?.cameraId, a.id)
	assert.ok(
		back.controllers.some((c) => c.id === 'dji'),
		'a controller the profile never saw stays',
	)
	assert.equal(back.api.port, elsewhere.api.port, 'the API is not part of a profile')
	assert.deepEqual(withProfile(now, profileData(now)).cameras, now.cameras)
	rmSync(dir, { recursive: true, force: true })
})
