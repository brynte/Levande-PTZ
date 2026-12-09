/**
 * The camera side of Canon's XC protocol, for a Canon remote controller (RC-IP100) that takes PTZ
 * Pilot for one of its cameras: HTTP GETs under `/-wvhttp-01-/`.
 *
 * Canon's camera-side documentation isn't public, so this answers what Levande PTZ's own XC client
 * sends (see ../canon/xc.ts) and the obvious neighbours. Everything a controller sends is logged
 * by the panel server, so what is missing shows up there.
 */
import type { PanelAnswer } from './aw.js'

/** Pan and tilt speeds in hundredths of a degree a second; a CR-N300's top speed */
const MAX_PAN_TILT_SPEED = 10000
const MAX_ZOOM_SPEED = 127

export const XC_MODEL = 'CR-N300'

export interface XcState {
	panSpeed: number
	tiltSpeed: number
	zoomSpeed: number
	/** 0-2 */
	focusSpeed: number
	preset: number
	autoFocus: boolean
}

export const newXcState = (): XcState => ({
	panSpeed: MAX_PAN_TILT_SPEED / 2,
	tiltSpeed: MAX_PAN_TILT_SPEED / 2,
	zoomSpeed: 64,
	focusSpeed: 1,
	preset: 1,
	autoFocus: true,
})

const number = (value: string | null) => (value === null ? undefined : Number(value))

/** Answer a request for `path` (under /-wvhttp-01-/) with these parameters */
export function answerXc(path: string, params: URLSearchParams, state: XcState): PanelAnswer {
	if (path === 'info.cgi') return { reply: xcInfo(params, state) }
	if (path === 'preset/set') {
		const p = number(params.get('p'))
		if (!p || !Number.isInteger(p) || p < 1 || p > 100) return { reply: 'preset number out of range', status: 400 }
		state.preset = p
		return { reply: '', command: { type: 'presetSet', preset: p - 1 } }
	}
	if (path !== 'control.cgi') return { reply: 'not supported', status: 404 }

	const answer: PanelAnswer = { reply: '' }
	const motion: NonNullable<PanelAnswer['motion']> = {}

	const speed = (key: string) => number(params.get(key))
	const panSpeed = speed('pan.speed.dir') ?? speed('pan.speed')
	if (panSpeed !== undefined) state.panSpeed = panSpeed
	const tiltSpeed = speed('tilt.speed.dir') ?? speed('tilt.speed')
	if (tiltSpeed !== undefined) state.tiltSpeed = tiltSpeed
	const zoomSpeed = speed('zoom.speed.dir') ?? speed('zoom.speed')
	if (zoomSpeed !== undefined) state.zoomSpeed = zoomSpeed
	const focusSpeed = speed('focus.speed')
	if (focusSpeed !== undefined) state.focusSpeed = focusSpeed

	const pan = params.get('pan')
	const tilt = params.get('tilt')
	// pan=0&tilt=0 is the home position; other absolute positions aren't passed on
	if (pan === '0' && tilt === '0') answer.command = { type: 'home' }
	else {
		const fraction = (s: number) => Math.min(Math.max(s / MAX_PAN_TILT_SPEED, 0.01), 1)
		if (pan === 'left' || pan === 'right') motion.pan = (pan === 'right' ? 1 : -1) * fraction(state.panSpeed)
		else if (pan === 'stop') motion.pan = 0
		if (tilt === 'up' || tilt === 'down') motion.tilt = (tilt === 'up' ? 1 : -1) * fraction(state.tiltSpeed)
		else if (tilt === 'stop') motion.tilt = 0
	}

	const zoom = params.get('zoom')
	const zoomFraction = (Math.min(Math.max(state.zoomSpeed, 0), MAX_ZOOM_SPEED) + 1) / (MAX_ZOOM_SPEED + 1)
	if (zoom === 'tele' || zoom === 'wide') motion.zoom = (zoom === 'tele' ? 1 : -1) * zoomFraction
	else if (zoom === 'stop') motion.zoom = 0

	const focusAction = params.get('focus.action')
	const focusFraction = (Math.min(Math.max(state.focusSpeed, 0), 2) + 1) / 3
	if (focusAction === 'far' || focusAction === 'near') motion.focus = (focusAction === 'far' ? 1 : -1) * focusFraction
	else if (focusAction === 'stop') motion.focus = 0

	const focus = params.get('focus')
	if (focus === 'auto' || focus === 'manual') {
		state.autoFocus = focus === 'auto'
		answer.command = { type: 'autoFocus', enabled: state.autoFocus }
	}
	if (params.get('c.1.focus.action') === 'one_shot') answer.command = { type: 'onePushFocus' }

	const p = number(params.get('p'))
	if (p !== undefined) {
		if (!Number.isInteger(p) || p < 1 || p > 100) return { reply: 'preset number out of range', status: 400 }
		state.preset = p
		answer.command = { type: 'presetRecall', preset: p - 1 }
	}

	if (Object.keys(motion).length) answer.motion = motion
	return answer
}

/** info.cgi: `key:=value` lines, for the items asked for (`item=a,b`) or all Levande PTZ knows */
function xcInfo(params: URLSearchParams, state: XcState): string {
	const items: Record<string, string> = {
		'c.1.type': XC_MODEL,
		'c.1.focus': state.autoFocus ? 'auto' : 'manual',
		p: String(state.preset),
		'pan.speed.dir': String(state.panSpeed),
		'tilt.speed.dir': String(state.tiltSpeed),
		'zoom.speed.dir': String(state.zoomSpeed),
		'focus.speed': String(state.focusSpeed),
	}
	const asked = params
		.getAll('item')
		.flatMap((i) => i.split(','))
		.filter(Boolean)
	const keys = asked.length ? asked.filter((k) => k in items) : Object.keys(items)
	return keys.map((k) => `${k}:=${items[k]}\n`).join('')
}
