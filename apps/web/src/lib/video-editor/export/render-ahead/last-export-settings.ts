/**
 * Remembers the last video export settings a person (or agent) used, per project with a device
 * fallback, so background render-ahead prepares the format and quality they actually export with.
 */
import { z } from 'zod';
import type { VideoCodec } from 'mediabunny';
import type { VideoContainer } from '../container-formats';
import type { RenderQuality } from '../render-bitrate';

const STORAGE_KEY = 'openpost:video-editor:last-export-settings-v1';
const MAX_STORED_PROJECTS = 32;

export type RememberedVideoCodec = 'avc' | 'hevc' | 'vp9' | 'vp8' | 'av1';

export interface RememberedExportSettings {
	format: VideoContainer;
	codec: RememberedVideoCodec;
	quality: RenderQuality;
	/** `source` follows sequence canvas size, or `<width>x<height>`. */
	resolution: string;
	subtitleMode: 'none' | 'burn' | 'sidecar' | 'embedded';
	updatedAt: number;
}

const entrySchema = z.object({
	format: z.enum(['mp4', 'mov', 'webm', 'mkv']),
	codec: z.enum(['avc', 'hevc', 'vp9', 'vp8', 'av1']),
	quality: z.enum(['draft', 'standard', 'high']),
	resolution: z.string().min(1),
	subtitleMode: z.enum(['none', 'burn', 'sidecar', 'embedded']),
	updatedAt: z.number().finite()
});

const storeSchema = z.object({
	last: entrySchema.optional(),
	byProject: z.record(z.string(), entrySchema).default({})
});

type StoredSettings = z.infer<typeof storeSchema>;

function readStore(): StoredSettings {
	try {
		const raw = globalThis.localStorage?.getItem(STORAGE_KEY);
		if (!raw) return { byProject: {} };
		const parsed = storeSchema.safeParse(JSON.parse(raw));
		return parsed.success ? parsed.data : { byProject: {} };
	} catch {
		return { byProject: {} };
	}
}

function writeStore(store: StoredSettings): void {
	try {
		globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(store));
	} catch {
		// Blocked storage must never break exporting.
	}
}

export function recordLastExportSettings(
	projectId: string,
	settings: {
		format: VideoContainer;
		codec: VideoCodec;
		quality: RenderQuality;
		width: number;
		height: number;
		canvasWidth: number;
		canvasHeight: number;
		subtitleMode: 'none' | 'burn' | 'sidecar' | 'embedded';
	}
): void {
	const resolution =
		settings.width === settings.canvasWidth && settings.height === settings.canvasHeight
			? 'source'
			: `${settings.width}x${settings.height}`;
	const rememberedCodec: RememberedVideoCodec =
		settings.codec === 'hevc' ||
		settings.codec === 'vp9' ||
		settings.codec === 'vp8' ||
		settings.codec === 'av1'
			? settings.codec
			: 'avc';
	const entry: RememberedExportSettings = {
		format: settings.format,
		codec: rememberedCodec,
		quality: settings.quality,
		resolution,
		subtitleMode: settings.subtitleMode,
		updatedAt: Date.now()
	};
	const store = readStore();
	store.last = entry;
	store.byProject[projectId] = entry;
	const keys = Object.keys(store.byProject);
	if (keys.length > MAX_STORED_PROJECTS) {
		const oldest = keys
			.map((id) => [id, store.byProject[id]!.updatedAt] as const)
			.sort((a, b) => a[1] - b[1]);
		for (const [id] of oldest.slice(0, keys.length - MAX_STORED_PROJECTS)) {
			delete store.byProject[id];
		}
	}
	writeStore(store);
}

/** Return the last-used settings for this project, falling back to the last device export. */
export function readLastExportSettings(projectId: string): RememberedExportSettings | null {
	const store = readStore();
	return store.byProject[projectId] ?? store.last ?? null;
}

export interface ResolvedDimensions {
	width: number;
	height: number;
}

export function resolveRememberedResolution(
	resolution: string,
	canvas: ResolvedDimensions
): ResolvedDimensions {
	if (resolution === 'source') return canvas;
	const [w, h] = resolution.split('x').map(Number);
	if (w && h && w > 0 && h > 0) return { width: w, height: h };
	return canvas;
}
