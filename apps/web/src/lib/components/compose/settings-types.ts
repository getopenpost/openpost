import type { CaptionTrack, Localizations } from './youtube-languages';

export type ComposerSettingValue =
	| null
	| string
	| number
	| boolean
	| string[]
	| number[]
	| boolean[]
	| CaptionTrack[]
	| Localizations;

export interface ComposerSettings {
	[key: string]: ComposerSettingValue;
}
