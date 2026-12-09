import type { ControllerState } from '../engine.js'
import type { Settings } from '../settings.js'

/**
 * What the viewer page shows over the picture: the camera each connected DJI controller is
 * pointed at, since the page is meant for the screen of a DJI RC Pro. Empty without one.
 */
export function viewerLabel(settings: Settings, controllers: Record<string, ControllerState>): string {
	const names = new Set<string>()
	for (const { info } of Object.values(controllers)) {
		if (info.kind !== 'dji') continue
		const cameraId = settings.controllers.find((c) => c.id === info.id)?.cameraId
		const camera = cameraId ? settings.cameras.find((c) => c.id === cameraId) : undefined
		names.add(camera ? camera.name : 'No camera')
	}
	return [...names].join(' · ')
}
