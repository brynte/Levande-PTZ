/**
 * H.264 for RTP (RFC 6184): splitting an Annex B stream into NAL units and packing them into RTP
 * payloads, one NAL unit per packet or fragmented into FU-A packets when it is too big.
 */

export const NAL_SPS = 7
export const NAL_PPS = 8
export const NAL_IDR = 5
const NAL_FU_A = 28

export const nalType = (nal: Uint8Array) => nal[0] & 0x1f

/** The NAL units of an Annex B buffer, without their start codes */
export function splitAnnexB(data: Uint8Array): Uint8Array[] {
	const starts: { at: number; length: number }[] = []
	for (let i = 0; i + 2 < data.length; i++) {
		if (data[i] !== 0 || data[i + 1] !== 0) continue
		if (data[i + 2] === 1) {
			starts.push({ at: i, length: 3 })
			i += 2
		} else if (data[i + 2] === 0 && data[i + 3] === 1) {
			starts.push({ at: i, length: 4 })
			i += 3
		}
	}
	const nals: Uint8Array[] = []
	for (let n = 0; n < starts.length; n++) {
		const begin = starts[n].at + starts[n].length
		let end = n + 1 < starts.length ? starts[n + 1].at : data.length
		// Trailing zeros belong to the next start code, not to this NAL unit
		while (end > begin && data[end - 1] === 0) end--
		if (end > begin) nals.push(data.subarray(begin, end))
	}
	return nals
}

/** RTP payloads for one NAL unit, each at most `maxPayload` bytes */
export function payloadsFor(nal: Uint8Array, maxPayload: number): Uint8Array[] {
	if (nal.length <= maxPayload) return [nal]
	const header = nal[0]
	const indicator = (header & 0xe0) | NAL_FU_A
	const type = header & 0x1f
	const chunk = maxPayload - 2
	const out: Uint8Array[] = []
	for (let offset = 1; offset < nal.length; offset += chunk) {
		const end = Math.min(offset + chunk, nal.length)
		const payload = new Uint8Array(2 + end - offset)
		payload[0] = indicator
		payload[1] = (offset === 1 ? 0x80 : 0) | (end === nal.length ? 0x40 : 0) | type
		payload.set(nal.subarray(offset, end), 2)
		out.push(payload)
	}
	return out
}

export const RTP_PAYLOAD_TYPE = 96
export const RTP_CLOCK = 90000
/** Keeps packets under a typical 1500-byte MTU with room for IP, UDP and RTP headers */
export const MAX_PAYLOAD = 1400

/** Numbers RTP packets for one stream. Each receiver gets its own, so sequence numbers have no gaps. */
export class RtpPacketizer {
	#seq = Math.floor(Math.random() * 0x10000)
	readonly ssrc = (Math.random() * 0x100000000) >>> 0

	/** RTP packets for one access unit (one frame), the marker bit on the last */
	packets(nals: Uint8Array[], timestamp: number, maxPayload = MAX_PAYLOAD): Buffer[] {
		const payloads = nals.flatMap((nal) => payloadsFor(nal, maxPayload))
		return payloads.map((payload, i) => {
			const packet = Buffer.alloc(12 + payload.length)
			packet[0] = 0x80
			packet[1] = (i === payloads.length - 1 ? 0x80 : 0) | RTP_PAYLOAD_TYPE
			packet.writeUInt16BE(this.#seq, 2)
			packet.writeUInt32BE(timestamp >>> 0, 4)
			packet.writeUInt32BE(this.ssrc, 8)
			packet.set(payload, 12)
			this.#seq = (this.#seq + 1) & 0xffff
			return packet
		})
	}

	get seq(): number {
		return this.#seq
	}
}

/** The SDP `fmtp` line for a stream with these parameter sets */
export function fmtp(sps: Uint8Array, pps: Uint8Array): string {
	const profileLevelId = Buffer.from(sps.subarray(1, 4)).toString('hex').toUpperCase()
	const sets = [sps, pps].map((p) => Buffer.from(p).toString('base64')).join(',')
	return `a=fmtp:${RTP_PAYLOAD_TYPE} packetization-mode=1;profile-level-id=${profileLevelId};sprop-parameter-sets=${sets}`
}
