import { z } from 'zod';
import { BENTO_LAYOUT_PRESETS, type BentoLayoutConfig } from './bento-layout';

const BENTO_PRESETS_STORAGE_KEY = 'openpost-video-editor-bento-presets-v1';

export interface CustomBentoPreset extends BentoLayoutConfig {
	id: string;
	name: string;
}

function boundedNumberSchema(fallback: number, min: number, max: number) {
	return z
		.number()
		.finite()
		.catch(fallback)
		.transform((value) => Math.max(min, Math.min(max, Math.round(value))));
}

const customBentoPresetSchema = z.object({
	id: z.string().min(1).max(100),
	name: z.string().trim().min(1).max(80),
	preset: z.enum(BENTO_LAYOUT_PRESETS),
	cols: boundedNumberSchema(2, 1, 12),
	rows: boundedNumberSchema(2, 1, 12),
	gap: boundedNumberSchema(0, 0, 500),
	padding: boundedNumberSchema(0, 0, 500),
	cornerRadius: boundedNumberSchema(0, 0, 500).optional(),
	fit: z.enum(['fill', 'fit']).optional()
});

const savedPresetListSchema = z.array(z.json());

function browserStorage(): Storage | null {
	try {
		return 'localStorage' in globalThis ? globalThis.localStorage : null;
	} catch {
		return null;
	}
}

export function loadBentoPresets(
	storage: Pick<Storage, 'getItem'> | null = browserStorage()
): CustomBentoPreset[] {
	try {
		const savedJson: unknown = JSON.parse(storage?.getItem(BENTO_PRESETS_STORAGE_KEY) ?? '[]');
		const parsed = savedPresetListSchema.safeParse(savedJson);
		if (!parsed.success) return [];
		const seen = new Set<string>();
		const presets: CustomBentoPreset[] = [];
		for (const candidate of parsed.data.slice(0, 50)) {
			const result = customBentoPresetSchema.safeParse(candidate);
			if (!result.success || seen.has(result.data.id)) continue;
			seen.add(result.data.id);
			presets.push(result.data);
		}
		return presets;
	} catch {
		return [];
	}
}

export function saveBentoPresets(
	presets: readonly CustomBentoPreset[],
	storage: Pick<Storage, 'setItem'> | null = browserStorage()
): void {
	try {
		storage?.setItem(BENTO_PRESETS_STORAGE_KEY, JSON.stringify(presets.slice(0, 50)));
	} catch {
		// Full or unavailable browser storage must not block layout work.
	}
}
