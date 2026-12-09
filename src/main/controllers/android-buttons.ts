/**
 * The buttons of a DJI controller that runs Android, such as the RC Pro. They never reach its USB
 * bulk link (only the sticks and wheels do), but Android sees some of them as a game controller,
 * "DJI embedded joystick", which `adb shell getevent` reads over the same cable.
 *
 * Needs adb on the Mac and USB debugging allowed on the controller. Without them the sticks still
 * work, only the buttons stay quiet. Buttons report only while the controller's screen is on.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { ControlDescriptor } from './types.js'

/** The device Android lists the controller's own buttons under */
export const JOYSTICK_NAME = 'DJI embedded joystick'

/**
 * The buttons that reach Android, recorded one at a time on an RC Pro (RM510). C1, C2, pause,
 * return-to-home, the flight-mode switch and a half-pressed shutter never do: DJI keeps them.
 */
export const RC_PRO_BUTTONS: ControlDescriptor[] = [
	{ id: 'record', label: 'Record button' },
	{ id: 'shutter', label: 'Shutter button (full press)' },
	{ id: 'fiveUp', label: '5D button up' },
	{ id: 'fiveDown', label: '5D button down' },
	{ id: 'fiveLeft', label: '5D button left' },
	{ id: 'fiveRight', label: '5D button right' },
	{ id: 'fivePress', label: '5D button pressed in' },
	{ id: 'rightButton', label: 'Small button right of the right stick' },
	{ id: 'leftButton', label: "Small button left of the left stick (also Android's Back)" },
]

const KEYS: Record<string, string> = {
	BTN_TL: 'record',
	BTN_TR: 'shutter',
	BTN_THUMBL: 'fivePress',
	BTN_GAMEPAD: 'rightButton',
	BTN_A: 'rightButton',
	BTN_SOUTH: 'rightButton',
	KEY_BACK: 'leftButton',
}

/** Each hat axis is two buttons, by the Linux convention: -1 is up or left */
const HATS: Record<string, [negative: string, positive: string]> = {
	ABS_HAT0X: ['fiveLeft', 'fiveRight'],
	ABS_HAT0Y: ['fiveUp', 'fiveDown'],
}

/**
 * Reads `getevent -l` output line by line. Lines from devices other than the DJI joystick are
 * ignored; the device list getevent prints first says which path that is.
 */
export class GeteventParser {
	readonly buttons: Record<string, boolean> = Object.fromEntries(RC_PRO_BUTTONS.map((b) => [b.id, false]))
	#lastPath: string | undefined
	#joystick: string | undefined

	/** Returns true when a button changed */
	line(raw: string): boolean {
		const line = raw.trim()
		const added = /^add device \d+: (\S+)/.exec(line)
		if (added) {
			this.#lastPath = added[1]
			return false
		}
		const name = /^name:\s+"(.*)"/.exec(line)
		if (name) {
			if (name[1] === JOYSTICK_NAME) this.#joystick = this.#lastPath
			return false
		}

		// "[ 4495.849335] /dev/input/event8: EV_KEY BTN_TL DOWN", the time only with -t
		const event = /(\/dev\/input\/\S+):\s+(EV_\w+)\s+(\w+)\s+(\S+)/.exec(line)
		if (!event || event[1] !== this.#joystick) return false
		const [, , type, code, value] = event
		if (type === 'EV_KEY') {
			const button = KEYS[code]
			if (!button || (value !== 'DOWN' && value !== 'UP')) return false
			return this.#set(button, value === 'DOWN')
		}
		if (type === 'EV_ABS' && HATS[code]) {
			const n = parseInt(value, 16) | 0
			const [negative, positive] = HATS[code]
			const a = this.#set(negative, n < 0)
			const b = this.#set(positive, n > 0)
			return a || b
		}
		return false
	}

	#set(button: string, down: boolean): boolean {
		if (this.buttons[button] === down) return false
		this.buttons[button] = down
		return true
	}
}

const ADB_PLACES = [
	'/opt/homebrew/bin/adb',
	'/usr/local/bin/adb',
	join(homedir(), 'Library/Android/sdk/platform-tools/adb'),
]

/** Where adb is: the usual places, else whatever PATH finds */
export function findAdb(): string {
	return ADB_PLACES.find((p) => existsSync(p)) ?? 'adb'
}

/** After adb ends, e.g. a controller still asking to allow USB debugging, try again this much later */
const RESTART_DELAY = 3000

interface AndroidButtonsEvents {
	change: [buttons: Record<string, boolean>]
}

/** Follows one controller's buttons, by its USB serial number, until stopped */
export class AndroidButtons extends EventEmitter<AndroidButtonsEvents> {
	readonly #serial: string
	#child: ChildProcess | undefined
	#restart: ReturnType<typeof setTimeout> | undefined
	#stopped = false

	constructor(serial: string) {
		super()
		this.#serial = serial
	}

	start(): void {
		this.#stopped = false
		this.#run()
	}

	stop(): void {
		this.#stopped = true
		clearTimeout(this.#restart)
		this.#child?.kill()
		this.#child = undefined
	}

	#run(): void {
		if (this.#stopped) return
		const parser = new GeteventParser()
		// -tt gives getevent a terminal, so each event comes through at once instead of a pipe's worth later
		const child = spawn(findAdb(), ['-s', this.#serial, 'shell', '-tt', 'getevent', '-l'], {
			stdio: ['ignore', 'pipe', 'ignore'],
		})
		this.#child = child
		let pending = ''
		child.stdout?.on('data', (chunk: Buffer) => {
			pending += chunk.toString('latin1')
			const lines = pending.split('\n')
			pending = lines.pop() ?? ''
			let changed = false
			for (const line of lines) changed = parser.line(line) || changed
			if (changed) this.emit('change', { ...parser.buttons })
		})
		const ended = () => {
			if (this.#child !== child) return
			this.#child = undefined
			// Let go of anything held, so a button down when adb dropped doesn't stay down
			if (Object.values(parser.buttons).some(Boolean))
				this.emit('change', Object.fromEntries(Object.keys(parser.buttons).map((b) => [b, false])))
			if (!this.#stopped) this.#restart = setTimeout(() => this.#run(), RESTART_DELAY)
		}
		child.on('exit', ended)
		child.on('error', ended)
	}
}
