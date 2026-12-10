/**
 * Stills from the cameras: for preset images and the multiview. Cameras that serve a JPEG over
 * HTTP are asked directly; others (a Sony BRC-H800's IP card has no picture) fall back to the
 * capture card when it shows that camera.
 */
import http from 'node:http'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { digestHeader, parseChallenge } from './canon/xc.js'
import type { CameraConfig } from './visca/camera.js'

/** Where each kind of camera serves a still, when it has one */
const PICTURE_PATHS: Partial<Record<string, string>> = {
	panasonic: '/cgi-bin/camera?resolution=640',
	canon: '/-wvhttp-01-/image.cgi',
	hikvision: '/ISAPI/Streaming/channels/101/picture',
	hanwha: '/stw-cgi/video.cgi?msubmenu=snapshot&action=view',
	// Sony's network cameras (SRG-X, BRC-X400, FR7); the BRC-H800's IP card has none
	'sony-udp': '/oneshotimage.jpg',
}

/** The URL a camera's still comes from: the one set by hand, else its protocol's, else none */
export function pictureUrl(camera: CameraConfig, custom?: string): string | undefined {
	if (custom) return custom
	const p = PICTURE_PATHS[camera.kind]
	if (!p || !camera.host) return undefined
	return `http://${camera.host}${p}`
}

const MAX_BYTES = 8 * 1024 * 1024

function get(url: URL, headers: Record<string, string>, timeout: number) {
	return new Promise<{ status: number; type: string; auth: string; body: Buffer }>((resolve, reject) => {
		const request = http.get(url, { headers, timeout }, (response) => {
			const chunks: Buffer[] = []
			let size = 0
			response.on('data', (c: Buffer) => {
				size += c.length
				if (size > MAX_BYTES) request.destroy(new Error('The picture is too large'))
				else chunks.push(c)
			})
			response.on('end', () =>
				resolve({
					status: response.statusCode ?? 0,
					type: String(response.headers['content-type'] ?? ''),
					auth: String(response.headers['www-authenticate'] ?? ''),
					body: Buffer.concat(chunks),
				}),
			)
			response.on('error', reject)
		})
		request.on('timeout', () => request.destroy(new Error('The camera took too long to send a picture')))
		request.on('error', reject)
	})
}

/** Fetch a still as JPEG, logging in with Basic or Digest as the camera asks; throws a readable reason */
export async function fetchPicture(url: string, username = '', password = '', timeout = 3000): Promise<Buffer> {
	const target = new URL(url)
	if (target.protocol !== 'http:') throw new Error('Only http:// picture addresses are supported')
	const user = decodeURIComponent(target.username) || username
	const pass = decodeURIComponent(target.password) || password
	target.username = ''
	target.password = ''
	let response = await get(target, {}, timeout)
	if (response.status === 401 && user) {
		const challenge = parseChallenge(response.auth)
		const uri = target.pathname + target.search
		const authorization =
			challenge.scheme.toLowerCase() === 'digest'
				? digestHeader(challenge, user, pass, 'GET', uri, 1)
				: `Basic ${Buffer.from(`${user}:${pass}`).toString('base64')}`
		response = await get(target, { authorization }, timeout)
	}
	if (response.status === 401) throw new Error('The camera wants a user name and password for its picture')
	if (response.status !== 200) throw new Error(`The camera answered ${response.status} for its picture`)
	if (!response.type.startsWith('image/') && response.body[0] !== 0xff)
		throw new Error('The camera sent something other than a picture')
	return response.body
}

/** Preset images on disk: presets/<camera id>/<preset>.jpg */
export class PresetImages {
	constructor(private readonly directory: string) {}

	#folder(cameraId: string): string {
		// Ids are UUIDs; anything else must not climb out of the folder
		return path.join(this.directory, cameraId.replace(/[^\w-]/g, '_'))
	}

	save(cameraId: string, preset: number, jpeg: Buffer): void {
		const folder = this.#folder(cameraId)
		mkdirSync(folder, { recursive: true })
		writeFileSync(path.join(folder, `${preset}.jpg`), jpeg)
	}

	/** A camera's images as data URLs, by 0-based preset */
	list(cameraId: string): Record<number, string> {
		const folder = this.#folder(cameraId)
		const out: Record<number, string> = {}
		if (!existsSync(folder)) return out
		for (const file of readdirSync(folder)) {
			const m = /^(\d+)\.jpg$/.exec(file)
			if (m) out[Number(m[1])] = `data:image/jpeg;base64,${readFileSync(path.join(folder, file)).toString('base64')}`
		}
		return out
	}

	/** One image as JPEG bytes, for the phone page */
	read(cameraId: string, preset: number): Buffer | undefined {
		const file = path.join(this.#folder(cameraId), `${Math.round(preset)}.jpg`)
		return existsSync(file) ? readFileSync(file) : undefined
	}

	/** Forget a removed camera's images */
	remove(cameraId: string): void {
		rmSync(this.#folder(cameraId), { recursive: true, force: true })
	}
}
