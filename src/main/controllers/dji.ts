/**
 * DJI drone remote controllers, read over their USB-C port. Shares its protocol handling with the
 * Companion surface module (companion-surface-dji-controller).
 *
 * The RC-N1 shows that port as a USB serial device. The RC Pro, an Android device with a screen,
 * shows a vendor bulk interface ("BULK Interface", class ff/43/01) beside MTP and ADB instead; both
 * answer the same DUML requests.
 *
 * Only the sticks and gimbal wheels are available this way: the controller reports its buttons to
 * the DJI app, not over this port. An RC Pro's buttons come from Android instead, over adb
 * (android-buttons.ts).
 */
import { EventEmitter } from 'node:events'
import { SerialPort } from 'serialport'
import { getDeviceList, type Device, type InEndpoint, type Interface, type OutEndpoint } from 'usb'
import { AndroidButtons, RC_PRO_BUTTONS } from './android-buttons.js'
import { DumlParser, encodeFrame, type DumlFrame } from './duml.js'
import type { ControlDescriptor, ControllerInfo, ControllerSource, ControllerSourceEvents } from './types.js'

interface DjiProduct {
	vendorId: number
	productId: number
	name: string
	transport: 'serial' | 'usb'
	axes: ControlDescriptor[]
	/** Buttons read from Android over adb, for a controller that runs it */
	androidButtons?: ControlDescriptor[]
	/** Where each axis sits in the channel reply: slot n's u16 LE starts at `offset + 3 n` */
	layout: ChannelLayout
}

export interface ChannelLayout {
	offset: number
	slots: Record<string, number>
}

const STICK_AXES: ControlDescriptor[] = [
	{ id: 'leftX', label: 'Left stick ↔' },
	{ id: 'leftY', label: 'Left stick ↕' },
	{ id: 'rightX', label: 'Right stick ↔' },
	{ id: 'rightY', label: 'Right stick ↕' },
]

export const DJI_AXES: ControlDescriptor[] = [...STICK_AXES, { id: 'leftWheel', label: 'Left wheel' }]

/** The left wheel has the RC-N1's one wheel's id, so the layouts work on both */
export const DJI_RC_PRO_AXES: ControlDescriptor[] = [
	...STICK_AXES,
	{ id: 'leftWheel', label: 'Left wheel' },
	{ id: 'rightWheel', label: 'Right wheel' },
]

/**
 * Status byte, then 3-byte slots holding a u16 LE one byte in. Centre 1024, travel ±660. Slot
 * order and directions confirmed on an RC-N1: up and right read high.
 */
export const RC_N1_LAYOUT: ChannelLayout = {
	offset: 2,
	slots: { rightX: 0, rightY: 1, leftY: 2, leftX: 3, leftWheel: 4 },
}

/**
 * Status byte, then six 3-byte slots, each a u16 LE followed by its channel number (1-6): 19
 * bytes in all, the values one byte earlier than the RC-N1's. Slot order recorded on an RC Pro
 * (RM510): the sticks as on the RC-N1, then the left wheel and the right wheel.
 */
export const RC_PRO_LAYOUT: ChannelLayout = {
	offset: 1,
	slots: { rightX: 0, rightY: 1, leftY: 2, leftX: 3, leftWheel: 4, rightWheel: 5 },
}

export const DJI_PRODUCTS: DjiProduct[] = [
	{ vendorId: 0x2ca3, productId: 0x1020, name: 'DJI RC-N1', transport: 'serial', axes: DJI_AXES, layout: RC_N1_LAYOUT },
	{
		vendorId: 0x2ca3,
		productId: 0x1021,
		name: 'DJI RC Pro',
		transport: 'usb',
		axes: DJI_RC_PRO_AXES,
		androidButtons: RC_PRO_BUTTONS,
		layout: RC_PRO_LAYOUT,
	},
]
export const DJI_VENDOR_ID = 0x2ca3

// --- Protocol ----------------------------------------------------------------

const ADDRESS_PC = 0x0a
const ADDRESS_RC = 0x06
const CMD_TYPE_REQUEST = 0x40
const CMD_SET_RC = 0x06
const CMD_GET_CHANNELS = 0x01
const CMD_ENABLE_SIMULATOR = 0x24

