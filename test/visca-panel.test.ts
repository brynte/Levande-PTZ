import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
	VISCA_CATALOGUE,
	decodeAnswer,
	findControl,
	fromNibbles,
	levelBytes,
	parseHex,
} from '../src/main/visca/catalogue.js'
import {
	controlBytes,
	readControls,
	sendControl,
	sendRaw,
	stopAfter,
	type PanelEngine,
} from '../src/main/visca/panel.js'
import type { CameraCommand } from '../src/main/visca/camera.js'

test('VISCA catalogue: ids are unique and every message fits', () => {
	const controls = VISCA_CATALOGUE.flatMap((s) => s.controls)
	assert.equal(new Set(controls.map((c) => c.id)).size, controls.length)
	for (const c of controls) {
		const messages: number[][] = []
		if ('inquiry' in c && c.inquiry) messages.push(c.inquiry)
		if (c.kind === 'buttons') messages.push(...c.buttons.map((b) => b.bytes))
		if (c.kind === 'choice') messages.push(...c.options.map((o) => o.bytes))
		if (c.kind === 'level')
			messages.push(levelBytes(c, c.min), levelBytes(c, c.max), ...(c.steps ?? []).map((s) => s.bytes))
		for (const m of messages)
			assert.ok(m.length >= 2 && m.length <= 14 && m.every((b) => b >= 0 && b < 0xff), `${c.id}: ${m}`)
	}
})

test('VISCA catalogue: levels, presets and answers', () => {
	const zoom = findControl('zoomPosition')!
	assert.equal(zoom.kind, 'level')
	assert.deepEqual(controlBytes(zoom, 0x4000), [0x01, 0x04, 0x47, 0x04, 0x00, 0x00, 0x00])
	assert.equal(decodeAnswer(zoom, [0x01, 0x02, 0x03, 0x04]), 0x1234)
	// 8-bit levels go as 00 00 0p 0q
	assert.deepEqual(controlBytes(findControl('gain')!, 0x0a), [0x01, 0x04, 0x4c, 0x00, 0x00, 0x00, 0x0a])
	assert.equal(decodeAnswer(findControl('rGain')!, [0x00, 0x00, 0x0c, 0x08]), 0xc8)
	// Presets go as one byte
	assert.deepEqual(controlBytes(findControl('presetRecall')!, 17), [0x01, 0x04, 0x3f, 0x02, 17])
	assert.throws(() => controlBytes(findControl('gainLimit')!, 2))
	assert.equal(decodeAnswer(findControl('wbMode')!, [0x04]), 4)
	assert.equal(fromNibbles([0x0f, 0x0f, 0x0f, 0x0e], true), -2)
	assert.equal(decodeAnswer(findControl('panTiltPosition')!, [0, 0, 1, 0, 0x0f, 0x0f, 0x0f, 0x0f]), 'pan 16, tilt -1')
	assert.deepEqual(parseHex('81 01 04 07 02 FF'), [0x01, 0x04, 0x07, 0x02])
	assert.deepEqual(parseHex('09044 7'), [0x09, 0x04, 0x47])
	assert.throws(() => parseHex('0'))
})

test('VISCA drives are stopped right after; settings are not', () => {
	assert.deepEqual(stopAfter([0x01, 0x04, 0x07, 0x02]), [0x01, 0x04, 0x07, 0x00])
	assert.deepEqual(stopAfter([0x01, 0x04, 0x08, 0x03]), [0x01, 0x04, 0x08, 0x00])
	assert.deepEqual(stopAfter([0x01, 0x06, 0x01, 0x08, 0x08, 0x03, 0x01]), [0x01, 0x06, 0x01, 0x08, 0x08, 0x03, 0x03])
	assert.equal(stopAfter([0x01, 0x06, 0x01, 0x08, 0x08, 0x03, 0x03]), undefined)
	assert.equal(stopAfter([0x01, 0x04, 0x07, 0x00]), undefined)
	assert.equal(stopAfter([0x01, 0x04, 0x39, 0x03]), undefined)
})

function fakeEngine(answers: Record<string, number[] | Error>): PanelEngine & { sent: CameraCommand[] } {
	const sent: CameraCommand[] = []
	return {
		sent,
		cameraAction: (action) => void sent.push(action),
		inquire: async (_id, bytes) => {
			const a = answers[bytes.join(',')]
			if (a instanceof Error) throw a
			if (!a) throw new Error('Syntax error')
			return a
		},
	}
}

test('VISCA panel: reads what the camera answers, and stops after a silent camera', async () => {
	const engine = fakeEngine({ '9,4,0': [0x02], '9,4,71': [4, 0, 0, 0] })
	const values = await readControls(engine, 'cam', ['power', 'zoomPosition', 'digitalZoom'])
	assert.deepEqual(values.power, { value: 2 })
	assert.deepEqual(values.zoomPosition, { value: 0x4000 })
	assert.deepEqual(values.digitalZoom, { error: 'The camera does not know this inquiry (Syntax error)' })

	const silent = new Error('The camera did not answer')
	const gone = fakeEngine({ '9,4,0': silent, '9,0,2': silent })
	const all = await readControls(gone, 'cam')
	assert.ok(Object.values(all).every((v) => 'error' in v && v.error === 'The camera did not answer'))
})

test('VISCA panel: sends a setting, nudges a drive, takes typed messages', async () => {
	const engine = fakeEngine({ '9,4,56': [0x03] })
	const values = await sendControl(engine, 'cam', 'focusMode', 3)
	assert.deepEqual(engine.sent, [{ type: 'visca', bytes: [0x01, 0x04, 0x38, 0x03] }])
	assert.deepEqual(values.focusMode, { value: 3 })

	engine.sent.length = 0
	await sendControl(engine, 'cam', 'zoomPosition', 2, true) // Tele
	assert.deepEqual(engine.sent, [
		{ type: 'visca', bytes: [0x01, 0x04, 0x07, 0x02] },
		{ type: 'visca', bytes: [0x01, 0x04, 0x07, 0x00] },
	])

	assert.equal(await sendRaw(fakeEngine({ '9,4,71': [1, 2, 3, 4] }), 'cam', '09 04 47'), 'Answer: 01 02 03 04')
	const raw = fakeEngine({})
	assert.equal(await sendRaw(raw, 'cam', '8101040702FF'), 'Sent 01 04 07 02')
	assert.deepEqual(raw.sent, [{ type: 'visca', bytes: [0x01, 0x04, 0x07, 0x02] }])
})
