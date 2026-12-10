/**
 * Why a camera doesn't connect, step by step, in words: the network, macOS's permission, the port,
 * and whether the camera answers. Each step is a check with what it found; the first one that
 * fails is the likely cause, with what to do about it.
 */
import dgram from 'node:dgram'
import net from 'node:net'
import { execFile } from 'node:child_process'
import { listNetworks, networkFor, type NetworkInfo } from '../network.js'
import { DEFAULT_PORTS, KINDS, type TransportKind } from '../visca/transports.js'
import type { CameraConfig, CameraStatus } from '../visca/camera.js'

export type CheckState = 'ok' | 'warn' | 'fail' | 'skip'

export interface Check {
	/** Short name of the step, e.g. "Network" */
	step: string
	state: CheckState
	detail: string
}

export interface Diagnosis {
	cameraId: string
	at: number
	checks: Check[]
	/** The likely cause and what to do, or that all is well */
	summary: string
	/** Set when macOS's Local Network permission is the likely cause */
	localNetworkBlocked: boolean
}

export const LOCAL_NETWORK_SETTINGS = 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocalNetwork'

/** What a reach probe found: answered, refused (reached, nothing listening), blocked, timed out */
export type Reach = 'open' | 'refused' | 'unreachable' | 'timeout' | 'error'

/** Errors macOS gives at once when an app may not use the local network, or there is no route */
const UNREACHABLE = new Set(['EHOSTUNREACH', 'ENETUNREACH', 'EPERM', 'EACCES'])

/** Try a TCP connection: open, refused (the camera is there but not on that port) or not reached */
export function probeTcp(host: string, port: number, timeout = 3000): Promise<{ reach: Reach; code?: string }> {
	return new Promise((resolve) => {
		const socket = net.connect({ host, port })
		const done = (reach: Reach, code?: string) => {
			socket.destroy()
			resolve({ reach, code })
		}
		socket.setTimeout(timeout, () => done('timeout'))
		socket.once('connect', () => done('open'))
		socket.once('error', (e: NodeJS.ErrnoException) =>
			done(e.code === 'ECONNREFUSED' ? 'refused' : e.code && UNREACHABLE.has(e.code) ? 'unreachable' : 'error', e.code),
		)
	})
}

/** Send one harmless datagram: macOS refuses it at once when Local Network is denied */
export function probeUdp(host: string, port: number): Promise<{ reach: Reach; code?: string }> {
	return new Promise((resolve) => {
		const socket = dgram.createSocket('udp4')
		const done = (reach: Reach, code?: string) => {
			try {
				socket.close()
			} catch {
				// Already closed
			}
			resolve({ reach, code })
		}
		socket.once('error', (e: NodeJS.ErrnoException) =>
			done(e.code && UNREACHABLE.has(e.code) ? 'unreachable' : 'error', e.code),
		)
		// A VISCA-over-IP control message with an empty body: cameras ignore it
		socket.send(Buffer.from([0x02, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]), port, host, (e) => {
			if (!e) return done('open')
			const code = (e as NodeJS.ErrnoException).code
			done(code && UNREACHABLE.has(code) ? 'unreachable' : 'error', code)
		})
	})
}

/** Other programs holding a UDP port, as "name (pid)" */
export function portHolders(port: number, ownPid = process.pid): Promise<string[]> {
	return new Promise((resolve) => {
		execFile('lsof', ['-nP', `-iUDP:${port}`, '-Fpc'], { timeout: 3000 }, (_error, stdout) => {
			resolve(parseLsof(String(stdout ?? ''), ownPid))
		})
	})
}

/** `lsof -Fpc` output → "name (pid)" for every process but ours */
export function parseLsof(text: string, ownPid: number): string[] {
	const out: string[] = []
	let pid = 0
	for (const line of text.split('\n')) {
		if (line.startsWith('p')) pid = Number(line.slice(1))
		else if (line.startsWith('c') && pid && pid !== ownPid) out.push(`${line.slice(1)} (${pid})`)
	}
	return [...new Set(out)]
}

export interface DiagnoseInput {
	camera: CameraConfig
	status: CameraStatus | undefined
	networks?: NetworkInfo[]
	/** Injected in tests */
	tcp?: typeof probeTcp
	udp?: typeof probeUdp
	holders?: typeof portHolders
	now?: number
}

const REPLY_FRESH = 10_000

