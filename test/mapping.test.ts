import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
	assignAction,
	axesToMotion,
	buttonsToMotion,
	DEFAULT_AXIS,
	defaultButtons,
	defaultLayout,
	HOLD_RAMP_MS,
	LAYOUTS,
	layoutMapping,
	layoutsFor,
	matchingLayout,
	mergeMotion,
	shapeAxis,
	toSpeed,
} from '../src/main/mapping.js'
import { sanitiseMapping, sanitiseSettings } from '../src/main/settings.js'
import { PROFILES } from '../src/main/visca/camera.js'

const DJI_AXES = ['leftX', 'leftY', 'rightX', 'rightY', 'leftWheel']
const GAMEPAD_AXES = ['leftX', 'leftY', 'rightX', 'rightY', 'triggers']
const djiDefault = () => layoutMapping(DJI_AXES, LAYOUTS.dji.right.actions)

test('mapping shapes and scales', () => {
	const m = { ...DEFAULT_AXIS, deadzone: 0.1, saturation: 0.1, curve: 1 }
	assert.equal(shapeAxis(0.05, m), 0)
	assert.equal(shapeAxis(0.95, m), 1)
	assert.equal(shapeAxis(-0.5, m), -0.5)
	assert.equal(shapeAxis(-0.5, { ...m, invert: true }), 0.5)

	// Just past the deadzone still moves, at the slowest speed
	assert.equal(toSpeed(0.001, 24, 1), 1)
	assert.equal(toSpeed(-1, 24, 1), -24)
	assert.equal(toSpeed(1, 24, 0.5), 12)

	const motion = axesToMotion({ rightX: 1, rightY: -1, leftY: 1 }, djiDefault(), PROFILES.ptzoptics)
	assert.deepEqual(motion, { pan: 24, tilt: -20, zoom: 8, focus: 0 })
})

test('gamepad default layout: left stick pan/tilt, triggers zoom', () => {
	const m = layoutMapping(GAMEPAD_AXES, LAYOUTS.gamepad.leftTriggers.actions)
	const motion = axesToMotion({ leftX: -1, leftY: 1, triggers: -1 }, m, PROFILES.sony)
	assert.deepEqual(motion, { pan: -24, tilt: 23, zoom: -8, focus: 0 })
	assert.equal(matchingLayout('gamepad', GAMEPAD_AXES, m), 'leftTriggers')
})

test('assigning a movement moves it off the axis that had it', () => {
	const m = assignAction(djiDefault(), 'leftX', 'pan')
	assert.equal(m.leftX.action, 'pan')
	assert.equal(m.rightX.action, 'none', 'right stick X gave up pan')
	assert.equal(m.rightY.action, 'tilt', 'others untouched')
	assert.equal(axesToMotion({ leftX: -1, rightX: 1 }, m, PROFILES.sony).pan, -24, 'pan follows the left stick')
	assert.equal(matchingLayout('dji', DJI_AXES, m), undefined, 'no longer a named layout')
})

test('layouts keep tuning for axes whose job is unchanged', () => {
	const tuned = djiDefault()
	tuned.leftWheel = { ...tuned.leftWheel, deadzone: 0.2 }
	const m = layoutMapping(DJI_AXES, LAYOUTS.dji.left.actions, tuned)
	assert.equal(m.leftX.action, 'pan')
	assert.equal(m.rightY.action, 'zoom')
	assert.equal(m.rightX.action, 'none', 'axes a layout leaves out do nothing')
	assert.equal(m.leftWheel.deadzone, 0.2, 'wheel still focuses, so it keeps its deadzone')
})

test('a movement given to two axes is kept on the first only', () => {
	const m = sanitiseMapping({ ...djiDefault(), leftX: { ...DEFAULT_AXIS, action: 'pan' } })
	const panners = Object.entries(m).filter(([, a]) => a.action === 'pan')
	assert.equal(panners.length, 1)
})

test('two controllers on one camera: the harder push wins per movement', () => {
	assert.deepEqual(mergeMotion({ pan: 5, tilt: 0, zoom: -2, focus: 0 }, { pan: -9, tilt: 3, zoom: 1, focus: 0 }), {
		pan: -9,
		tilt: 3,
		zoom: -2,
		focus: 0,
	})
})

