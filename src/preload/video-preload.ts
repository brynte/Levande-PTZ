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
}

contextBridge.exposeInMainWorld('video', video)

export type VideoBridge = typeof video