export async function diagnose(input: DiagnoseInput): Promise<Diagnosis> {
	const { camera, status } = input
	const now = input.now ?? Date.now()
	const tcp = input.tcp ?? probeTcp
	const udp = input.udp ?? probeUdp
	const holders = input.holders ?? portHolders
	const checks: Check[] = []
	const kind = camera.kind as TransportKind
	const info = KINDS[kind]
	let summary = ''
	let localNetworkBlocked = false
	const fail = (text: string) => (summary ||= text)

	const answering = !!status?.lastReplyAt && now - status.lastReplyAt < REPLY_FRESH
	const result = (): Diagnosis => ({
		cameraId: camera.id,
		at: now,
		checks,
		summary:
			summary ||
			(answering ? 'The camera answers. All is well.' : 'No fault found, but the camera has not answered yet.'),
		localNetworkBlocked,
	})

	if (info.serial) {
		checks.push({
			step: 'Serial port',
			state: camera.serialPath ? 'ok' : 'fail',
			detail: camera.serialPath ? camera.serialPath : 'No serial port picked',
		})
		if (!camera.serialPath) fail('Pick the serial port the camera is connected to.')
	} else {
		const host = camera.host?.trim() ?? ''
		if (!host) {
			checks.push({ step: 'Address', state: 'fail', detail: 'The camera has no IP address' })
			fail("Enter the camera's IP address.")
			return result()
		}
		const networks = input.networks ?? listNetworks()
		const network = networkFor(host, networks)
		if (network) {
			checks.push({
				step: 'Network',
				state: 'ok',
				detail: `${host} is on ${network.name} (this Mac is ${network.address})`,
			})
		} else {
			const list = networks.map((n) => `${n.name} ${n.address}`).join(', ') || 'none'
			checks.push({
				step: 'Network',
				state: 'warn',
				detail: `${host} is on none of this Mac's networks (${list}); it can only be reached through a router`,
			})
		}

		const port = camera.port || DEFAULT_PORTS[kind]
		const usesUdp = kind === 'sony-udp' || kind === 'udp'
		const probe = usesUdp ? await udp(host, port) : await tcp(host, port)
		if (probe.reach === 'unreachable') {
			if (network) {
				localNetworkBlocked = true
				checks.push({
					step: 'Local Network permission',
					state: 'fail',
					detail: `macOS refused to send to ${host} (${probe.code}) although the network is connected`,
				})
				fail(
					'macOS is blocking Levande PTZ from the local network. Turn Levande PTZ on under System Settings › Privacy & Security › Local Network, then quit and reopen the app.',
				)
			} else {
				checks.push({ step: 'Route', state: 'fail', detail: `No way to ${host} (${probe.code})` })
				fail(`This Mac has no way to ${host}. Connect it to the camera network, or check the camera's address.`)
			}
		} else if (!usesUdp) {
			const states: Record<Reach, [CheckState, string]> = {
				open: ['ok', `Port ${port} answers`],
				refused: ['fail', `The camera is there but refuses port ${port}`],
				timeout: ['fail', `Nothing answers on ${host} within 3 seconds`],
				unreachable: ['fail', ''],
				error: ['fail', `Could not connect (${probe.code ?? 'unknown error'})`],
			}
			const [state, detail] = states[probe.reach]
			checks.push({ step: 'Connection', state, detail })
			if (probe.reach === 'refused')
				fail(
					`The camera answers but not on port ${port}. Check the protocol and port, and that control over IP is on in the camera.`,
				)
			else if (probe.reach === 'timeout')
				fail(`${host} does not answer. Check that the camera is on, the cable, and its address.`)
			else if (probe.reach === 'error') fail(`Could not connect to ${host}: ${probe.code ?? 'unknown error'}.`)
		} else {
			checks.push({
				step: 'Sending',
				state: probe.reach === 'open' ? 'ok' : 'fail',
				detail: probe.reach === 'open' ? `macOS lets the app send to ${host}` : `Sending failed (${probe.code})`,
			})
		}

		if (kind === 'sony-udp') {
			const others = await holders(DEFAULT_PORTS['sony-udp'])
			if (others.length) {
				checks.push({
					step: 'Port 52381',
					state: 'fail',
					detail: `Also held by ${others.join(', ')}: Sony cameras answer to that port, so the answers may go there`,
				})
				fail(`Another program holds port 52381 (${others.join(', ')}). Quit it, then reopen Levande PTZ.`)
			} else checks.push({ step: 'Port 52381', state: 'ok', detail: 'Only Levande PTZ listens for the answers' })
		}
	}

	if (answering) checks.push({ step: 'Camera', state: 'ok', detail: 'Answers commands' })
	else {
		const why = status?.error ? `: ${status.error}` : ''
		checks.push({
			step: 'Camera',
			state: 'fail',
			detail: status?.lastReplyAt ? `Stopped answering${why}` : `Has not answered${why}`,
		})
		if (kind === 'sony-udp' || kind === 'udp' || kind === 'tcp')
			fail(
				'The network is fine but the camera does not answer VISCA. Check that VISCA over IP is on in the camera, and the protocol and address here.',
			)
		else fail('The network is fine but the camera does not answer. Check the protocol, user name and password.')
	}
	return result()
}
