/**
 * Profiles: everything about one place or production (Rådman, on location …) saved under a name
 * and loaded with one pick: cameras, their panel addresses, tally inputs, scenes, pictures, the
 * live settings, locks, and which camera each controller drives with its assignments.
 * App-wide things (API, video, language, saved layouts) stay as they are.
 */
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { sanitiseSettings, type Settings } from './settings.js'

/** The parts of the settings a profile carries */
export type ProfileData = Pick<
	Settings,
	'cameras' | 'panels' | 'tally' | 'scenes' | 'pictures' | 'onAir' | 'locked' | 'controllers' | 'activeCameraId'
>

export interface Profile {
	id: string
	name: string
	savedAt: number
	data: ProfileData
}

export interface ProfileInfo {
	id: string
	name: string
	savedAt: number
	cameras: number
}

export function profileData(settings: Settings): ProfileData {
	const s = structuredClone(settings)
	return {
		cameras: s.cameras,
		panels: s.panels,
		tally: s.tally,
		scenes: s.scenes,
		pictures: s.pictures,
		onAir: s.onAir,
		locked: s.locked,
		controllers: s.controllers,
		activeCameraId: s.activeCameraId,
	}
}

/** The settings with a profile's parts put in. Controllers the profile doesn't know keep theirs. */
export function withProfile(settings: Settings, data: ProfileData): Settings {
	const known = new Map(data.controllers.map((c) => [c.id, c]))
	const merged: Settings = {
		...structuredClone(settings),
		...structuredClone(data),
		// Keep every controller seen; those in the profile get its camera and assignments
		controllers: [
			...settings.controllers.map((c) => structuredClone(known.get(c.id) ?? c)),
			...data.controllers.filter((c) => !settings.controllers.some((x) => x.id === c.id)),
		],
	}
	return sanitiseSettings(merged)
}

export class Profiles {
	constructor(private readonly directory: string) {}

	#file(id: string): string {
		return path.join(this.directory, `${id.replace(/[^\w-]/g, '_')}.json`)
	}

	#all(): Profile[] {
		if (!existsSync(this.directory)) return []
		const out: Profile[] = []
		for (const file of readdirSync(this.directory)) {
			if (!file.endsWith('.json')) continue
			try {
				const p = JSON.parse(readFileSync(path.join(this.directory, file), 'utf8')) as Profile
				if (p && typeof p.id === 'string' && typeof p.name === 'string' && p.data) out.push(p)
			} catch {
				// A broken file is left alone
			}
		}
		return out.sort((a, b) => a.name.localeCompare(b.name, 'sv'))
	}

	list(): ProfileInfo[] {
		return this.#all().map((p) => ({
			id: p.id,
			name: p.name,
			savedAt: p.savedAt,
			cameras: p.data.cameras?.length ?? 0,
		}))
	}

	/** Save the current setup; the same name (case ignored) is replaced */
	save(name: string, settings: Settings): ProfileInfo[] {
		const label = String(name ?? '')
			.trim()
			.slice(0, 60)
		if (!label) throw new Error('Give the profile a name')
		const existing = this.#all().find((p) => p.name.toLowerCase() === label.toLowerCase())
		const profile: Profile = {
			id: existing?.id ?? randomUUID(),
			name: label,
			savedAt: Date.now(),
			data: profileData(settings),
		}
		mkdirSync(this.directory, { recursive: true })
		writeFileSync(this.#file(profile.id), JSON.stringify(profile, null, '\t'))
		return this.list()
	}

	/** The settings as they are with the profile loaded */
	apply(id: string, settings: Settings): Settings {
		const profile = this.#all().find((p) => p.id === id)
		if (!profile) throw new Error('No such profile')
		return withProfile(settings, profile.data)
	}

	remove(id: string): ProfileInfo[] {
		rmSync(this.#file(id), { force: true })
		return this.list()
	}

	/** Whether any saved profile has this camera, so its preset images must stay */
	usesCamera(cameraId: string): boolean {
		return this.#all().some((p) => p.data.cameras?.some((c) => c.id === cameraId))
	}
}
