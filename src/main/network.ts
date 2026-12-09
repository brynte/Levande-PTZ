/*
 * Levande PTZ
 * The computer's networks, by name, so the user can say which one the video goes out on
 * and see which one reaches each camera.
 */

import { execFile } from 'node:child_process'
import os from 'node:os'

export interface NetworkInfo {
	/** The interface, e.g. "en0": what the settings store, since the address can change */
	id: string
	/** What the user knows it as, e.g. "Wi-Fi" or "USB 10/100/1000 LAN" */
	name: string
	address: string
	netmask: string
}

/** The computer's networks, and the one each camera with an address is reached over */
export interface NetworkStatus {
	networks: NetworkInfo[]
	/** Camera id → the network its address sits on; missing = none of them (or a host name, a serial camera) */
	cameras: Record<string, NetworkInfo>
}

/** macOS names its interfaces by hardware port; elsewhere the interface name already reads well */
let portNames = new Map<string, string>()
let portNamesRead = 0

function refreshPortNames(): void {
	if (process.platform !== 'darwin' || Date.now() - portNamesRead < 60_000) return
	portNamesRead = Date.now()
	execFile('networksetup', ['-listallhardwareports'], (error, stdout) => {
		if (!error) portNames = parseHardwarePorts(stdout)
	})
}

/** `networksetup -listallhardwareports` → device → port name */
export function parseHardwarePorts(text: string): Map<string, string> {
	const names = new Map<string, string>()
	let port: string | undefined
	for (const line of text.split('\n')) {
		const p = /^Hardware Port: (.+)$/.exec(line.trim())
		if (p) port = p[1]
		const d = /^Device: (.+)$/.exec(line.trim())
		if (d && port) names.set(d[1], port.replace(/ \(\w+\)$/, ''))
	}
	return names
}

/** What the user knows an interface as, also while it is not connected */
export function networkName(id: string): string {
	refreshPortNames()
	return portNames.get(id) ?? id
}

/** Every connected IPv4 network, link-local ones left out */
export function listNetworks(): NetworkInfo[] {
	refreshPortNames()
	const out: NetworkInfo[] = []
	for (const [id, addresses] of Object.entries(os.networkInterfaces())) {
		for (const a of addresses ?? []) {
			if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue
			out.push({ id, name: portNames.get(id) ?? id, address: a.address, netmask: a.netmask })
		}
	}
	return out
}

function ipv4(text: string): number | undefined {
	const parts = text.split('.')
	if (parts.length !== 4) return undefined
	let value = 0
	for (const part of parts) {
		if (!/^\d{1,3}$/.test(part) || Number(part) > 255) return undefined
		value = value * 256 + Number(part)
	}
	return value
}

/** The network whose subnet holds this address, if any; a host name or an address elsewhere gives none */
export function networkFor(host: string, networks: NetworkInfo[]): NetworkInfo | undefined {
	const target = ipv4(host.trim())
	if (target === undefined) return undefined
	return networks.find((n) => {
		const address = ipv4(n.address)
		const mask = ipv4(n.netmask)
		if (address === undefined || mask === undefined) return false
		// Unsigned arithmetic: bitwise operators would make large addresses negative
		const size = 2 ** 32 - mask
		return Math.floor(address / size) === Math.floor(target / size)
	})
}