test('old single-DJI settings migrate, both historic shapes', () => {
	// The very first shape: keyed by movement, naming the axis
	const first = sanitiseSettings({
		mapping: {
			pan: { source: 'leftX', invert: true, deadzone: 0.1, saturation: 0, curve: 1, maxSpeed: 0.5 },
			tilt: { source: 'leftY' },
			zoom: { source: 'none' },
			focus: { source: 'wheel' },
		},
	} as never)
	assert.equal(first.legacyDjiMapping?.leftX.action, 'pan')
	assert.equal(first.legacyDjiMapping?.leftX.invert, true)
	assert.equal(first.legacyDjiMapping?.leftX.maxSpeed, 0.5)
	assert.equal(first.legacyDjiMapping?.leftWheel.action, 'focus')

	// The second: keyed by axis, with actions
	const second = sanitiseSettings({ mapping: djiDefault() } as never)
	assert.equal(second.legacyDjiMapping?.rightX.action, 'pan')
	assert.deepEqual(second.controllers, [])
})

test('controller settings drop references to cameras that are gone', () => {
	const s = sanitiseSettings({
		cameras: [{ id: 'cam-a', name: 'A' }],
		controllers: [
			{
				id: 'pad',
				kind: 'gamepad',
				name: 'Pad',
				cameraId: 'cam-gone',
				axes: {},
				buttons: {
					south: { type: 'selectCamera', cameraId: 'cam-gone' },
					north: { type: 'selectCamera', cameraId: 'cam-a' },
				},
			},
		],
	} as never)
	assert.equal(s.controllers[0].cameraId, undefined)
	assert.deepEqual(s.controllers[0].buttons.south, { type: 'none' })
	assert.deepEqual(s.controllers[0].buttons.north, { type: 'selectCamera', cameraId: 'cam-a' })
})

test('buttons held to zoom and focus ease from the slowest speed up to full', () => {
	const limits = PROFILES.ptzoptics
	const buttons = {
		lb: { type: 'hold', channel: 'zoom', direction: -1 },
		rb: { type: 'hold', channel: 'zoom', direction: 1 },
		south: { type: 'hold', channel: 'focus', direction: 1 },
		north: { type: 'presetRecall', preset: 0 },
	} as const
	// Zoom is 1-8 here for 0-7 on the wire
	assert.equal(buttonsToMotion({ rb: 1000 }, buttons, limits, 1000).zoom, 1, 'just pressed: slowest')
	assert.equal(buttonsToMotion({ rb: 1000 }, buttons, limits, 1000 + HOLD_RAMP_MS).zoom, limits.maxZoom + 1)
	assert.equal(buttonsToMotion({ lb: 0 }, buttons, limits, HOLD_RAMP_MS * 5).zoom, -(limits.maxZoom + 1))
	assert.equal(buttonsToMotion({ lb: 0, rb: 0 }, buttons, limits, 0).zoom, 0, 'opposite buttons cancel')
	assert.deepEqual(buttonsToMotion({ south: 0, north: 0 }, buttons, limits, 0), { pan: 0, tilt: 0, zoom: 0, focus: 1 })

	const s = sanitiseSettings({
		controllers: [
			{
				id: 'pad',
				kind: 'gamepad',
				axes: {},
				buttons: { ...buttons, east: { type: 'hold', channel: 'warp', direction: 1 } },
			},
		],
	} as never)
	assert.deepEqual(s.controllers[0].buttons.lb, buttons.lb)
	assert.deepEqual(s.controllers[0].buttons.east, { type: 'none' })
})

test('a one-stick controller zooms on its bumpers; a full gamepad switches cameras with them', () => {
	const layout = LAYOUTS.gamepad.leftTriggers
	const buttons = ['south', 'east', 'west', 'north', 'lb', 'rb']
	const ring = defaultButtons('gamepad', ['leftX', 'leftY'], buttons, layout)
	assert.deepEqual(ring.lb, { type: 'hold', channel: 'zoom', direction: -1 })
	assert.deepEqual(ring.rb, { type: 'hold', channel: 'zoom', direction: 1 })
	assert.deepEqual(ring.south, { type: 'presetRecall', preset: 0 })
	assert.equal(ring.start, undefined, 'only buttons it has')

	const full = defaultButtons('gamepad', GAMEPAD_AXES, buttons, layout)
	assert.deepEqual(full.rb, { type: 'nextCamera' })
})

test('a controller is only offered layouts it has the sticks for', () => {
	const ids = (axes: string[]) => layoutsFor('gamepad', axes).map(([id]) => id)
	assert.deepEqual(ids(GAMEPAD_AXES), ['leftTriggers', 'rightTriggers', 'leftStickZoom'])
	assert.deepEqual(ids(['leftX', 'leftY']), ['oneStick'])
	assert.equal(defaultLayout('gamepad', GAMEPAD_AXES), LAYOUTS.gamepad.leftTriggers)
	assert.equal(defaultLayout('gamepad', ['leftX', 'leftY']), LAYOUTS.gamepad.oneStick)
	assert.equal(layoutsFor('dji', ['leftX', 'leftY', 'rightX', 'rightY', 'leftWheel']).length, 4)
})

