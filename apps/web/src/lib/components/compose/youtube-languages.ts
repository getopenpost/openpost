import { z } from 'zod';
import type { ProviderSettingValue } from './composer-host';
import type { ComposerSettingValue } from './settings-types';

const tracks = z.array(
	z.object({
		media_id: z.string(),
		language_code: z.string(),
		name: z.string().optional(),
		track_kind: z.string().optional()
	})
);
const translations = z.record(
	z.string(),
	z.object({
		title: z.string(),
		description: z.string().optional()
	})
);

export type CaptionTrack = z.infer<typeof tracks>[number];
export type Localizations = z.infer<typeof translations>;

export function readCaptionTracks(value: ComposerSettingValue | undefined) {
	return tracks.safeParse(value).data ?? [];
}

export function readLocalizations(value: ComposerSettingValue | undefined) {
	return translations.safeParse(value).data ?? {};
}

export function readLanguageSetting(key: string, value: ProviderSettingValue) {
	if (key === 'caption_tracks') return tracks.safeParse(value).data;
	if (key === 'localizations') return translations.safeParse(value).data;
}
