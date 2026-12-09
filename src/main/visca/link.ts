import { EventEmitter } from 'node:events'
import * as cmd from './commands.js'
import { createTransport, type ViscaTransport, type ViscaTransportKind } from './transports.js'
import type { ViscaReply } from './replies.js'
import { checkViscaBytes, type CameraCommand, type CameraConfig, type CameraLink, type LinkEvents } from './camera.js'

/** How long an inquiry waits for its answer before giving up */
const INQUIRY_TIMEOUT = 1000

/** An inquiry waiting for its answer. A ping's answer only shows the camera is there. */
interface Asked {
	resolve?: (data: number[]) => void
	reject?: (error: Error) => void
}

/** A camera spoken to in VISCA, over any of its transports */
export class ViscaLink extends EventEmitter<LinkEvents> implements CameraLink {
	readonly #config: CameraConfig
	readonly #transport: ViscaTransport
	/**
	 * Inquiries in the order sent. VISCA answers an inquiry on socket 0 with nothing to match it
	 * by, but in order, so each answer goes to the oldest one still waiting.
	 */
	readonly #asked: Asked[] = []

	constructor(config: CameraConfig) {
		super()
		this.#config = config
		this.#transport = createTransport({ ...config, kind: config.kind as ViscaTransportKind })
		this.#transport.on('status', (connected, error) => this.emit('status', connected, error))
		this.#transport.on('reply', (reply) => this.#handleReply(reply))
	}

	/** Datagrams and serial writes never back up, so there is always room for the next one */
	get ready(): boolean {
		return true
	}

	open(): void {
		this.#transport.open()
	}

	async close(): Promise<void> {
		const { address } = this.#config
		this.#transport.send(cmd.panTiltStop(address), 'command')
		this.#transport.send(cmd.zoom(address, 0), 'command')
		this.#transport.send(cmd.focus(address, 0), 'command')
		await this.#transport.close()
	}

	panTilt(pan: number, tilt: number): void {
		const { address, maxPan, maxTilt } = this.#config
		this.#transport.send(cmd.panTilt(address, pan, tilt, maxPan, maxTilt), 'command')
	}

	zoom(speed: number): void {
		this.#transport.send(cmd.zoom(this.#config.address, speed, this.#config.maxZoom), 'command')
	}

	focus(speed: number): void {
		this.#transport.send(cmd.focus(this.#config.address, speed, this.#config.maxFocus), 'command')
	}

	command(command: CameraCommand): void {
		const a = this.#config.address
		switch (command.type) {
			case 'presetRecall':
				return this.#transport.send(cmd.presetRecall(a, command.preset), 'command')
			case 'presetSet':
				return this.#transport.send(cmd.presetSet(a, command.preset), 'command')
			case 'home':
				return this.#transport.send(cmd.home(a), 'command')
			case 'autoFocus':
				return this.#transport.send(cmd.autoFocus(a, command.enabled), 'command')
			case 'onePushFocus':
				return this.#transport.send(cmd.onePushFocus(a), 'command')
			case 'gain':
				return this.#transport.send(cmd.gain(a, command.direction), 'command')
			case 'iris':
				return void this.#irisStep(command.direction)
			case 'autoIris':
				// Off = iris priority: the iris is ours, shutter and gain stay automatic
				return this.#transport.send(cmd.aeMode(a, command.enabled ? cmd.AE_FULL_AUTO : cmd.AE_IRIS_PRIORITY), 'command')
			case 'visca':
				return this.#transport.send(Buffer.from([cmd.header(a), ...checkViscaBytes(command.bytes), 0xff]), 'command')
			case 'tally':
				// Sony's tally command: 01 7E 01 0A 00 02 on, 03 off
				return this.#transport.send(
					Buffer.from([cmd.header(a), 0x01, 0x7e, 0x01, 0x0a, 0x00, command.on ? 0x02 : 0x03, 0xff]),
					'command',
				)
		}
	}

	/**
	 * An iris step only works where the exposure mode leaves the iris to us (Manual or Iris
	 * priority). In any other mode the camera is put in Iris priority first, so the press does
	 * something and shutter and gain stay automatic.
	 */
	async #irisStep(direction: 1 | -1): Promise<void> {
		const a = this.#config.address
		const mode = await this.inquire([0x09, 0x04, 0x39]).then(
			(reply) => reply[0],
			() => undefined,
		)
		if (mode !== undefined && mode !== cmd.AE_MANUAL && mode !== cmd.AE_IRIS_PRIORITY)
			this.#transport.send(cmd.aeMode(a, cmd.AE_IRIS_PRIORITY), 'command')
		this.#transport.send(cmd.iris(a, direction), 'command')
	}

	ping(): void {
		this.#ask({})
		this.#transport.send(cmd.powerInquiry(this.#config.address), 'inquiry')
	}

	inquire(bytes: number[]): Promise<number[]> {
		const message = Buffer.from([cmd.header(this.#config.address), ...checkViscaBytes(bytes), 0xff])
		return new Promise((resolve, reject) => {
			this.#ask({ resolve, reject })
			this.#transport.send(message, 'inquiry')
		})
	}

	#ask(asked: Asked): void {
		this.#asked.push(asked)
		setTimeout(() => {
			const i = this.#asked.indexOf(asked)
			if (i < 0) return
			this.#asked.splice(i, 1)
			asked.reject?.(new Error('The camera did not answer'))
		}, INQUIRY_TIMEOUT)
	}

	#handleReply(reply: ViscaReply): void {
		// Answers to inquiries come on socket 0; commands' acks and completions on 1 or 2
		if ((reply.kind === 'completion' || reply.kind === 'error') && reply.socket === 0) {
			const asked = this.#asked.shift()
			if (reply.kind === 'completion') asked?.resolve?.([...reply.data])
			else asked?.reject?.(new Error(reply.message))
		}

		// Buffer-full and cancelled are routine under fast stick movement, not worth surfacing
		const routine = reply.kind === 'error' && (reply.code === 0x03 || reply.code === 0x04)
		if (routine) this.emit('reply', {})
		else this.emit('reply', { error: reply.kind === 'error' ? reply.message : undefined })
	}
}
