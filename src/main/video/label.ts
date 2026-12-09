import type { ControllerState } from '../engine.js'
import type { Settings } from '../settings.js'
import type { AtemStatus } from '../tally/atem.js'

/** The tally of the camera the viewer page shows: on program or not */
export type ViewerTally = 'program' | ''

/** The camera each hardware panel last drove, by the panel's address */
export type PanelPicks = Record<string, string>

/**
 * What the viewer page shows over the picture: the camera each connected DJI controller is
 * pointed at, since the page is meant for the screen of a DJI RC Pro; without one, the camera
 * picked in the window. With the picture set to follow a hardware panel, that panel's camera.
 */
export function viewerLabel(
	settings: Settings,
	controllers: Record<string, ControllerState>,
	panels: PanelPicks = {},
): string {
	const names = new Set<string>()
	for (const cameraId of pictureCameras(settings, controllers, panels)) {
		const camera = cameraId ? settings.cameras.find((c) => c.id === cameraId) : undefined
		names.add(camera ? camera.name : 'No camera')
	}
	return [...names].join(' · ')
}

/**
 * The camera id each connected DJI controller is on (undefined for none). With none connected (the
 * page watched over Wi-Fi without the controller's cable in), the camera picked in the window.
 */
function djiCameras(settings: Settings, controllers: Record<string, ControllerState>): (string | undefined)[] {
	const dji = Object.values(controllers).filter(({ info }) => info.kind === 'dji')
	if (!dji.length) return settings.activeCameraId ? [settings.activeCameraId] : []
	return dji.map(({ info }) => settings.controllers.find((c) => c.id === info.id)?.cameraId)
}

/** The panel's camera when the picture follows a panel that has driven one, else the DJI controllers' */
function pictureCameras(
	settings: Settings,
	controllers: Record<string, ControllerState>,
	panels: PanelPicks,
): (string | undefined)[] {
	const panel = settings.tally.follow.startsWith('panel:') ? panels[settings.tally.follow.slice(6)] : undefined
	if (panel && settings.cameras.some((c) => c.id === panel)) return [panel]
	return djiCameras(settings, controllers)
}

/** The camera the picture is about: the followed panel's, else the first DJI controller's, else the window's */
export function viewerCamera(
	settings: Settings,
	controllers: Record<string, ControllerState>,
	panels: PanelPicks = {},
): string | undefined {
	return pictureCameras(settings, controllers, panels).find((id) => id !== undefined)
}

/** Program if the picture's camera has its ATEM input on program (preview isn't shown) */
export function viewerTally(
	settings: Settings,
	controllers: Record<string, ControllerState>,
	atem: Pick<AtemStatus, 'connected' | 'tally'>,
	panels: PanelPicks = {},
): ViewerTally {
	if (!atem.connected) return ''
	const cameraId = viewerCamera(settings, controllers, panels)
	const input = cameraId ? settings.tally.inputs[cameraId] : undefined
	return input && atem.tally.program.includes(input) ? 'program' : ''
}
