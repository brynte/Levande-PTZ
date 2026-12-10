/**
 * Everything the app writes to the console also goes to a log file, so what happened at a gig can
 * be read afterwards. The file rolls over at LOG_MAX_BYTES and LOG_KEEP old ones are kept.
 */
import { appendFileSync, existsSync, mkdirSync, renameSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { format } from 'node:util'

export const LOG_NAME = 'levande-ptz.log'
const LOG_MAX_BYTES = 2 * 1024 * 1024
const LOG_KEEP = 3

/** The log's file names, newest first: levande-ptz.log, levande-ptz.1.log … */
export function logFiles(directory: string): string[] {
	const files = [path.join(directory, LOG_NAME)]
	for (let i = 1; i <= LOG_KEEP; i++) files.push(path.join(directory, LOG_NAME.replace('.log', `.${i}.log`)))
	return files.filter((f) => existsSync(f))
}

function rotate(directory: string): void {
	const name = (i: number) => path.join(directory, i === 0 ? LOG_NAME : LOG_NAME.replace('.log', `.${i}.log`))
	rmSync(name(LOG_KEEP), { force: true })
	for (let i = LOG_KEEP - 1; i >= 0; i--) if (existsSync(name(i))) renameSync(name(i), name(i + 1))
}

/** A line as it goes into the file: local time, level, the message */
export function logLine(level: string, args: unknown[], now = new Date()): string {
	const pad = (n: number, w = 2) => String(n).padStart(w, '0')
	const stamp =
		`${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ` +
		`${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}.${pad(now.getMilliseconds(), 3)}`
	return `${stamp} ${level.padEnd(5)} ${format(...args)}\n`
}

/** Copy console output into the log file from now on; also logs crashes that would otherwise vanish */
export function startLogFile(directory: string, version: string): void {
	mkdirSync(directory, { recursive: true })
	const file = path.join(directory, LOG_NAME)
	let written = existsSync(file) ? statSync(file).size : 0

	const write = (level: string, args: unknown[]) => {
		try {
			const line = logLine(level, args)
			if (written + line.length > LOG_MAX_BYTES) {
				rotate(directory)
				written = 0
			}
			appendFileSync(file, line)
			written += line.length
		} catch {
			// A full or read-only disk must never take the cameras down with it
		}
	}

	for (const level of ['log', 'info', 'warn', 'error'] as const) {
		const original = console[level].bind(console)
		console[level] = (...args: unknown[]) => {
			original(...args)
			write(level, args)
		}
	}
	process.on('uncaughtException', (error) => console.error('Uncaught exception:', error))
	process.on('unhandledRejection', (reason) => console.error('Unhandled rejection:', reason))
	console.info(
		`Levande PTZ ${version} started (${process.platform} ${process.arch}, Electron ${process.versions.electron})`,
	)
}
