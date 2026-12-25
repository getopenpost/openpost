/** Which video is HDR, read from colour tags and codec names. Light enough for the editor's start. */

import type {
	MediaColorInfo,
	MediaHdrTransfer,
	MediaMetadata
} from '@openpost/editor-shared/media';

/** Color space fields from WebCodecs, mediabunny or MediaMetadata (including HDR extensions beyond TS lib.dom). */
export interface HdrColorSpaceInit {
	primaries?: string | null;
	transfer?: string | null;
	matrix?: string | null;
	fullRange?: boolean | null;
}

/** Parse the Dolby Vision profile number from codec strings such as `dvh1.08.09` or `dvhe.05.07`. */
export function dolbyVisionProfileOf(codec: string | null | undefined): number | null {
	if (!codec) return null;
	const match = /^(?:dvh1|dvhe|dva1|dvav|dav1)\.(\d{1,2})(?:\.|$)/i.exec(codec.trim());
	if (!match) return null;
	const profile = Number.parseInt(match[1]!, 10);
	return Number.isFinite(profile) ? profile : null;
}

/** True for Dolby Vision codec identifiers (dvh1, dvhe, dva1, dvav, dav1). */
export function isDolbyVisionCodec(codec: string | null | undefined): boolean {
	if (!codec) return false;
	return /^(dvh1|dvhe|dva1|dvav|dav1)(?:\.|$)/i.test(codec.trim());
}

/**
 * Dolby Vision Profile 5 uses proprietary IPTPQc2 colour space with no HLG/PQ/SDR
 * base layer and cannot be tone-mapped with standard YCbCr BT.2020 matrices.
 */
export function isUnsupportedDolbyVisionCodec(codec: string | null | undefined): boolean {
	return dolbyVisionProfileOf(codec) === 5;
}

/**
 * Normalize raw transfer identifiers from WebCodecs, mediabunny or ISO H.273.
 * Trusts the signalled transfer first; only when nothing is signalled does it
 * infer HLG for Dolby Vision profile 8 (never misreading the level field as a
 * compatibility id). Returns null for SDR or unsupported Dolby Vision profile 5.
 */
export function hdrTransferOf(
	space: Pick<HdrColorSpaceInit, 'transfer'> | MediaColorInfo | null | undefined,
	codec?: string | null
): MediaHdrTransfer | null {
	if (isUnsupportedDolbyVisionCodec(codec)) return null;
	const transfer = space?.transfer?.toLowerCase();
	if (transfer === 'pq' || transfer === 'smpte2084' || transfer === '16') return 'pq';
	if (transfer === 'hlg' || transfer === 'arib-std-b67' || transfer === '18') return 'hlg';
	if (space && 'hdr' in space && (space.hdr === 'hlg' || space.hdr === 'pq')) return space.hdr;
	// Only when no transfer was signalled at container or stream level:
	if (!transfer && dolbyVisionProfileOf(codec) === 8) return 'hlg';
	return null;
}

export function isHdrColorSpace(
	space: HdrColorSpaceInit | MediaColorInfo | null | undefined,
	codec?: string | null
): boolean {
	return hdrTransferOf(space, codec) !== null;
}

/** True when a serialized `InstantVideoStream.colorKey` describes an HDR stream. */
export function isHdrColorKey(colorKey: string | null | undefined, codec?: string | null): boolean {
	if (isUnsupportedDolbyVisionCodec(codec)) return false;
	if (colorKey) {
		const trimmed = colorKey.trim();
		if (trimmed.startsWith('{')) {
			try {
				// SAFETY: JSON.parse of an object literal from instant-sources yields color space keys.
				const parsed = JSON.parse(trimmed) as HdrColorSpaceInit;
				return isHdrColorSpace(parsed, codec);
			} catch {
				return false;
			}
		}
		const lower = trimmed.toLowerCase();
		if (
			lower.includes('smpte2084') ||
			lower.includes('arib-std-b67') ||
			lower === 'pq' ||
			lower === 'hlg'
		) {
			return true;
		}
	}
	return dolbyVisionProfileOf(codec) === 8;
}

/** True when parsed H.264 SPS VUI colour parameters indicate HDR or BT.2020 wide gamut. */
export function isHdrAvcSpsColour(
	colour: { primaries: number; transfer: number; matrix: number } | undefined
): boolean {
	if (!colour) return false;
	return (
		colour.transfer === 16 ||
		colour.transfer === 18 ||
		colour.primaries === 9 ||
		colour.matrix === 9 ||
		colour.matrix === 10
	);
}

export function isHdrMedia(media: Pick<MediaMetadata, 'color' | 'codec'> | undefined): boolean {
	if (!media) return false;
	return isHdrColorSpace(media.color, media.codec);
}

/** Build persisted MediaColorInfo from probed stream colorSpace and codec string. */
export function classifyMediaColorInfo(
	space: HdrColorSpaceInit | null | undefined,
	codec?: string | null
): MediaColorInfo | undefined {
	const dolbyVision = isDolbyVisionCodec(codec);
	const hdr = hdrTransferOf(space, codec);
	if (!space && !dolbyVision && !hdr) return undefined;
	const info: MediaColorInfo = {
		primaries: space?.primaries ?? null,
		transfer: space?.transfer ?? null,
		matrix: space?.matrix ?? null,
		fullRange: space?.fullRange ?? null
	};
	if (hdr) info.hdr = hdr;
	if (dolbyVision) info.dolbyVision = true;
	if (!hdr && !dolbyVision && !info.primaries && !info.transfer && !info.matrix) return undefined;
	return info;
}

/** Human-readable HDR summary for Media Info (for example "HDR (HLG · BT.2020)"). */
export function formatHdrColorSummary(color: MediaColorInfo | undefined): string | null {
	if (!color?.hdr) return null;
	const transfer = color.hdr === 'hlg' ? 'HLG' : 'PQ';
	const parts: string[] = [];
	if (color.dolbyVision) parts.push('Dolby Vision');
	parts.push(transfer);
	const primaries = color.primaries?.toLowerCase();
	if (primaries === 'bt2020') parts.push('BT.2020');
	else if (primaries === 'smpte432') parts.push('Display P3');
	else if (primaries === 'bt709') parts.push('BT.709');
	return `HDR (${parts.join(' · ')})`;
}
