/**
 * Puts the switcher's tally on the cameras: a camera whose ATEM input is on program gets its tally
 * lamp on, every other camera with an input chosen gets it off. Each protocol has its own tally
 * command (VISCA, Panasonic and Canon; see TALLY_PROTOCOLS), sent when it changes and again now
 * and then, since over UDP a lost message would leave a lamp wrong.
 */
import type { Settings } from '../settings.js'
import type { AtemStatus } from './atem.js'

/** The protocols whose cameras get a tally command */
export const TALLY_PROTOCOLS = ['visca', 'panasonic', 'canon']

/** Whether each camera with an input chosen should be lit, by camera id */
export function wantedTally(
	settings: Pick<Settings, 'tally' | 'cameras'>,
	status: Pick<AtemStatus, 'connected' | 'tally'>,
	hasTally: (kind: string) => boolean,
): Map<string, boolean> {
	const wanted = new Map<string, boolean>()
	for (const camera of settings.cameras) {
		const input = settings.tally.inputs[camera.id]
		if (!input || !hasTally(camera.kind)) continue
		// Lost the switcher: dark, rather than red on a camera that may no longer be on air
		wanted.set(camera.id, status.connected && status.tally.program.includes(input))
	}
	return wanted
}

/** Cameras on program: any camera with an ATEM input, whether or not it has a tally lamp */
export function onAirCameras(
	settings: Pick<Settings, 'tally' | 'cameras'>,
	status: Pick<AtemStatus, 'connected' | 'tally'>,
): string[] {
	if (!status.connected) return []
	return settings.cameras
		.filter((c) => {
			const input = settings.tally.inputs[c.id]
			return !!input && status.tally.program.includes(input)
		})
		.map((c) => c.id)
}

export class TallyDriver {
	/** What each camera was last told */
	readonly #told = new Map<string, boolean>()

	constructor(private readonly send: (cameraId: string, on: boolean) => void) {}

	/** Tell the cameras whose tally changed; `all` tells every one again */
	update(wanted: Map<string, boolean>, all = false): void {
		for (const [cameraId, on] of wanted) {
			if (all || this.#told.get(cameraId) !== on) this.send(cameraId, on)
			this.#told.set(cameraId, on)
		}
		// A camera no longer given an input is put out once, then left alone
		for (const [cameraId, on] of this.#told) {
			if (wanted.has(cameraId)) continue
			if (on) this.send(cameraId, false)
			this.#told.delete(cameraId)
		}
	}
}

/**
 * Keeps an ATEM aux output on one source: sent when the wanted source changes or the switcher
 * connects again, and resent until the switcher reports it. Once it has, a change made on the
 * switcher itself is left alone until the wanted source changes.
 */
export class AuxFollower {
	#wanted = ''
	#confirmed = false

	constructor(private readonly set: (aux: number, source: number) => void) {}

	/** `aux` 1-based, 0 for none; `source` undefined for none; `current` the switcher's aux sources */
	update(aux: number, source: number | undefined, connected: boolean, current: number[], retry = false): void {
		if (!aux || !source || !connected) {
			this.#wanted = ''
			return
		}
		const wanted = `${aux}:${source}`
		const there = current[aux - 1] === source
		if (wanted !== this.#wanted) {
			this.#wanted = wanted
			this.#confirmed = there
			if (!there) this.set(aux - 1, source)
		} else if (there) this.#confirmed = true
		else if (retry && !this.#confirmed) this.set(aux - 1, source)
	}
}
