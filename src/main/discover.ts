/**
 * Find cameras on every network this Mac is on: Sony's own search (UDP 52380, which the IP cards
 * of the BRC-H800 and its kin answer, also when they have no ONVIF) and ONVIF's WS-Discovery.
 * Each find gets the protocol Levande PTZ would speak to it.
 */
import dgram from 'node:dgram'
import { discover as onvifDiscover } from './onvif/discovery.js'
import { listNetworks, type NetworkInfo } from './network.js'
import type { TransportKind } from './visca/transports.js'

export const SONY_SEARCH_PORT = 52380
const SONY_ENQUIRY = Buffer.from('\x02ENQ:network\xff\x03', 'latin1')

export interface Found {
	host: string
	/** The camera's own name for itself, e.g. "H800#1" */
	name: string
	/** Model or hardware, as it says */
	model: string
	maker: string
	/** The protocol to add it with */
	kind: TransportKind
	/** How it was found */
	via: 'sony' | 'onvif'
	/** For ONVIF finds: its service port */
	port?: number
	mac?: string
}

/** One Sony search reply → its fields: "IPADR:10.168.121.131" and the like, split on FF */
export function parseSonyReply(message: Buffer): Record<string, string> | undefined {
	const text = message.toString('latin1').replace(/^\x02/, '').replace(/\x03$/, '')
	const fields: Record<string, string> = {}
	for (const part of text.split('\xff')) {
		const i = part.indexOf(':')
		if (i > 0) fields[part.slice(0, i)] = part.slice(i + 1)
	}
	// Our own enquiry comes back too; only replies carry an address
	return fields.IPADR ? fields : undefined
}

/** A network's broadcast address, from its address and mask */
export function broadcastAddress(n: Pick<NetworkInfo, 'address' | 'netmask'>): string {
	const a = n.address.split('.').map(Number)
	const m = n.netmask.split('.').map(Number)
	return a.map((byte, i) => (byte & m[i]!) | (~m[i]! & 0xff)).join('.')
}

/** Ask every network's Sony cameras to say who they are */
export function sonySearch(listenTime = 2500, networks = listNetworks()): Promise<Found[]> {
	return new Promise((resolve) => {
		const found = new Map<string, Found>()
		const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true })
		const finish = () => {
			try {
				socket.close()
			} catch {
				// Already closed
			}
			resolve([...found.values()])
		}
		socket.on('error', () => finish())
		socket.on('message', (message) => {
			const f = parseSonyReply(message)
			if (!f || found.has(f.IPADR!)) return
			const model = f.MODEL === 'IPCARD' ? 'Sony camera with IP card' : (f.MODEL ?? 'Sony camera')
			found.set(f.IPADR!, {
				host: f.IPADR!,
				name: f.NAME ?? '',
				model,
				maker: 'Sony',
				kind: 'sony-udp',
				via: 'sony',
				mac: f.MAC,
			})
		})
		socket.bind(SONY_SEARCH_PORT, () => {
			socket.setBroadcast(true)
			for (const target of new Set([...networks.map(broadcastAddress), '255.255.255.255']))
				socket.send(SONY_ENQUIRY, SONY_SEARCH_PORT, target, () => undefined)
			setTimeout(finish, listenTime)
		})
	})
}

/** The protocol for an ONVIF find, by what it says it is */
export function kindFor(text: string): { kind: TransportKind; maker: string } {
	const t = text.toLowerCase()
	if (/panasonic|\baw-/.test(t)) return { kind: 'panasonic', maker: 'Panasonic' }
	if (/canon|cr-n|cr-x/.test(t)) return { kind: 'canon', maker: 'Canon' }
	if (/hikvision/.test(t)) return { kind: 'hikvision', maker: 'Hikvision' }
	if (/hanwha|wisenet|samsung/.test(t)) return { kind: 'hanwha', maker: 'Hanwha' }
	if (/sony|srg-|brc-|ilme-fr7/.test(t)) return { kind: 'sony-udp', maker: 'Sony' }
	if (/ptzoptics/.test(t)) return { kind: 'udp', maker: 'PTZOptics' }
	return { kind: 'onvif', maker: '' }
}

/** Every camera found, Sony's own answers first where a camera answers both */
export async function findCameras(): Promise<Found[]> {
	const [sony, onvif] = await Promise.all([sonySearch().catch(() => []), onvifDiscover().catch(() => [])])
	const out = new Map<string, Found>()
	for (const f of sony) out.set(f.host, f)
	for (const c of onvif) {
		if (out.has(c.host)) continue
		const { kind, maker } = kindFor(`${c.name} ${c.hardware}`)
		out.set(c.host, { host: c.host, name: c.name, model: c.hardware, maker, kind, via: 'onvif', port: c.port })
	}
	return [...out.values()].sort((a, b) => a.host.localeCompare(b.host, undefined, { numeric: true }))
}
