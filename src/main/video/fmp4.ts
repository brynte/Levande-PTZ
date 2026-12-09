/*
 * Levande PTZ
 * Fragmented MP4 for browsers without WebCodecs (they only offer it on HTTPS or localhost):
 * Media Source Extensions play an init segment, then one fragment per frame.
 */

export const TIMESCALE = 90_000

const KEY_SAMPLE = 0x02000000
const DELTA_SAMPLE = 0x01010000

function u32(value: number): Buffer {
	const b = Buffer.alloc(4)
	b.writeUInt32BE(value >>> 0)
	return b
}

function u16(value: number): Buffer {
	const b = Buffer.alloc(2)
	b.writeUInt16BE(value)
	return b
}

function box(type: string, ...payload: (Buffer | Uint8Array)[]): Buffer {
	const body = Buffer.concat(payload)
	return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body])
}

/** A full box: version and flags first */
function fullBox(type: string, version: number, flags: number, ...payload: (Buffer | Uint8Array)[]): Buffer {
	return box(type, u32((version << 24) | flags), ...payload)
}

const MATRIX = Buffer.concat([0x00010000, 0, 0, 0, 0x00010000, 0, 0, 0, 0x40000000].map(u32))

/** Bits of a NAL unit's payload, emulation prevention bytes taken out */
class BitReader {
	readonly #bytes: number[] = []
	#bit = 0