function request(seq: number, cmdId: number, payload: Buffer): Buffer {
	const frame: DumlFrame = {
		src: ADDRESS_PC,
		dst: ADDRESS_RC,
		seq,
		cmdType: CMD_TYPE_REQUEST,
		cmdSet: CMD_SET_RC,
		cmdId,
		payload,
	}
	return encodeFrame(frame)
}

const enableSimulator = (seq: number) => request(seq, CMD_ENABLE_SIMULATOR, Buffer.from([0x01]))
const getChannels = (seq: number) => request(seq, CMD_GET_CHANNELS, Buffer.alloc(0))

function isChannelsReply(frame: DumlFrame): boolean {
	return frame.cmdSet === CMD_SET_RC && frame.cmdId === CMD_GET_CHANNELS
}

export function parseChannels(
	payload: Buffer,
	layout: ChannelLayout = RC_N1_LAYOUT,
): Record<string, number> | undefined {
	const axes: Record<string, number> = {}
	for (const [axis, slot] of Object.entries(layout.slots)) {
		const offset = layout.offset + slot * 3
		if (offset + 2 > payload.length) return undefined
		axes[axis] = Math.max(-1, Math.min(1, (payload.readUInt16LE(offset) - 1024) / 660))
	}
	return axes
}

// --- Links ---------------------------------------------------------------------

/** A byte pipe to one controller, over its serial port or its USB bulk endpoints */
interface Link {
	write(data: Buffer): void
	/** Starts reporting received bytes; `gone` is called once if the link fails */
	listen(data: (chunk: Buffer) => void, gone: () => void): void
	/** Stops reporting, for a probe that found nothing; the link may be listened to again */
	unlisten(): void
	close(): Promise<void>
}

const BAUD_RATE = 115200

function openSerial(path: string): Promise<Link> {
	return new Promise((resolve, reject) => {
		const port = new SerialPort({ path, baudRate: BAUD_RATE, autoOpen: false })
		let onData: ((chunk: Buffer) => void) | undefined
		let onGone: (() => void) | undefined
		port.on('data', (chunk: Buffer) => onData?.(chunk))
		port.on('close', () => onGone?.())
		port.on('error', () => onGone?.())
		port.open((e) =>
			e
				? reject(e)
				: resolve({
						write: (data) => void port.write(data),
						listen: (data, gone) => {
							onData = data
							onGone = gone
						},
						unlisten: () => {
							onData = undefined
							onGone = undefined
						},
						close: () =>
							new Promise((done) => {
								onData = onGone = undefined
								if (port.isOpen) port.close(() => done())
								else done()
							}),
					}),
		)
	})
}

const USB_BULK_CLASS = 0xff
const USB_BULK_SUBCLASS = 0x43
const USB_READ_SIZE = 1024

/** Opens the controller's DJI bulk interface and reads it until closed */
function openUsb(device: Device): Link {
	device.open()
	let iface: Interface | undefined
	try {
		iface = device.interfaces?.find(
			(i) => i.descriptor.bInterfaceClass === USB_BULK_CLASS && i.descriptor.bInterfaceSubClass === USB_BULK_SUBCLASS,
		)
		if (!iface) throw new Error('No DJI bulk interface')
		iface.claim()
	} catch (e) {
		device.close()
		throw e
	}
	const claimed = iface
	const inEp = claimed.endpoints.find((e) => e.direction === 'in') as InEndpoint | undefined
	const outEp = claimed.endpoints.find((e) => e.direction === 'out') as OutEndpoint | undefined
	if (!inEp || !outEp) {
		claimed.release(() => device.close())
		throw new Error('DJI bulk interface without endpoints')
	}

	let onData: ((chunk: Buffer) => void) | undefined
	let onGone: (() => void) | undefined
	let closed = false
	inEp.on('data', (chunk: Buffer) => onData?.(chunk))
	inEp.on('error', () => onGone?.())
	inEp.startPoll(2, USB_READ_SIZE)

	return {
		write: (data) => {
			if (closed) return
			try {
				outEp.transfer(data, (e) => e && onGone?.())
			} catch {
				onGone?.()
			}
		},
		listen: (data, gone) => {
			onData = data
			onGone = gone
		},
		unlisten: () => {
			onData = undefined
			onGone = undefined
		},
		close: () =>
			new Promise((done) => {
				if (closed) return done()
				closed = true
				onData = onGone = undefined
				const finish = () => {
					try {
						device.close()
					} catch {
						// Already gone with the cable
					}
					done()
				}
				try {
					inEp.stopPoll(() => claimed.release(true, () => finish()))
				} catch {
					finish()
				}
			}),
	}
}

