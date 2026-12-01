/* The media item "Find clips…" reviews: its identity, file and transcript words. */
import type { RepurposeCandidate, RepurposeRequest } from '#lib/query/repurpose.ts';

export interface FindClipsSource {
	id: string;
	name: string;
	size: number;
	lastModified?: number;
	contentHash?: string;
	duration: number;
	hasVideo: boolean;
	file: File | null;
	/** Words of the audio stream the clip plays, in source seconds. */
	transcript?: {
		audioTrackIndex: number;
		words: Array<{ text: string; start: number; end: number }>;
	};
}

export function repurposeSourceKey(source: FindClipsSource): string {
	return JSON.stringify({
		id: source.id,
		hash: source.contentHash,
		size: source.size,
		lastModified: source.lastModified,
		duration: source.duration,
		transcript: source.transcript
	});
}

export async function repurposeSourceSnapshot(
	source: FindClipsSource
): Promise<RepurposeRequest['source']> {
	const transcript = source.transcript;
	if (!transcript?.words.length) throw new Error('A source transcript is required.');
	const digest = await crypto.subtle.digest(
		'SHA-256',
		new TextEncoder().encode(repurposeSourceKey(source))
	);
	return {
		id: source.id,
		revision: Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join(
			''
		),
		audio_track_index: transcript.audioTrackIndex,
		duration: source.duration,
		words: transcript.words.map(({ text, start, end }) => ({
			text,
			start,
			end
		}))
	};
}

export function validateRepurposeCandidates(
	candidates: RepurposeCandidate[],
	source: RepurposeRequest['source']
): boolean {
	const words = source.words ?? [];
	return (
		candidates.length <= 3 &&
		new Set(candidates.map((candidate) => candidate.id)).size === candidates.length &&
		candidates.every((candidate) => {
			const first = words[candidate.first_word];
			const last = words[candidate.last_word];
			return (
				Number.isInteger(candidate.first_word) &&
				Number.isInteger(candidate.last_word) &&
				candidate.first_word >= 0 &&
				candidate.last_word >= candidate.first_word &&
				first &&
				last &&
				candidate.start === first.start &&
				candidate.end === last.end &&
				candidate.end > candidate.start
			);
		})
	);
}
