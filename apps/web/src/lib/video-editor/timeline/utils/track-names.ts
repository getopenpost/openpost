import { m } from '#lib/paraglide/messages.js';
import { locales } from '#lib/paraglide/runtime.js';

const NUMBER_TOKEN = '\u0000';

function escapeRegExp(text: string): string {
	return text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
}

/** Matches the numbered default name of a track kind in every language. */
function defaultNamePattern(audio: boolean): RegExp {
	const alternatives = locales.map((locale) => {
		const template = audio
			? m.video_editor_track_audio_name({ number: NUMBER_TOKEN }, { locale })
			: m.video_editor_track_video_name({ number: NUMBER_TOKEN }, { locale });
		return template.split(NUMBER_TOKEN).map(escapeRegExp).join('\\d+');
	});
	return new RegExp(`^(?:${alternatives.join('|')})$`, 'u');
}

const patterns = new Map<boolean, RegExp>();

/**
 * Whether a track still has its numbered default name ("Visual 2", "Audio 1"),
 * in any language and with any number, so headers show only names people chose.
 */
export function isDefaultTrackName(name: string, audio: boolean): boolean {
	let pattern = patterns.get(audio);
	if (!pattern) {
		pattern = defaultNamePattern(audio);
		patterns.set(audio, pattern);
	}
	return pattern.test(name.trim());
}