function usbSerialNumber(device: Device): Promise<string | undefined> {
	const index = device.deviceDescriptor.iSerialNumber
	if (!index) return Promise.resolve(undefined)
	return new Promise((resolve) => device.getStringDescriptor(index, (e, value) => resolve(e ? undefined : value)))
}

// --- Source --------------------------------------------------------------------

const POLL_INTERVAL = 20
/**
 * The controller can take over a second to answer after the previous owner of the port let go of
 * it abruptly, so the probe repeats its request every PROBE_RETRY until PROBE_TIMEOUT.
 */
const PROBE_TIMEOUT = 1500
const PROBE_RETRY = 100
const SCAN_INTERVAL = 2000
/**
 * With no reply for this long the controller is treated as lost. Cameras are stopped at this
 * point, so a stick held over when the cable is pulled does not leave a camera turning.
 */
const STALE_TIMEOUT = 250

interface Attached {
	info: ControllerInfo
	product: DjiProduct
	link: Link
	parser: DumlParser
	poll: ReturnType<typeof setInterval>
	lastReply: number
	stale: boolean
	/** For a USB controller, where it is plugged in, so the scan leaves it alone */
	usbLocation?: string
	axes: Record<string, number>
	buttons: Record<string, boolean>
	android?: AndroidButtons
}

const usbLocation = (device: Device) =>
	`${device.busNumber}-${(device.portNumbers ?? []).join('.')}-${device.deviceAddress}`

/** Finds DJI controllers, any number of them, and reports their sticks */
export class DjiSource extends EventEmitter<ControllerSourceEvents> implements ControllerSource {
	readonly #attached = new Map<string, Attached>()
	/** Controllers currently being probed, so a slow probe isn't started twice */
	readonly #probing = new Set<string>()
	#scan: ReturnType<typeof setTimeout> | undefined
	#seq = 0
	#stopped = true

	start(): void {
		this.#stopped = false
		void this.#search()
	}

