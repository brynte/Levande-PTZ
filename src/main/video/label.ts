import type { ControllerState } from '../engine.js'
import type { Settings } from '../settings.js'
import type { AtemStatus } from '../tally/atem.js'

/** The tally of the camera the viewer page shows: on program or not */
export type ViewerTally = 'program' | ''

/**
 * What the viewer page shows over the picture: the camera each connected DJI controller is
 * pointed at, since the page is meant for the screen of a DJI RC Pro; without one, the camera
 * picked in the window.
 */
export function viewerLabel(settings: Settings, controllers: Record<string, ControllerState>): string {
	const names = new Set<string>()
	for (const cameraId of djiCameras(settings, controllers)) {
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

/** The camera the picture is about: the first DJI controller's, else the window's */
export function viewerCamera(settings: Settings, controllers: Record<string, ControllerState>): string | undefined {
	return djiCameras(settings, controllers).find((id) => id !== undefined)
}

/** Program if the picture's camera has its ATEM input on program (preview isn't shown) */
export function viewerTally(
	settings: Settings,
	controllers: Record<string, ControllerState>,
	atem: Pick<AtemStatus, 'connected' | 'tally'>,
): ViewerTally {
	if (!atem.connected) return ''
	const cameraId = viewerCamera(settings, controllers)
	const input = cameraId ? settings.tally.inputs[cameraId] : undefined
	return input && atem.tally.program.includes(input) ? 'program' : ''
}
