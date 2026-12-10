/**
 * An error report: the logs, the settings with passwords left out, and a page about the computer,
 * the networks and every camera, packed into one zip to send on.
 */
import { execFile } from 'node:child_process'
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Settings } from '../settings.js'
import { logFiles } from './logfile.js'

const execFileAsync = promisify(execFile)

/** Settings fit to send: every password blanked */
export function withoutSecrets(settings: Settings): Settings {
	const copy = structuredClone(settings)
	for (const camera of copy.cameras) if (camera.password) camera.password = '(removed)'
	return copy
}

export interface ReportInput {
	target: string
	logDirectory: string
	settings: Settings
	/** Anything else worth knowing, as text: versions, networks, camera status */
	about: string
}

export async function writeReport({ target, logDirectory, settings, about }: ReportInput): Promise<void> {
	const folder = mkdtempSync(path.join(os.tmpdir(), 'levande-ptz-report-'))
	const inner = path.join(folder, 'Levande PTZ report')
	try {
		await execFileAsync('mkdir', ['-p', inner])
		for (const file of logFiles(logDirectory)) copyFileSync(file, path.join(inner, path.basename(file)))
		writeFileSync(path.join(inner, 'settings.json'), JSON.stringify(withoutSecrets(settings), null, '\t'))
		writeFileSync(path.join(inner, 'about.txt'), about)
		rmSync(target, { force: true })
		await execFileAsync('ditto', ['-c', '-k', '--keepParent', inner, target], { timeout: 30_000 })
	} finally {
		rmSync(folder, { recursive: true, force: true })
	}
}