	async stop(): Promise<void> {
		this.#stopped = true
		clearTimeout(this.#scan)
		await Promise.all([...this.#attached.keys()].map((id) => this.#detach(id)))
	}

	#nextSeq(): number {
		this.#seq = (this.#seq + 1) & 0xffff
		return this.#seq
	}

	async #search(): Promise<void> {
		if (this.#stopped) return
		await this.#scanSerial().catch(() => undefined)
		try {
			this.#scanUsb()
		} catch {
			// Try again on the next scan
		}
		if (!this.#stopped) this.#scan = setTimeout(() => void this.#search(), SCAN_INTERVAL)
	}

	async #scanSerial(): Promise<void> {
		// Each controller shows two ports with the same serial number, and only one of them answers
		const byController = new Map<string, { product: DjiProduct; paths: string[] }>()
		for (const info of await SerialPort.list()) {
			if (!info.vendorId || !info.productId) continue
			const product = DJI_PRODUCTS.find(
				(p) =>
					p.transport === 'serial' &&
					p.vendorId === parseInt(info.vendorId!, 16) &&
					p.productId === parseInt(info.productId!, 16),
			)
			if (!product) continue
			const key = info.serialNumber ?? info.locationId ?? info.path
			const entry = byController.get(key) ?? { product, paths: [] }
			entry.paths.push(info.path)
			byController.set(key, entry)
		}

		for (const [serial, { product, paths }] of byController) {
			const id = `dji:${serial}`
			if (this.#attached.has(id) || this.#probing.has(id)) continue
			this.#probing.add(id)
			void this.#tryAttachSerial(id, product, paths.sort()).finally(() => this.#probing.delete(id))
		}
	}

	async #tryAttachSerial(id: string, product: DjiProduct, paths: string[]): Promise<void> {
		for (const path of paths) {
			const link = await openSerial(path).catch(() => undefined)
			if (!link) continue
			if (await this.#probe(link)) {
				if (this.#stopped) {
					await link.close()
					return
				}
				this.#attach(link, product, id)
				return
			}
			await link.close()
		}
	}

	#scanUsb(): void {
		const inUse = new Set([...this.#attached.values()].map((a) => a.usbLocation))
		for (const device of getDeviceList()) {
			const { idVendor, idProduct } = device.deviceDescriptor
			const product = DJI_PRODUCTS.find(
				(p) => p.transport === 'usb' && p.vendorId === idVendor && p.productId === idProduct,
			)
			if (!product) continue
			const location = usbLocation(device)
			const probeKey = `usb:${location}`
			if (inUse.has(location) || this.#probing.has(probeKey)) continue
			this.#probing.add(probeKey)
			void this.#tryAttachUsb(device, product, location).finally(() => this.#probing.delete(probeKey))
		}
	}

	async #tryAttachUsb(device: Device, product: DjiProduct, location: string): Promise<void> {
		let link: Link
		try {
			link = openUsb(device)
		} catch {
			// Held by another app, or not ready yet
			return
		}
		const serial = (await usbSerialNumber(device)) ?? location
		const id = `dji:${serial}`
		if (!this.#stopped && !this.#attached.has(id) && (await this.#probe(link)) && !this.#stopped) {
			this.#attach(link, product, id, location, serial)
			return
		}
		await link.close()
	}

	async #probe(link: Link): Promise<boolean> {
		const parser = new DumlParser()
		return new Promise((resolve) => {
			const ask = () => {
				link.write(enableSimulator(this.#nextSeq()))
				link.write(getChannels(this.#nextSeq()))
			}
			const retry = setInterval(ask, PROBE_RETRY)
			const timeout = setTimeout(() => finish(false), PROBE_TIMEOUT)
			const finish = (ok: boolean) => {
				clearInterval(retry)
				clearTimeout(timeout)
				link.unlisten()
				resolve(ok)
			}
			link.listen(
				(data) => {
					if (parser.push(data).some(isChannelsReply)) finish(true)
				},
				() => finish(false),
			)
			ask()
		})
	}

	#attach(link: Link, product: DjiProduct, id: string, usbLocation?: string, usbSerial?: string): void {
		const buttons = usbSerial ? (product.androidButtons ?? []) : []
		const info: ControllerInfo = { id, kind: 'dji', name: product.name, axes: product.axes, buttons }
		const attached: Attached = {
			info,
			product,
			link,
			parser: new DumlParser(),
			lastReply: Date.now(),
			stale: false,
			poll: setInterval(() => this.#pollOnce(attached), POLL_INTERVAL),
			usbLocation,
			axes: {},
			buttons: Object.fromEntries(buttons.map((b) => [b.id, false])),
		}
		this.#attached.set(id, attached)
		this.emit('connected', info)

		if (usbSerial && buttons.length > 0) {
			const android = new AndroidButtons(usbSerial)
			attached.android = android
			android.on('change', (state) => {
				attached.buttons = state
				// A press reaches the engine at once; the sticks' last reading rides along
				if (!attached.stale) this.emit('input', id, { axes: attached.axes, buttons: { ...state } })
			})
			android.start()
		}

		link.listen(
			(data) => {
				for (const frame of attached.parser.push(data)) {
					if (!isChannelsReply(frame)) continue
					const axes = parseChannels(frame.payload, product.layout)
					if (!axes) continue

					attached.lastReply = Date.now()
					attached.stale = false
					attached.axes = axes
					this.emit('input', id, { axes, buttons: { ...attached.buttons } })
				}
			},
			() => void this.#gone(id),
		)
	}

	#pollOnce(attached: Attached): void {
		const silence = Date.now() - attached.lastReply
		if (silence > STALE_TIMEOUT && !attached.stale) {
			attached.stale = true
			this.emit('lost', attached.info.id)
			// It may have dropped out of simulator mode, e.g. after a power cycle
			attached.link.write(enableSimulator(this.#nextSeq()))
		}
		if (silence > SCAN_INTERVAL) {
			void this.#gone(attached.info.id)
			return
		}
		attached.link.write(getChannels(this.#nextSeq()))
	}

	async #gone(id: string): Promise<void> {
		if (!this.#attached.has(id)) return
		this.emit('lost', id)
		await this.#detach(id)
		this.emit('disconnected', id)
	}

	async #detach(id: string): Promise<void> {
		const attached = this.#attached.get(id)
		if (!attached) return
		this.#attached.delete(id)
		clearInterval(attached.poll)
		attached.android?.stop()
		await attached.link.close()
	}
}
