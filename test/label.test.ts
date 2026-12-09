import { test } from 'node:test'
import assert from 'node:assert/strict'
import { viewerCamera, viewerLabel, viewerTally } from '../src/main/video/label.js'
import { sanitiseSettings } from '../src/main/settings.js'
import type { ControllerState } from '../src/main/engine.js'

test('viewer label: the camera each DJI controller is on', () => {
	const settings = sanitiseSettings({
		cameras: [
			{ id: 'a', name: 'Scen', kind: 'sony-udp', host: '10.0.0.2' },
			{ id: 'b', name: 'Publik', kind: 'sony-udp', host: '10.0.0.3' },
		],
		tally: { atemHost: '10.0.0.9', inputs: { a: 1, b: 2 } },
		controllers: [
			{ id: 'dji:1', kind: 'dji', name: 'DJI RC Pro', cameraId: 'b', axes: {}, buttons: {} },
			{ id: 'pad', kind: 'gamepad', name: 'Xbox', cameraId: 'a', axes: {}, buttons: {} },
		],
	} as never)
	const state = (id: string, kind: 'dji' | 'gamepad'): ControllerState => ({
		info: { id, kind, name: id, axes: [], buttons: [] },
		live: true,
		input: { axes: {}, buttons: {} },
		motion: { pan: 0, tilt: 0, zoom: 0, focus: 0 },
	})
	assert.equal(viewerLabel(settings, { 'dji:1': state('dji:1', 'dji'), pad: state('pad', 'gamepad') }), 'Publik')
	// No DJI controller: the camera picked in the window (the first, here)
	assert.equal(viewerLabel(settings, { pad: state('pad', 'gamepad') }), 'Scen')

	// Tally of the DJI controller's camera (b = input 2); the gamepad's camera doesn't count
	const both = { 'dji:1': state('dji:1', 'dji'), pad: state('pad', 'gamepad') }
	const atem = (program: number[], preview: number[], connected = true) => ({ connected, tally: { program, preview } })
	assert.equal(viewerTally(settings, both, atem([2], [1])), 'program')
	assert.equal(viewerTally(settings, both, atem([1], [2])), '')
	assert.equal(viewerTally(settings, both, atem([1], [3])), '')
	assert.equal(viewerTally(settings, both, atem([2], [], false)), '')

	// Following a hardware panel: its camera once it has driven one, else as before
	const following = { ...settings, tally: { ...settings.tally, follow: 'panel:10.0.0.60' } }
	assert.equal(viewerCamera(following, both, {}), 'b')
	assert.equal(viewerCamera(following, both, { '10.0.0.60': 'a' }), 'a')
	assert.equal(viewerLabel(following, both, { '10.0.0.60': 'a' }), 'Scen')
	assert.equal(viewerTally(following, both, atem([1], []), { '10.0.0.60': 'a' }), 'program')
	assert.equal(viewerCamera(following, both, { '10.0.0.61': 'a' }), 'b')
})