	constructor(nal: Uint8Array) {
		for (let i = 1; i < nal.length; i++) {
			const n = this.#bytes.length
			if (nal[i] === 3 && n >= 2 && this.#bytes[n - 1] === 0 && this.#bytes[n - 2] === 0) continue
			this.#bytes.push(nal[i])
		}
	}

	bit(): number {
		const byte = this.#bytes[this.#bit >> 3]
		if (byte === undefined) throw new Error('The SPS ended early')
		const value = (byte >> (7 - (this.#bit & 7))) & 1
		this.#bit++
		return value
	}

	bits(n: number): number {
		let value = 0
		for (let i = 0; i < n; i++) value = value * 2 + this.bit()
		return value
	}

	/** Exp-Golomb, unsigned */
	ue(): number {
		let zeros = 0
		while (this.bit() === 0) zeros++
		return 2 ** zeros - 1 + this.bits(zeros)
	}

	se(): number {
		const v = this.ue()
		return v % 2 ? (v + 1) / 2 : -v / 2
	}
}

/** The picture size from a sequence parameter set, cropping applied */
export function spsSize(sps: Uint8Array): { width: number; height: number } {
	const r = new BitReader(sps)
	const profile = r.bits(8)
	r.bits(16) // constraint flags, level
	r.ue() // seq_parameter_set_id
	let chromaFormat = 1
	if ([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135].includes(profile)) {
		chromaFormat = r.ue()
		if (chromaFormat === 3) r.bit()
		r.ue() // bit depth luma
		r.ue() // bit depth chroma
		r.bit()
		if (r.bit()) {
			for (let i = 0; i < (chromaFormat === 3 ? 12 : 8); i++) {
				if (!r.bit()) continue
				let last = 8
				let next = 8
				for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
					if (next !== 0) next = (last + r.se() + 256) % 256
					last = next === 0 ? last : next
				}
			}
		}
	}
	r.ue() // log2_max_frame_num
	const pocType = r.ue()
	if (pocType === 0) r.ue()
	else if (pocType === 1) {
		r.bit()
		r.se()
		r.se()
		const cycle = r.ue()
		for (let i = 0; i < cycle; i++) r.se()
	}
	r.ue() // max_num_ref_frames
	r.bit()
	const widthMbs = r.ue() + 1
	const heightUnits = r.ue() + 1
	const frameMbsOnly = r.bit()
	if (!frameMbsOnly) r.bit()
	r.bit()
	let [left, right, top, bottom] = [0, 0, 0, 0]
	if (r.bit()) [left, right, top, bottom] = [r.ue(), r.ue(), r.ue(), r.ue()]
	const cropX = chromaFormat === 0 || chromaFormat === 3 ? 1 : 2
	const cropY = (chromaFormat === 1 ? 2 : 1) * (2 - frameMbsOnly)
	return {
		width: widthMbs * 16 - (left + right) * cropX,
		height: (2 - frameMbsOnly) * heightUnits * 16 - (top + bottom) * cropY,
	}
}

/** ftyp + moov for one H.264 track */
export function initSegment(sps: Uint8Array, pps: Uint8Array): Buffer {
	const { width, height } = spsSize(sps)
	const avcC = box(
		'avcC',
		Buffer.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1]),
		u16(sps.length),
		sps,
		Buffer.from([1]),
		u16(pps.length),
		pps,
	)
	const avc1 = box(
		'avc1',
		Buffer.alloc(6),
		u16(1), // data reference index
		Buffer.alloc(16),
		u16(width),
		u16(height),
		u32(0x00480000),
		u32(0x00480000),
		u32(0),
		u16(1), // frame count
		Buffer.alloc(32),
		u16(0x18),
		u16(0xffff),
		avcC,
	)
	const stbl = box(
		'stbl',
		fullBox('stsd', 0, 0, u32(1), avc1),
		fullBox('stts', 0, 0, u32(0)),
		fullBox('stsc', 0, 0, u32(0)),
		fullBox('stsz', 0, 0, u32(0), u32(0)),
		fullBox('stco', 0, 0, u32(0)),
	)
	const minf = box(
		'minf',
		fullBox('vmhd', 0, 1, Buffer.alloc(8)),
		box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1))),
		stbl,
	)
	const mdia = box(
		'mdia',
		fullBox('mdhd', 0, 0, u32(0), u32(0), u32(TIMESCALE), u32(0), u16(0x55c4), u16(0)),
		fullBox('hdlr', 0, 0, u32(0), Buffer.from('vide'), Buffer.alloc(12), Buffer.from('Levande PTZ\0')),
		minf,
	)
	const tkhd = fullBox(
		'tkhd',
		0,
		3,
		u32(0),
		u32(0),
		u32(1), // track id
		u32(0),
		u32(0),
		Buffer.alloc(8),
		u16(0),
		u16(0),
		u16(0),
		u16(0),
		MATRIX,
		u32(width * 0x10000),
		u32(height * 0x10000),
	)
	const mvhd = fullBox(
		'mvhd',
		0,
		0,
		u32(0),
		u32(0),
		u32(1000),
		u32(0),
		u32(0x00010000),
		u16(0x0100),
		Buffer.alloc(10),
		MATRIX,
		Buffer.alloc(24),
		u32(2),
	)
	const mvex = box('mvex', fullBox('trex', 0, 0, u32(1), u32(1), u32(0), u32(0), u32(0)))
	return Buffer.concat([
		box('ftyp', Buffer.from('isom'), u32(0x200), Buffer.from('isomiso6avc1mp41')),
		box('moov', mvhd, box('trak', tkhd, mdia), mvex),
	])
}

/** moof + mdat for one frame: its NAL units without start codes, at a time in TIMESCALE */
export function mediaSegment(
	sequence: number,
	time: number,
	duration: number,
	keyframe: boolean,
	nals: Uint8Array[],
): Buffer {
	const sample = Buffer.concat(nals.flatMap((n) => [u32(n.length), Buffer.from(n)]))
	const tfdt = Buffer.alloc(8)
	tfdt.writeBigUInt64BE(BigInt(Math.max(0, Math.round(time))))
	const trun = (offset: number) =>
		fullBox(
			'trun',
			0,
			0x000701,
			u32(1),
			u32(offset),
			u32(Math.max(1, Math.round(duration))),
			u32(sample.length),
			u32(keyframe ? KEY_SAMPLE : DELTA_SAMPLE),
		)
	const moof = (offset: number) =>
		box(
			'moof',
			fullBox('mfhd', 0, 0, u32(sequence)),
			box('traf', fullBox('tfhd', 0, 0x020000, u32(1)), fullBox('tfdt', 1, 0, tfdt), trun(offset)),
		)
	// The sample starts right after moof and mdat's header
	const size = moof(0).length
	return Buffer.concat([moof(size + 8), box('mdat', sample)])
}
