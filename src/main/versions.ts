/** Comparing published versions and showing their notes, for the update check (updater.ts) */

/** yy.m.N versions (and older x.y.z ones) compared number by number */
export function newer(version: string, than: string): boolean {
	const a = version.split('.').map(Number)
	const b = than.split('.').map(Number)
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0)
		if (d) return d > 0
	}
	return false
}

/** The published notes, plain text with a line per change, as a list */
export function notesHtml(text: string): string {
	const esc = (t: string) =>
		t.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!)
	const lines = text
		.split('\n')
		.map((l) => l.trim())
		.filter(Boolean)
	return lines.length ? `<ul>${lines.map((l) => `<li>${esc(l)}</li>`).join('')}</ul>` : ''
}
