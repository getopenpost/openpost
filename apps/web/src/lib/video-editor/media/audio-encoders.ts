import {
	CustomAudioEncoder,
	EncodedPacket,
	canEncodeAudio,
	registerEncoder,
	type AudioCodec,
	type AudioSample
} from 'mediabunny';
import { AAC_FRAME_SAMPLES, AacLcEncoder } from './aac-lc-encoder';
import { AAC_SAMPLE_RATES } from './aac-lc-tables';

let registered = false;

/**
 * In-process AAC-LC encoder registered with Mediabunny when the browser has no native AAC
 * encoder (such as Chrome on Linux). Avoids spawning nested workers or per-frame IPC.
 */
class FastAacEncoder extends CustomAudioEncoder {
	private encoder: AacLcEncoder | null = null;
	private sampleRate = 0;
	private numberOfChannels = 0;
	private planes: Float32Array[] = [];
	private readPos = 0;
	private writePos = 0;
	private nextPacketSample: number | null = null;
	private chunkMeta: EncodedAudioChunkMetadata = {};

	static override supports(codec: AudioCodec, config: AudioEncoderConfig): boolean {
		return (
			codec === 'aac' &&
			(config.numberOfChannels === 1 || config.numberOfChannels === 2) &&
			AAC_SAMPLE_RATES.includes(config.sampleRate) &&
			config.bitrate !== undefined
		);
	}

	override init(): void {
		const bitrate = this.config.bitrate ?? 192_000;
		// SAFETY: WebCodecs AudioEncoderConfig carries an optional `aac.format` extension in Mediabunny.
		const aacConfig = (this.config as AudioEncoderConfig & { aac?: { format?: 'aac' | 'adts' } })
			.aac;
		const adts = aacConfig?.format === 'adts';
		this.sampleRate = this.config.sampleRate;
		this.numberOfChannels = this.config.numberOfChannels;
		this.encoder = new AacLcEncoder({
			sampleRate: this.sampleRate,
			numberOfChannels: this.numberOfChannels,
			bitrate,
			adts
		});
		this.planes = Array.from({ length: this.numberOfChannels }, () => new Float32Array(65_536));
		this.resetState(adts);
	}

	private resetState(adts: boolean): void {
		this.readPos = 0;
		this.writePos = 0;
		this.nextPacketSample = null;
		const decoderConfig: AudioDecoderConfig = {
			codec: 'mp4a.40.2',
			numberOfChannels: this.numberOfChannels,
			sampleRate: this.sampleRate
		};
		if (!adts) decoderConfig.description = this.encoder!.audioSpecificConfig.slice();
		this.chunkMeta = { decoderConfig };
	}

	override encode(audioSample: AudioSample): void {
		const encoder = this.encoder;
		if (!encoder) return;
		if (this.nextPacketSample === null) {
			this.nextPacketSample = Math.round(audioSample.timestamp * this.sampleRate);
		}
		const incoming = audioSample.numberOfFrames;
		const pending = this.writePos - this.readPos;
		if (this.writePos + incoming > this.planes[0]!.length) {
			if (pending + incoming <= this.planes[0]!.length) {
				for (let ch = 0; ch < this.numberOfChannels; ch++) {
					this.planes[ch]!.copyWithin(0, this.readPos, this.writePos);
				}
			} else {
				let nextSize = this.planes[0]!.length;
				while (nextSize < pending + incoming) nextSize *= 2;
				for (let ch = 0; ch < this.numberOfChannels; ch++) {
					const grown = new Float32Array(nextSize);
					grown.set(this.planes[ch]!.subarray(this.readPos, this.writePos), 0);
					this.planes[ch] = grown;
				}
			}
			this.readPos = 0;
			this.writePos = pending;
		}
		for (let ch = 0; ch < this.numberOfChannels; ch++) {
			audioSample.copyTo(this.planes[ch]!.subarray(this.writePos, this.writePos + incoming), {
				format: 'f32-planar',
				planeIndex: ch
			});
		}
		this.writePos += incoming;

		while (this.writePos - this.readPos >= AAC_FRAME_SAMPLES) {
			const packet = encoder.encodeBlock(this.planes, this.readPos);
			this.readPos += AAC_FRAME_SAMPLES;
			if (packet) this.emit(packet);
		}
		if (this.readPos === this.writePos) {
			this.readPos = 0;
			this.writePos = 0;
		}
	}

	override flush(): void {
		const encoder = this.encoder;
		if (!encoder) return;
		const pending = this.writePos - this.readPos;
		if (pending > 0) {
			for (let ch = 0; ch < this.numberOfChannels; ch++) {
				this.planes[ch]!.copyWithin(0, this.readPos, this.writePos);
				this.planes[ch]!.fill(0, pending, AAC_FRAME_SAMPLES);
			}
			this.readPos = 0;
			this.writePos = AAC_FRAME_SAMPLES;
			const packet = encoder.encodeBlock(this.planes, 0);
			if (packet) this.emit(packet);
		}
		for (const packet of encoder.flush()) this.emit(packet);
		this.resetState(encoder.adts);
	}

	override close(): void {
		this.encoder = null;
		this.planes = [];
	}

	private emit(data: Uint8Array<ArrayBuffer>): void {
		const sample = this.nextPacketSample ?? 0;
		this.nextPacketSample = sample + AAC_FRAME_SAMPLES;
		const packet = new EncodedPacket(
			data,
			'key',
			sample / this.sampleRate,
			AAC_FRAME_SAMPLES / this.sampleRate
		);
		this.onPacket(packet, this.chunkMeta);
		this.chunkMeta = {};
	}
}

/**
 * Loads the bundled AAC encoder where the browser has none, such as Chrome on Linux. Returns
 * whether this codec uses it.
 */
export async function ensureAudioEncoder(codec: AudioCodec): Promise<boolean> {
	if (codec !== 'aac') return false;
	// Once registered, the bundled encoder also answers for the browser.
	if (!registered && (await canEncodeAudio('aac').catch(() => false))) return false;
	if (!registered) {
		registered = true;
		registerEncoder(FastAacEncoder);
	}
	return true;
}
