/** The camera's connection check, and Settings › Support and backup */
import type { Diagnosis } from '../main/support/diagnose.js'

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!

const SYMBOL: Record<string, string> = { ok: '✓', warn: '!', fail: '×', skip: '–' }

let shownFor = ''
let running = ''
/** When each camera was last checked by itself, so a camera that stays down isn't checked non-stop */
const autoCheckedAt = new Map<string, number>()
const AUTO_CHECK_EVERY = 20_000
const results = new Map<string, Diagnosis>()

let shownKey = ''

function show(cameraId: string): void {
	const d = results.get(cameraId)
	// The camera view redraws many times a second; only touch the list when something changed
	const key = `${cameraId}|${running}|${d?.at ?? ''}`
	if (key === shownKey) return
	shownKey = key
	const summary = $('#diagnosis-summary')
	const list = $('#diagnosis-checks')
	list.replaceChildren()
	$('#open-local-network').hidden = !d?.localNetworkBlocked
	if (running === cameraId) {
		summary.textContent = 'Checking…'
		summary.className = 'diagnosis-summary muted'
		return
	}
	if (!d) {
		summary.textContent = "Checks the network, macOS's permission, the port and whether the camera answers."
		summary.className = 'diagnosis-summary muted'
		return
	}
	const failed = d.checks.some((c) => c.state === 'fail')
	summary.textContent = d.summary
	summary.className = `diagnosis-summary ${failed ? 'bad' : 'good'}`
	for (const check of d.checks) {
		const li = document.createElement('li')
		li.className = `check ${check.state}`
		const mark = document.createElement('span')
		mark.className = 'mark'
		mark.textContent = SYMBOL[check.state]
		const step = document.createElement('strong')
		step.textContent = check.step
		const detail = document.createElement('span')
		detail.textContent = check.detail
		li.append(mark, step, detail)
		list.append(li)
	}
}

export async function runDiagnosis(cameraId: string): Promise<void> {
	running = cameraId
	show(cameraId)
	try {
		const d = (await window.api.call('support:diagnose', cameraId)) as Diagnosis | undefined
		if (d) results.set(cameraId, d)
	} finally {
		running = ''
		if (shownFor === cameraId) show(cameraId)
	}
}

/**
 * The camera view shows this camera; check it by itself when it doesn't answer, at most every 20 s.
 * A camera that answers again clears an old failed result.
 */
export function renderDiagnosis(cameraId: string, healthy: boolean): void {
	shownFor = cameraId
	const previous = results.get(cameraId)
	if (healthy && previous && previous.checks.some((c) => c.state === 'fail')) results.delete(cameraId)
	if (!healthy && running !== cameraId && Date.now() - (autoCheckedAt.get(cameraId) ?? 0) > AUTO_CHECK_EVERY) {
		autoCheckedAt.set(cameraId, Date.now())
		void runDiagnosis(cameraId)
	}
	show(cameraId)
}

async function refreshBackups(): Promise<void> {
	const names = (await window.api.call('settings:backups')) as string[]
	const select = $<HTMLSelectElement>('#backup-list')
	select.replaceChildren(
		...names.map((name) => {
			const o = document.createElement('option')
			o.value = name
			o.textContent = name
				.replace(/^settings-/, '')
				.replace(/\.json$/, '')
				.replace(/-(\d{13})$/, ' (before import)')
			return o
		}),
	)
	$<HTMLButtonElement>('#restore-backup').disabled = names.length === 0
}

function tell(text: string, bad = false): void {
	const p = $('#support-detail')
	p.textContent = text
	p.className = bad ? 'bad' : 'muted'
}

export function setupSupport(currentCamera: () => string | undefined): void {
	$('#diagnose').addEventListener('click', () => {
		const id = currentCamera()
		if (id) void runDiagnosis(id)
	})
	$('#open-local-network').addEventListener('click', () => void window.api.call('support:openLocalNetwork'))
	$('#open-logs').addEventListener('click', () => void window.api.call('support:openLogs'))
	$('#save-report').addEventListener('click', async () => {
		tell('Packing the report…')
		const r = (await window.api.call('support:report')) as { path?: string; error?: string }
		if (r.error) tell(`The report could not be saved: ${r.error}`, true)
		else tell(r.path ? `Saved as ${r.path}` : '')
	})
	$('#export-settings').addEventListener('click', async () => {
		const r = (await window.api.call('settings:export')) as { path?: string }
		tell(r.path ? `Exported to ${r.path}` : '')
	})
	$('#import-settings').addEventListener('click', async () => {
		const r = (await window.api.call('settings:import')) as { path?: string; error?: string }
		if (r.error) tell(r.error, true)
		else if (r.path) {
			tell(`Imported from ${r.path}. What was there before is kept as a backup.`)
			void refreshBackups()
		}
	})
	$('#restore-backup').addEventListener('click', async () => {
		const name = $<HTMLSelectElement>('#backup-list').value
		if (!name || !confirm(`Replace the settings with the backup ${name}?`)) return
		const r = (await window.api.call('settings:restore', name)) as { error?: string }
		tell(r.error ? r.error : `Restored ${name}.`, !!r.error)
	})
	void refreshBackups()
}
