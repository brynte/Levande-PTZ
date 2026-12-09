/**
 * New versions are published on Planen's Nedladdningar (scripts/publish-mac.sh): the DMG with the
 * version in a text file beside it, and what changed in another. Nothing installs by itself: a new
 * version opens a window saying what changed, and Download fetches the DMG in the browser, since
 * the app isn't signed with Apple and can't replace itself.
 */
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { newer, notesHtml } from './versions.js'

const DOWNLOADS = 'https://planen.levandevideo.se/download'
const DMG_URL = `${DOWNLOADS}/Levande-PTZ.dmg`
const VERSION_URL = `${DOWNLOADS}/levande-ptz-mac.txt`
const NOTES_URL = `${DOWNLOADS}/levande-ptz-notes.txt`
const RELEASES_URL = 'https://planen.levandevideo.se/'
/** Long enough for the app to settle and controllers to connect before the network is asked */
const FIRST_CHECK_DELAY = 10_000
const CHECK_INTERVAL = 6 * 60 * 60 * 1000

export interface ReleaseNote {
	version: string
	/** As GitHub renders the release's description */
	html: string
}

/** What the update window shows */
export type UpdateView =
	| { state: 'available'; version: string; current: string; notes: ReleaseNote[] }
	| { state: 'downloading'; version: string; current: string; notes: ReleaseNote[]; percent: number }
	| { state: 'ready'; version: string; current: string; notes: ReleaseNote[] }
	| { state: 'error'; version: string; current: string; notes: ReleaseNote[]; message: string }

export interface UpdaterHooks {
	/** Just before the app quits to install: anything keeping windows open has to let them close */
	beforeInstall(): void
}

/** The version the user said not to be told about again, kept apart from the settings */
class SkippedVersion {
	readonly #file = path.join(app.getPath('userData'), 'update.json')

	get(): string | undefined {
		try {
			const { skipped } = JSON.parse(readFileSync(this.#file, 'utf8')) as { skipped?: unknown }
			return typeof skipped === 'string' ? skipped : undefined
		} catch {
			return undefined
		}
	}

	set(version: string | undefined): void {
		try {
			writeFileSync(this.#file, JSON.stringify({ skipped: version }))
		} catch {
			// Worst case they're told about it again
		}
	}
}

export class Updater {
	readonly #skipped = new SkippedVersion()
	#view: UpdateView | undefined
	#window: BrowserWindow | undefined
	#timer: ReturnType<typeof setInterval> | undefined
	#checking = false

	// The app no longer installs over itself, so it never has to quit for an update
	constructor(_hooks: UpdaterHooks) {
		ipcMain.handle('update:view', () => this.#view)
		ipcMain.handle('update:download', () => this.#download())
		ipcMain.handle('update:later', () => this.#window?.close())
		ipcMain.handle('update:skip', () => {
			if (this.#view) this.#skipped.set(this.#view.version)
			this.#window?.close()
		})
		ipcMain.handle('update:restart', () => undefined)
		ipcMain.handle('update:releases', () => shell.openExternal(RELEASES_URL))
	}

	/** Check now and every few hours. Only a packaged app has anything to update. */
	start(): void {
		if (!app.isPackaged && !process.env.LEVANDE_PTZ_UPDATE_TEST) return
		setTimeout(() => void this.check(false), FIRST_CHECK_DELAY)
		this.#timer = setInterval(() => void this.check(false), CHECK_INTERVAL)
	}

	stop(): void {
		clearInterval(this.#timer)
	}

	/** `manual` for a check the user asked for: it says so when there's nothing new, and ignores a skip */
	async check(manual: boolean): Promise<void> {
		if (this.#view && this.#view.state !== 'error') {
			if (manual) this.#show(this.#view)
			return
		}
		if (this.#checking) return
		if (manual && !app.isPackaged && !process.env.LEVANDE_PTZ_UPDATE_TEST) {
			void this.#tell('Updates are only checked for in the installed app', 'This copy is running from source.')
			return
		}
		this.#checking = true
		const current = app.getVersion()
		try {
			const res = await fetch(VERSION_URL, { headers: { 'cache-control': 'no-cache' } })
			if (!res.ok) throw new Error(`Planen answered ${res.status}`)
			const version = (await res.text()).trim()
			if (!/^\d+(\.\d+)*$/.test(version)) throw new Error('No version published yet')
			if (!newer(version, current)) {
				if (manual) void this.#tell("You're up to date", `Levande PTZ ${current} is the newest version.`)
				return
			}
			if (!manual && this.#skipped.get() === version) return
			const notes = await fetch(NOTES_URL, { headers: { 'cache-control': 'no-cache' } })
				.then((r) => (r.ok ? r.text() : ''))
				.catch(() => '')
			const html = notesHtml(notes)
			this.#show({ state: 'available', version, current, notes: html ? [{ version, html }] : [] })
		} catch (err) {
			// A failed background check (offline, say) isn't worth interrupting anyone for
			if (manual) void this.#tell("Couldn't check for updates", (err as Error).message)
		} finally {
			this.#checking = false
		}
	}

	/** The DMG in the browser; install it by dragging the app to Program as the first time */
	#download(): void {
		if (!this.#view) return
		this.#skipped.set(undefined)
		void shell.openExternal(DMG_URL)
		this.#window?.close()
	}

	#show(view: UpdateView): void {
		this.#view = view
		if (this.#window && !this.#window.isDestroyed()) {
			this.#send()
			this.#window.show()
			return
		}
		const win = new BrowserWindow({
			width: 620,
			height: 640,
			minWidth: 480,
			minHeight: 420,
			title: 'Software Update',
			backgroundColor: '#15171a',
			show: false,
			fullscreenable: false,
			webPreferences: {
				preload: path.join(__dirname, '../preload/update-preload.js'),
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
			},
		})
		this.#window = win
		// Links in the notes open in the browser
		win.webContents.setWindowOpenHandler(({ url }) => {
			if (url.startsWith('https://')) void shell.openExternal(url)
			return { action: 'deny' }
		})
		win.webContents.on('will-navigate', (event) => event.preventDefault())
		win.once('ready-to-show', () => {
			if (process.platform === 'darwin') void app.dock?.show()
			win.show()
		})
		win.on('closed', () => {
			if (this.#window === win) this.#window = undefined
			// Back to living in the menu bar, if that's where the app was
			const visible = BrowserWindow.getAllWindows().some((w) => w !== win && w.isVisible())
			if (process.platform === 'darwin' && !visible) app.dock?.hide()
			// Turned down: forget it, so the next check can offer it again
			if (this.#view?.state === 'available' || this.#view?.state === 'error') this.#view = undefined
		})
		void win.loadFile(path.join(app.getAppPath(), 'src/renderer/update.html'))
	}

	#send(): void {
		if (this.#window && !this.#window.isDestroyed()) this.#window.webContents.send('update:view', this.#view)
	}

	async #tell(message: string, detail: string): Promise<void> {
		await dialog.showMessageBox({ type: 'info', message, detail })
	}
}
