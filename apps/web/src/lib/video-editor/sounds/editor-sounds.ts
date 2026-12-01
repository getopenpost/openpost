import {
	soundPreferences,
	type InterfaceSoundTheme,
	type InterfaceSoundToken
} from '#lib/stores/sound-preferences.svelte.ts';

export function emitEditorSound(token: InterfaceSoundToken, previewIsPlaying: boolean): void {
	if (previewIsPlaying) return;
	soundPreferences.playSemantic(token);
}

export function previewEditorSound(theme: InterfaceSoundTheme): void {
	soundPreferences.playSemantic('confirm', theme);
}
