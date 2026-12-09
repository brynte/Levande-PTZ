import { contextBridge, ipcRenderer } from 'electron'

/** The capture window's way to the main process: settings in, encoded frames and reports out */
const video = {
	config: () => ipcRenderer.invoke('video:config'),
	onConfig: (listener: (config: unknown) => void) =>
		ipcRenderer.on('video:config', (_event, config) => listener(config)),
	onKeyframe: (listener: () => void) => ipcRenderer.on('video:keyframe', () => listener()),
	/** One encoded frame, Annex B, timestamp in microseconds */
	frame: (data: Uint8Array, timestamp: number) => ipcRenderer.send('video:frame', data, timestamp),
	report: (report: unknown) => ipcRenderer.send('video:report', report),
	/** Whether browser viewers want JPEG frames, now and as it changes */
	jpegWanted: (): Promise<boolean> => ipcRenderer.invoke('video:jpeg-wanted'),
	onJpeg: (listener: (wanted: boolean) => void) => ipcRenderer.on('video:jpeg', (_event, wanted) => listener(wanted)),
	jpeg: (image: Uint8Array) => ipcRenderer.send('video:jpeg-frame', image),
}

contextBridge.exposeInMainWorld('video', video)

export type VideoBridge = typeof video
