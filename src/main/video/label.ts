import type { ControllerState } from '../engine.js'
import type { Settings } from '../settings.js'
import type { AtemStatus } from '../tally/atem.js'

/** The tally of the camera the viewer page shows: on program, on preview, or neither */
export type ViewerTally = 'program' | 'preview' | ''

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

/** Program if any of those cameras' ATEM input is on program, else preview if one is on preview */
export function viewerTally(
	settings: Settings,
	controllers: Record<string, ControllerState>,
	atem: Pick<AtemStatus, 'connected' | 'tally'>,
): ViewerTally {
	if (!atem.connected) return ''
	const inputs = djiCameras(settings, controllers)
		.map((id) => (id ? settings.tally.inputs[id] : undefined))
		.filter((input): input is number => !!input)
	if (inputs.some((i) => atem.tally.program.includes(i))) return 'program'
	if (inputs.some((i) => atem.tally.preview.includes(i))) return 'preview'
	return ''
}
