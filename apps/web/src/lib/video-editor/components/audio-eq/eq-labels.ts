import { m } from '#lib/paraglide/messages.js';
import type { AudioEqPresetId } from '#lib/video-editor/audio/audio-eq.ts';

const PRESET_LABELS = {
	flat: m.video_editor_audio_eq_preset_flat,
	'voice-clarity': m.video_editor_audio_eq_preset_voice_clarity,
	podcast: m.video_editor_audio_eq_preset_podcast,
	warmth: m.video_editor_audio_eq_preset_warmth,
	'bass-boost': m.video_editor_audio_eq_preset_bass_boost,
	'de-mud': m.video_editor_audio_eq_preset_de_mud,
	smile: m.video_editor_audio_eq_preset_smile,
	sparkle: m.video_editor_audio_eq_preset_sparkle,
	air: m.video_editor_audio_eq_preset_air,
	soften: m.video_editor_audio_eq_preset_soften,
	radio: m.video_editor_audio_eq_preset_radio,
	telephone: m.video_editor_audio_eq_preset_telephone,
	'dialog-lift': m.video_editor_audio_eq_preset_dialog_lift,
	'rumble-cut': m.video_editor_audio_eq_preset_rumble_cut,
	brighten: m.video_editor_audio_eq_preset_brighten
} satisfies Record<AudioEqPresetId, () => string>;

export function eqPresetLabel(id: AudioEqPresetId): string {
	return PRESET_LABELS[id]();
}

export function eqFilterLabel(type: string): string {
	switch (type) {
		case 'high-pass':
			return m.video_editor_audio_eq_high_pass();
		case 'low-pass':
			return m.video_editor_audio_eq_low_pass();
		case 'low-shelf':
			return m.video_editor_audio_eq_low_shelf();
		case 'high-shelf':
			return m.video_editor_audio_eq_high_shelf();
		case 'peaking':
			return m.video_editor_audio_eq_peaking();
		case 'notch':
			return m.video_editor_audio_eq_notch();
		default:
			return type;
	}
}
