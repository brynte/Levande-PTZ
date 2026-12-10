/**
 * Picture from a capture card (Cam Link 4K and the like) to a controller with a screen: a hidden
 * window captures and encodes H.264 with WebCodecs, hardware-accelerated, and the RTSP server
 * hands it to players.
 *
 * The capture runs in a window of its own so it carries on while the main window is closed.
 */
import type { ViewerTally } from './label.js'
import { app, BrowserWindow, ipcMain, systemPreferences, type IpcMainEvent, type IpcMainInvokeEvent } from 'electron'
import { EventEmitter } from 'node:events'
import path from 'node:path'
import type { VideoSettings } from '../settings.js'
import { RtspServer, type RtspStatus } from './rtsp.js'

export type CaptureState = 'off' | 'starting' | 'running' | 'error'

/** What the capture window reports about itself */
export interface CaptureReport {
	state: CaptureState
	/** The capture device in use */
	device?: string
	width?: number
	height?: number
	/** Frames encoded per second, measured */
	fps?: number
	/** While browsers take JPEG: milliseconds from a frame's arrival to its JPEG going out, on average */
	jpegMs?: number
	error?: string
	/** Capture devices the system offers, by name */
	devices?: string[]
}

export interface VideoStatus {
	capture: CaptureReport
	server: RtspStatus
}

export interface VideoEvents {
	status: [VideoStatus]
}

const RESTART_DELAY = 2000

