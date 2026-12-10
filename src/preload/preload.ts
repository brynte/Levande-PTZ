import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'

/** Channels reached through `call`, for the newer features */
const CALLS = [
	'support:diagnose',
	'support:openLocalNetwork',
	'support:openLogs',
	'support:report',
	'settings:export',
	'settings:import',
	'settings:backups',
	'settings:restore',
	'onair:save',
	'camera:lock',
	'scene:save',
	'scene:remove',
	'scene:recall',
	'preset:images',
	'snapshot:get',
	'picture:save',
	'discover:all',
	'profile:list',
	'profile:save',
	'profile:load',
	'profile:remove',
	'network:check',
	'ui:save',
	'remote:url',
] as const
export type Call = (typeof CALLS)[number]

/** The only surface the renderer gets onto the main process */
const api = {
	call: (channel: Call, ...args: unknown[]) => {
		if (!(CALLS as readonly string[]).includes(channel)) return Promise.reject(new Error(`Unknown call ${channel}`))
		return ipcRenderer.invoke(channel, ...args)
	},

	init: () => ipcRenderer.invoke('init'),

	addCamera: (partial: unknown) => ipcRenderer.invoke('camera:add', partial),
	saveCamera: (camera: unknown) => ipcRenderer.invoke('camera:save', camera),
	removeCamera: (id: string) => ipcRenderer.invoke('camera:remove', id),
	selectCamera: (id: string) => ipcRenderer.invoke('camera:select', id),
	cameraAction: (action: unknown) => ipcRenderer.invoke('camera:action', action),
	openVisca: (cameraId?: string) => ipcRenderer.invoke('visca:open', cameraId),
	viscaCatalogue: () => ipcRenderer.invoke('visca:catalogue'),
	viscaRead: (cameraId: string) => ipcRenderer.invoke('visca:read', cameraId),
	viscaSend: (cameraId: string, controlId: string, arg: number, step?: boolean) =>
		ipcRenderer.invoke('visca:send', cameraId, controlId, arg, step),
	viscaRaw: (cameraId: string, text: string) => ipcRenderer.invoke('visca:raw', cameraId, text),
	moveCamera: (cameraId: string, fraction: unknown) => ipcRenderer.invoke('camera:move', cameraId, fraction),
	stopCamera: () => ipcRenderer.invoke('camera:stop'),
	listSerialPorts: () => ipcRenderer.invoke('serial:list'),
	discoverOnvif: () => ipcRenderer.invoke('onvif:discover'),

	setControllerCamera: (id: string, cameraId: string | null) => ipcRenderer.invoke('controller:camera', id, cameraId),
	assignAxis: (id: string, axis: string, action: string) =>
		ipcRenderer.invoke('controller:assignAxis', id, axis, action),
	tuneAxis: (id: string, axis: string, tuning: unknown) => ipcRenderer.invoke('controller:tuneAxis', id, axis, tuning),
	applyLayout: (id: string, layoutId: string) => ipcRenderer.invoke('controller:layout', id, layoutId),
	saveLayout: (id: string, name: string) => ipcRenderer.invoke('controller:saveLayout', id, name),
	deleteLayout: (layoutId: string) => ipcRenderer.invoke('controller:deleteLayout', layoutId),
	assignButton: (id: string, button: string, action: unknown) =>
		ipcRenderer.invoke('controller:button', id, button, action),
	forgetController: (id: string) => ipcRenderer.invoke('controller:forget', id),

	saveApi: (config: unknown) => ipcRenderer.invoke('api:save', config),
	saveVideo: (config: unknown) => ipcRenderer.invoke('video:save', config),
	setPanelAddress: (cameraId: string, address: string) => ipcRenderer.invoke('panels:address', cameraId, address),
	panelAddresses: () => ipcRenderer.invoke('panels:addresses'),
	newPanelAddress: (cameraId: string) => ipcRenderer.invoke('panels:newAddress', cameraId),
	removePanelAddress: (cameraId: string) => ipcRenderer.invoke('panels:removeAddress', cameraId),
	saveTally: (config: { atemHost?: string; aux?: number; follow?: string }) => ipcRenderer.invoke('tally:save', config),
	setTallyInput: (cameraId: string, input: number | null) => ipcRenderer.invoke('tally:input', cameraId, input),

	/** Fire-and-forget, many times a second */
	sendGamepads: (pads: unknown) => ipcRenderer.send('gamepads', pads),

	on: (
		channel:
			| 'state'
			| 'settings'
			| 'api-status'
			| 'video-status'
			| 'network-status'
			| 'camera-action'
			| 'visca-camera'
			| 'tally-status'
			| 'panel-status'
			| 'notice'
			| 'preset-image'
			| 'onair',
		listener: (payload: unknown) => void,
	) => {
		const wrapped = (_event: IpcRendererEvent, payload: unknown) => listener(payload)
		ipcRenderer.on(channel, wrapped)
		return () => ipcRenderer.off(channel, wrapped)
	},
}

contextBridge.exposeInMainWorld('api', api)

export type Api = typeof api