test('a SpaceMouse tilts to pan and tilt, and its side buttons switch cameras', () => {
	const axes = ['x', 'y', 'z', 'pitch', 'roll', 'yaw']
	assert.equal(layoutsFor('spacemouse', axes).length, 3)
	const layout = defaultLayout('spacemouse', axes)
	assert.equal(layout, LAYOUTS.spacemouse.tilt)
	const buttons = defaultButtons('spacemouse', axes, ['b0', 'b1'], layout)
	assert.deepEqual(buttons, { b0: { type: 'previousCamera' }, b1: { type: 'nextCamera' } })

	// Gentler than a gamepad, and staying so when an axis is given another job
	const m = layoutMapping(axes, layout.actions, undefined, 'spacemouse')
	assert.equal(m.roll.deadzone, 0.15)
	assert.equal(m.roll.curve, 3)
	assert.equal(assignAction(m, 'x', 'pan', 'spacemouse').x.curve, 3)
})

test('an RC Pro starts with camera switching, gain, focus and presets on its buttons', async () => {
	const { defaultButtons, defaultLayout } = await import('../src/main/mapping.js')
	const { RC_PRO_BUTTONS } = await import('../src/main/controllers/android-buttons.js')
	const { DJI_RC_PRO_AXES } = await import('../src/main/controllers/dji.js')
	const axes = DJI_RC_PRO_AXES.map((a) => a.id)
	const buttons = defaultButtons(
		'dji',
		axes,
		RC_PRO_BUTTONS.map((b) => b.id),
		defaultLayout('dji', axes),
	)
	assert.deepEqual(buttons.record, { type: 'nextCamera' })
	assert.deepEqual(buttons.shutter, { type: 'previousCamera' })
	assert.deepEqual(buttons.fiveUp, { type: 'gain', direction: 1 })
	assert.deepEqual(buttons.fivePress, { type: 'onePushFocus' })
	// An RC-N1 has no buttons, so gets none
	assert.deepEqual(defaultButtons('dji', axes, [], defaultLayout('dji', axes)), {})
	// Gain survives the settings file
	const settings = sanitiseSettings({
		controllers: [
			{
				id: 'dji:x',
				kind: 'dji',
				name: 'DJI RC Pro',
				axes: {},
				buttons: { fiveDown: { type: 'gain', direction: -1 } },
			},
		],
	} as never)
	assert.deepEqual(settings.controllers[0].buttons.fiveDown, { type: 'gain', direction: -1 })
})

test('saved layouts: kept with their tuning, unknown kinds and empty ones dropped', () => {
	const s = sanitiseSettings({
		savedLayouts: [
			{ id: 'x', name: ' Mine ', kind: 'dji', axes: { rightX: { action: 'pan', curve: 2.5, maxSpeed: 0.4 } } },
			{ id: 'y', name: 'Odd', kind: 'joystick', axes: { x: { action: 'pan' } } },
			{ id: 'z', name: 'Empty', kind: 'gamepad', axes: {} },
		],
	} as never)
	assert.equal(s.savedLayouts.length, 1)
	assert.equal(s.savedLayouts[0]!.name, 'Mine')
	assert.equal(s.savedLayouts[0]!.axes.rightX!.action, 'pan')
	assert.equal(s.savedLayouts[0]!.axes.rightX!.curve, 2.5)
})

test('update check: yy.m.N versions compare number by number', async () => {
	const { newer, notesHtml } = await import('../src/main/versions.js')
	assert.equal(newer('26.12.2', '26.12.1'), true)
	assert.equal(newer('26.12.10', '26.12.9'), true)
	assert.equal(newer('26.12.1', '1.1.0'), true)
	assert.equal(newer('26.12.1', '26.12.1'), false)
	assert.equal(notesHtml('Ett\n\n<b>Två</b>\n'), '<ul><li>Ett</li><li>&lt;b&gt;Två&lt;/b&gt;</li></ul>')
})

test('the DJI left wheel, once called wheel, keeps its job and tuning under its new name', () => {
	const m = sanitiseMapping({ wheel: { action: 'zoom', curve: 2.5 }, rightWheel: { action: 'focus' } })
	assert.equal(m.leftWheel!.action, 'zoom')
	assert.equal(m.leftWheel!.curve, 2.5)
	assert.equal(m.wheel, undefined)
})