export class VideoService extends EventEmitter<VideoEvents> {
	readonly #server = new RtspServer({
		html: path.join(app.getAppPath(), 'src/renderer/viewer.html'),
		script: path.join(app.getAppPath(), 'dist/renderer/viewer.js'),
	})
	#window: BrowserWindow | undefined
	#settings: VideoSettings | undefined
	#capture: CaptureReport = { state: 'off' }
	#restart: ReturnType<typeof setTimeout> | undefined
	#stopped = false
	/** Waiting for a still from the capture, e.g. for a preset's image */
	#stillWaiters: ((jpeg: Buffer | undefined) => void)[] = []

	/** What browser viewers show over the picture, such as the camera a controller is on */
	setLabel(label: string, tally: ViewerTally = ''): void {
		this.#server.setLabel(label, tally)
	}

	constructor() {
		super()
		this.#server.on('status', () => this.#emit())
		this.#server.on('keyframe', () => this.#toWindow('video:keyframe'))
		this.#server.on('jpeg', (wanted) => this.#toWindow('video:jpeg', wanted))

		const fromCapture = (event: IpcMainEvent | IpcMainInvokeEvent) =>
			!!this.#window && event.sender === this.#window.webContents
		ipcMain.on('video:frame', (event, data: Uint8Array, timestamp: number) => {
			if (fromCapture(event)) this.#server.push(data, timestamp)
		})
		ipcMain.on('video:report', (event, report: CaptureReport) => {
			if (!fromCapture(event)) return
			this.#capture = { ...report, devices: report.devices ?? this.#capture.devices }
			this.#emit()
		})
		ipcMain.handle('video:config', (event) => (fromCapture(event) ? this.#settings : undefined))
		ipcMain.on('video:jpeg-frame', (event, image: Uint8Array) => {
			if (!fromCapture(event)) return
			if (this.#stillWaiters.length) {
				const waiters = this.#stillWaiters
				this.#stillWaiters = []
				for (const resolve of waiters) resolve(Buffer.from(image))
				if (!this.#server.jpegWanted) this.#toWindow('video:jpeg', false)
			}
			this.#server.pushJpeg(image)
		})
		ipcMain.handle('video:jpeg-wanted', (event) => fromCapture(event) && this.#server.jpegWanted)
	}

	get status(): VideoStatus {
		return { capture: this.#capture, server: this.#server.status }
	}

	/** A still of what the capture card shows now, as JPEG; undefined when it isn't capturing */
	still(timeout = 2000): Promise<Buffer | undefined> {
		if (!this.#window || this.#capture.state !== 'running') return Promise.resolve(undefined)
		return new Promise((resolve) => {
			const timer = setTimeout(() => {
				this.#stillWaiters = this.#stillWaiters.filter((w) => w !== done)
				if (!this.#stillWaiters.length && !this.#server.jpegWanted) this.#toWindow('video:jpeg', false)
				resolve(undefined)
			}, timeout)
			const done = (jpeg: Buffer | undefined) => {
				clearTimeout(timer)
				resolve(jpeg)
			}
			this.#stillWaiters.push(done)
			this.#toWindow('video:jpeg', true)
		})
	}

	/** Start, stop or reconfigure to match the settings */
	async apply(video: VideoSettings): Promise<void> {
		const previous = this.#settings
		this.#settings = video
		if (this.#stopped) return

		if (!video.enabled) {
			this.#closeWindow()
			if (this.#server.status.listening || this.#server.status.error) await this.#server.stop()
			this.#capture = { state: 'off', devices: this.#capture.devices }
			this.#emit()
			return
		}

		this.#server.setNetwork(video.network)
		if (!this.#server.status.listening || previous?.port !== video.port) await this.#server.start(video.port)

		if (!(await this.#cameraAllowed())) {
			this.#capture = {
				state: 'error',
				error: `Camera access is off: allow ${
					// Run from source the permission belongs to Electron, or to whatever launched it
					app.isPackaged ? 'Levande PTZ' : 'Electron (or the terminal or app you started it from)'
				} under Privacy & Security → Camera, then turn video on again`,
			}
			this.#emit()
			return
		}

		// Only what the capture window uses: port and network are the server's
		const changed =
			JSON.stringify({ ...previous, port: 0, network: '' }) !== JSON.stringify({ ...video, port: 0, network: '' })
		if (!this.#window) this.#openWindow()
		else if (changed) this.#toWindow('video:config', video)
	}

	async stop(): Promise<void> {
		this.#stopped = true
		this.#closeWindow()
		await this.#server.stop()
	}

	async #cameraAllowed(): Promise<boolean> {
		if (process.platform !== 'darwin') return true
		const status = systemPreferences.getMediaAccessStatus('camera')
		if (status === 'granted') return true
		if (status === 'denied' || status === 'restricted') return false
		return systemPreferences.askForMediaAccess('camera')
	}

	#openWindow(): void {
		clearTimeout(this.#restart)
		const window = new BrowserWindow({
			show: false,
			width: 320,
			height: 180,
			webPreferences: {
				preload: path.join(__dirname, '../../preload/video-preload.js'),
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				// Hidden all the time, and it must keep capturing at full rate
				backgroundThrottling: false,
			},
		})
		this.#window = window
		this.#capture = { state: 'starting', devices: this.#capture.devices }
		this.#emit()

		window.webContents.on('console-message', (event) => {
			if (event.level === 'warning' || event.level === 'error') console.error(`[video] ${event.message}`)
		})
		window.webContents.on('render-process-gone', () => {
			if (this.#window !== window) return
			this.#window = undefined
			this.#capture = { state: 'error', error: 'The capture stopped unexpectedly; restarting' }
			this.#emit()
			this.#restart = setTimeout(() => {
				if (this.#settings?.enabled && !this.#stopped) this.#openWindow()
			}, RESTART_DELAY)
		})
		void window.loadFile(path.join(app.getAppPath(), 'src/renderer/video.html'))
	}

	#closeWindow(): void {
		clearTimeout(this.#restart)
		const window = this.#window
		this.#window = undefined
		if (window && !window.isDestroyed()) window.destroy()
	}

	#toWindow(channel: string, payload?: unknown): void {
		if (this.#window && !this.#window.isDestroyed()) this.#window.webContents.send(channel, payload)
	}

	#emit(): void {
		this.emit('status', this.status)
	}
}
