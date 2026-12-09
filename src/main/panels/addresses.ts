/**
 * Addresses of this Mac for the control panels: each camera a panel drives needs an IP address of
 * its own on the Mac (see server.ts). Levande PTZ adds them itself as network services named
 * "Levande PTZ <address>" on the camera network's port, so they stay after a restart, and puts
 * the address on the interface at once with ifconfig. Both need an administrator: macOS asks for
 * the password once per address.
 */
import { execFile } from 'node:child_process'
import os from 'node:os'

export const SERVICE_PREFIX = 'Levande PTZ '

const run = (cmd: string, args: string[]) =>
	new Promise<string>((resolve, reject) =>
		execFile(cmd, args, { timeout: 120_000 }, (error, stdout, stderr) =>
			error ? reject(new Error((stderr || error.message).trim())) : resolve(stdout),
		),
	)

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

export function toInt(ip: string): number {
	return ip.split('.').reduce((v, p) => v * 256 + Number(p), 0)
}
export function toIp(n: number): string {
	return [24, 16, 8, 0].map((s) => Math.floor(n / 2 ** s) % 256).join('.')
}

/**
 * Addresses to try on a network, highest part of the range first (.200 upwards on a /24), away
 * from where DHCP and fixed cameras usually sit; never the network or broadcast address.
 */
export function candidates(address: string, netmask: string): string[] {
	const size = 2 ** 32 - toInt(netmask)
	const base = Math.floor(toInt(address) / size) * size
	if (size < 8) return []
	const start = size >= 256 ? 200 : Math.floor(size * 0.6)
	const end = size >= 256 ? 250 : size - 2
	const out: string[] = []
	for (let host = start; host <= end; host++) out.push(toIp(base + host))
	return out
}

/** Whether something answers on the address (ping, one second) */
function answers(ip: string): Promise<boolean> {
	return run('/sbin/ping', ['-c', '1', '-t', '1', ip]).then(
		() => true,
		() => false,
	)
}

/** A free address on the network: not this Mac's, not a camera's, not answering a ping */
export async function freeAddress(network: { address: string; netmask: string }, taken: string[]): Promise<string> {
	const mine = new Set([...localIps(), ...taken])
	const list = candidates(network.address, network.netmask).filter((ip) => !mine.has(ip))
	for (let i = 0; i < list.length; i += 10) {
		const batch = list.slice(i, i + 10)
		const busy = await Promise.all(batch.map(answers))
		const free = batch.find((_, j) => !busy[j])
		if (free) return free
	}
	throw new Error(`No free address found on ${network.address}/${network.netmask}`)
}

export function localIps(): string[] {
	return Object.values(os.networkInterfaces())
		.flatMap((list) => list ?? [])
		.filter((i) => i.family === 'IPv4' && !i.internal)
		.map((i) => i.address)
}

/** `networksetup -listallhardwareports` → device → the port's name exactly as networksetup wants it */
export function hardwarePorts(text: string): Map<string, string> {
	const ports = new Map<string, string>()
	let port: string | undefined
	for (const line of text.split('\n')) {
		const p = /^Hardware Port: (.+)$/.exec(line.trim())
		if (p) port = p[1]
		const d = /^Device: (.+)$/.exec(line.trim())
		if (d && port) ports.set(d[1]!, port)
	}
	return ports
}

/** The addresses Levande PTZ has added, from the network services' names */
export async function ourAddresses(): Promise<string[]> {
	if (process.platform !== 'darwin') return []
	const text = await run('/usr/sbin/networksetup', ['-listallnetworkservices']).catch(() => '')
	return text
		.split('\n')
		.map((l) => l.replace(/^\*/, '').trim())
		.filter((l) => l.startsWith(SERVICE_PREFIX))
		.map((l) => l.slice(SERVICE_PREFIX.length))
		.filter((ip) => IPV4.test(ip))
}

/** One shell word, for the script run as administrator */
const quote = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`

/** Run shell lines as administrator: macOS asks for the password */
async function asAdmin(lines: string[], prompt: string): Promise<void> {
	const script = lines.join(' && ')
	const apple = `do shell script ${JSON.stringify(script)} with prompt ${JSON.stringify(prompt)} with administrator privileges`
	try {
		await run('/usr/bin/osascript', ['-e', apple])
	} catch (e) {
		const message = (e as Error).message
		throw new Error(/-128|cancel/i.test(message) ? 'Cancelled' : message)
	}
}

/** The shell lines that add `ip` on `device` (port `port`); exported for the tests */
export function addLines(ip: string, netmask: string, device: string, port: string, router: string): string[] {
	const service = quote(SERVICE_PREFIX + ip)
	return [
		`/usr/sbin/networksetup -createnetworkservice ${service} ${quote(port)}`,
		`/usr/sbin/networksetup -setmanual ${service} ${ip} ${netmask} ${router}`,
		// At once, whatever configd makes of the new service; an alias already there is fine
		`(/sbin/ifconfig ${quote(device)} alias ${ip} netmask ${netmask} || true)`,
	]
}

/** The network's router if the default route goes through it, else its first address */
async function routerFor(network: { address: string; netmask: string }): Promise<string> {
	const size = 2 ** 32 - toInt(network.netmask)
	const base = Math.floor(toInt(network.address) / size) * size
	const text = await run('/sbin/route', ['-n', 'get', 'default']).catch(() => '')
	const gw = /gateway: (\S+)/.exec(text)?.[1]
	if (gw && IPV4.test(gw) && Math.floor(toInt(gw) / size) * size === base) return gw
	return toIp(base + 1)
}

/** Give this Mac `ip` on the network `network` (an interface of it) and wait until it is there */
export async function addAddress(ip: string, network: { id: string; address: string; netmask: string }): Promise<void> {
	if (process.platform !== 'darwin') throw new Error('Adding addresses is only done on a Mac')
	if (!IPV4.test(ip)) throw new Error(`Not an IPv4 address: ${ip}`)
	const port = hardwarePorts(await run('/usr/sbin/networksetup', ['-listallhardwareports'])).get(network.id)
	if (!port) throw new Error(`No network port for ${network.id}`)
	const router = await routerFor(network)
	await asAdmin(
		addLines(ip, network.netmask, network.id, port, router),
		`Levande PTZ wants to give this Mac the address ${ip} for a control panel.`,
	)
	for (let i = 0; i < 20; i++) {
		if (localIps().includes(ip)) return
		await new Promise((r) => setTimeout(r, 500))
	}
	throw new Error(`${ip} was added, but macOS hasn't put it on ${network.id}`)
}

/** Take away an address Levande PTZ added */
export async function removeAddress(ip: string): Promise<void> {
	if (!IPV4.test(ip)) throw new Error(`Not an IPv4 address: ${ip}`)
	if (!(await ourAddresses()).includes(ip)) throw new Error(`${ip} wasn't added by Levande PTZ`)
	const device = Object.entries(os.networkInterfaces()).find(([, list]) =>
		(list ?? []).some((i) => i.address === ip),
	)?.[0]
	await asAdmin(
		[
			`/usr/sbin/networksetup -removenetworkservice ${quote(SERVICE_PREFIX + ip)}`,
			...(device ? [`(/sbin/ifconfig ${quote(device)} -alias ${ip} || true)`] : []),
		],
		`Levande PTZ wants to take the address ${ip} away from this Mac.`,
	)
}
