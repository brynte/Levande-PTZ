import { test } from 'node:test'
import assert from 'node:assert/strict'
import { viewerLabel } from '../src/main/video/label.js'
import { sanitiseSettings } from '../src/main/settings.js'
import type { ControllerState } from '../src/main/engine.js'

test('viewer label: the camera each DJI controller is on', () => {
	const settings = sanitiseSettings({
		cameras: [
			{ id: 'a', name: 'Scen', kind: 'sony-udp', host: '10.0.0.2' },
			{ id: 'b', name: 'Publik', kind: 'sony-udp', host: '10.0.0.3' },
		],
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
	assert.equal(viewerLabel(settings, { pad: state('pad', 'gamepad') }), '')
})
