import { countPlatformText, PLATFORM_LIMITS } from '@openpost/platform-text';
import { counterPlatforms } from '@openpost/social-images/marketing';

export type PlatformKey =
	| 'x'
	| 'mastodon'
	| 'bluesky'
	| 'linkedin'
	| 'threads'
	| 'facebook'
	| 'instagram'
	| 'tiktok'
	| 'youtube'
	| 'pinterest'
	| 'telegram'
	| 'discord';

export interface PlatformCountDefinition {
	key: PlatformKey;
	name: string;
	limit: number;
	note: string;
}

const COUNTER_PLATFORM_DETAILS = {
	x: {
		limit: PLATFORM_LIMITS.x.charLimit,
		note: 'Standard-post estimate: links use 23 characters, with X-style character weighting.'
	},
	bluesky: {
		limit: PLATFORM_LIMITS.bluesky.charLimit,
		note: 'Counts grapheme clusters.'
	},
	mastodon: {
		limit: PLATFORM_LIMITS.mastodon.charLimit,
		note: '500 is the common default; an instance can set a different limit.'
	},
	threads: {
		limit: PLATFORM_LIMITS.threads.charLimit,
		note: 'Counts one per character; emoji count their UTF-8 bytes.'
	},
	linkedin: {
		limit: PLATFORM_LIMITS.linkedin.charLimit,
		note: 'This is the main post limit; comment replies are shorter.'
	},
	instagram: {
		limit: PLATFORM_LIMITS.instagram.charLimit,
		note: 'Caption limit for feed posts and Reels.'
	},
	tiktok: {
		limit: PLATFORM_LIMITS.tiktok.charLimit,
		note: 'Video caption limit. Photo posts allow up to 4,000 characters.'
	},
	youtube: {
		limit: PLATFORM_LIMITS.youtube.charLimit,
		note: 'Video description limit; titles use a separate field.'
	},
	facebook: {
		limit: PLATFORM_LIMITS.facebook.charLimit,
		note: 'Maximum post length. Shorter posts are often easier to read.'
	},
	pinterest: {
		limit: PLATFORM_LIMITS.pinterest.charLimit,
		note: 'Pin description limit; Pin titles use a separate field.'
	},
	telegram: {
		limit: PLATFORM_LIMITS.telegram.charLimit,
		note: 'Text-message limit; media captions allow up to 1,024 characters.'
	},
	discord: {
		limit: PLATFORM_LIMITS.discord.charLimit,
		note: 'Message limit for incoming webhooks.'
	}
} satisfies Record<PlatformKey, { limit: number; note: string }>;

// The rendered rows follow the shared counter platform list in
// @openpost/social-images, the same list the public tool description counts,
// so the advertised number can never disagree with the tool.
export const COUNTER_PLATFORMS: PlatformCountDefinition[] = counterPlatforms.map((platform) => {
	// SAFETY: the shared catalogue and COUNTER_PLATFORM_DETAILS cover the same
	// PlatformKey set; tool-utils.test.ts checks every catalogue key resolves
	// to a limit and note.
	const key = platform.key as PlatformKey;
	return {
		key,
		name: platform.name,
		...COUNTER_PLATFORM_DETAILS[key]
	};
});

export const THREAD_PLATFORMS = [
	{ key: 'x', name: 'X', limit: PLATFORM_LIMITS.x.charLimit },
	{ key: 'bluesky', name: 'Bluesky', limit: PLATFORM_LIMITS.bluesky.charLimit },
	{ key: 'mastodon', name: 'Mastodon', limit: PLATFORM_LIMITS.mastodon.charLimit },
	{ key: 'threads', name: 'Threads', limit: PLATFORM_LIMITS.threads.charLimit },
	{
		key: 'linkedin',
		name: 'LinkedIn comment thread',
		limit: 1_250
	}
] as const;

const graphemeSegmenter = Intl.Segmenter
	? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
	: null;

function graphemes(value: string): string[] {
	const normalized = value.normalize('NFC');
	if (graphemeSegmenter) {
		return Array.from(graphemeSegmenter.segment(normalized), (part) => part.segment);
	}
	return Array.from(normalized);
}

export function graphemeCount(value: string): number {
	let count = 0;
	const normalized = value.normalize('NFC');
	for (const _ of graphemeSegmenter?.segment(normalized) ?? normalized) count++;
	return count;
}

export function platformTextCount(value: string, platform: PlatformKey): number {
	return countPlatformText(platform, value);
}

const wordSegmenter = Intl.Segmenter
	? new Intl.Segmenter(undefined, { granularity: 'word' })
	: null;
const sentenceSegmenter = Intl.Segmenter
	? new Intl.Segmenter(undefined, { granularity: 'sentence' })
	: null;

const linkPattern =
	/(?:https?:\/\/|www\.)[^\s<>{}[\]"']+|(?<![\p{L}\p{N}.-])(?:[\p{L}\p{N}-]+\.)+\p{L}{2,}\/[^\s<>{}[\]"']*/giu;

/** Counts words the way a reader does: a link is one word, however long. */
export function wordCount(value: string): number {
	const text = value.replace(linkPattern, ' link ');
	if (!text.trim()) return 0;
	if (wordSegmenter) {
		let count = 0;
		for (const part of wordSegmenter.segment(text)) if (part.isWordLike) count++;
		return count;
	}
	return text.trim().split(/\s+/u).length;
}

/**
 * Splits text into sentences that together keep every character. A sentence
 * ends at white space or full-width punctuation, never inside a run of
 * characters: the segmenter alone also stops at the "?" in a link.
 */
function sentenceSegments(value: string): string[] {
	if (!sentenceSegmenter) {
		return value.match(/[\s\S]+?(?:[.!?]+\s+|[。！？]+|$)/gu) ?? [value];
	}
	const sentences: string[] = [];
	for (const { segment } of sentenceSegmenter.segment(value)) {
		const previous = sentences.at(-1);
		if (previous === undefined || /(?:\s|[。！？][」』”’）]*)$/u.test(previous)) {
			sentences.push(segment);
		} else {
			sentences[sentences.length - 1] = previous + segment;
		}
	}
	return sentences;
}

// Cut in two, a link or a Fediverse mention stops working and counts differently.
const unbreakablePattern = new RegExp(`${linkPattern.source}|@\\w+@[\\w.-]+`, 'giu');

/** The smallest pieces a long word may be cut into: whole links and mentions, else characters. */
function breakableUnits(value: string, limit: number, platform: PlatformKey): string[] {
	const units: string[] = [];
	let cursor = 0;
	for (const match of value.matchAll(unbreakablePattern)) {
		if (platformTextCount(match[0], platform) > limit) continue;
		// Spread into push, a very long word exceeds the engine's argument limit.
		for (const character of graphemes(value.slice(cursor, match.index))) units.push(character);
		units.push(match[0]);
		cursor = match.index + match[0].length;
	}
	return units.concat(graphemes(value.slice(cursor)));
}

function splitOversizeToken(value: string, limit: number, platform: PlatformKey): string[] {
	const pieces: string[] = [];
	let current = '';
	let currentCount = 0;
	// X and Mastodon count links and mentions by their own rules, so measure the whole piece.
	const additive = (platform !== 'x' && platform !== 'mastodon') || !/[./:@]/u.test(value);
	const weights = new Map<string, number>();
	const weight = (unit: string) => {
		let count = weights.get(unit);
		if (count === undefined) {
			count = platformTextCount(unit, platform);
			weights.set(unit, count);
		}
		return count;
	};
	for (const unit of breakableUnits(value, limit, platform)) {
		const nextCount = additive
			? currentCount + weight(unit)
			: platformTextCount(current + unit, platform);
		if (current && nextCount > limit) {
			pieces.push(current);
			current = unit;
			currentCount = weight(unit);
		} else {
			current += unit;
			currentCount = nextCount;
		}
	}
	if (current) pieces.push(current);
	return pieces;
}

function splitUnit(value: string, limit: number, platform: PlatformKey): string[] {
	const output: string[] = [];
	let current = '';
	const tokens = value.match(/\S+\s*|\s+/gu) ?? [value];

	for (const token of tokens) {
		if (platformTextCount(current + token, platform) <= limit) {
			current += token;
			continue;
		}
		if (current.trim()) output.push(current.trim());
		current = '';
		if (platformTextCount(token.trim(), platform) <= limit) {
			current = token.trimStart();
			continue;
		}
		const pieces = splitOversizeToken(token.trim(), limit, platform);
		output.push(...pieces.slice(0, -1));
		current = (pieces.at(-1) ?? '') + token.slice(token.trimEnd().length);
	}
	if (current.trim()) output.push(current.trim());
	return output;
}

function splitWithoutNumbering(value: string, limit: number, platform: PlatformKey): string[] {
	const paragraphs = value
		.replace(/\r\n?/gu, '\n')
		.trim()
		.split(/\n{2,}/u)
		.map((paragraph) => paragraph.trim())
		.filter(Boolean);
	if (paragraphs.length === 0) return [];

	const output: string[] = [];
	let current = '';
	const flush = () => {
		if (current.trim()) output.push(current.trim());
		current = '';
	};

	for (const paragraph of paragraphs) {
		const paragraphCandidate = current ? `${current}\n\n${paragraph}` : paragraph;
		if (platformTextCount(paragraphCandidate, platform) <= limit) {
			current = paragraphCandidate;
			continue;
		}
		flush();
		if (platformTextCount(paragraph, platform) <= limit) {
			current = paragraph;
			continue;
		}

		for (const sentence of sentenceSegments(paragraph)) {
			const cleanSentence = sentence.trim();
			if (!cleanSentence) continue;
			const sentenceCandidate = current ? `${current} ${cleanSentence}` : cleanSentence;
			if (platformTextCount(sentenceCandidate, platform) <= limit) {
				current = sentenceCandidate;
				continue;
			}
			flush();
			if (platformTextCount(cleanSentence, platform) <= limit) {
				current = cleanSentence;
				continue;
			}
			const pieces = splitUnit(cleanSentence, limit, platform);
			output.push(...pieces.slice(0, -1));
			current = pieces.at(-1) ?? '';
		}
		flush();
	}
	flush();
	return output;
}

export interface ThreadPart {
	text: string;
	content: string;
	count: number;
}

export function splitSmartThread(
	value: string,
	platform: PlatformKey,
	limit: number,
	numbering: boolean
): ThreadPart[] {
	if (!value.trim()) return [];
	let parts: string[] = [];

	// Leave room for the widest number, and for one more digit whenever the
	// thread turns out to need it. There are never more parts than characters.
	for (let digits = 1; digits <= String(value.length).length; digits += 1) {
		const total = '9'.repeat(digits);
		const suffix = numbering ? `\n\n${total}/${total}` : '';
		const contentLimit = Math.max(1, limit - platformTextCount(suffix, platform));
		parts = splitWithoutNumbering(value, contentLimit, platform);
		if (!numbering || String(parts.length).length <= digits) break;
	}

	return parts.map((content, index) => {
		const suffix = numbering ? `\n\n${index + 1}/${parts.length}` : '';
		const text = `${content}${suffix}`;
		return { text, content, count: platformTextCount(text, platform) };
	});
}

export interface ParsedHandle {
	valid: boolean;
	type: 'mastodon' | 'bluesky' | 'unknown';
	label: string;
	normalized: string;
	username?: string;
	host?: string;
	profileUrl?: string;
	lookupUrl?: string;
	message: string;
}

const blueskyHandlePattern =
	/^([a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?\.)+[a-zA-Z]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/u;

function validHostname(host: string): boolean {
	if (host.length > 253 || !host.includes('.') || !blueskyHandlePattern.test(host)) return false;
	try {
		const parsed = new URL(`https://${host}`);
		return parsed.hostname === host.toLowerCase() && !parsed.port;
	} catch {
		return false;
	}
}

/** Reads the handle out of a Bluesky or Fediverse profile link. */
function handleFromProfileLink(value: string): string {
	if (!/^https?:\/\//iu.test(value)) return value;
	let url: URL;
	try {
		url = new URL(value);
	} catch {
		return value;
	}
	const bluesky = /^\/profile\/([^/]+)/u.exec(url.pathname);
	if (url.hostname === 'bsky.app' && bluesky) return bluesky[1];
	const account = /^\/(?:@|users\/)([^/@]+)(?:@([^/]+))?/u.exec(url.pathname);
	return account ? `@${account[1]}@${account[2] ?? url.hostname}` : value;
}

export function parseSocialHandle(value: string): ParsedHandle {
	const trimmed = handleFromProfileLink(value.trim());
	const withoutLeadingAt = trimmed.startsWith('@') ? trimmed.slice(1) : trimmed;
	const separator = withoutLeadingAt.lastIndexOf('@');

	if (separator > 0) {
		const username = withoutLeadingAt.slice(0, separator);
		const host = withoutLeadingAt.slice(separator + 1).toLowerCase();
		if (/^[a-zA-Z0-9_]+$/u.test(username) && validHostname(host)) {
			const normalized = `@${username}@${host}`;
			return {
				valid: true,
				type: 'mastodon',
				label: 'Mastodon-style Fediverse handle',
				normalized,
				username,
				host,
				profileUrl: `https://${host}/@${encodeURIComponent(username)}`,
				lookupUrl: `https://${host}/.well-known/webfinger?resource=${encodeURIComponent(`acct:${username}@${host}`)}`,
				message: 'The syntax is valid. A live check can confirm that the server resolves it.'
			};
		}
	}

	const candidate = withoutLeadingAt.toLowerCase();
	if (candidate.length <= 253 && blueskyHandlePattern.test(candidate)) {
		return {
			valid: true,
			type: 'bluesky',
			label: 'Bluesky handle',
			normalized: candidate,
			host: candidate,
			profileUrl: `https://bsky.app/profile/${encodeURIComponent(candidate)}`,
			lookupUrl: `https://public.api.bsky.app/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(candidate)}`,
			message: 'The DNS-style syntax is valid. A live check can resolve it to a DID.'
		};
	}

	return {
		valid: false,
		type: 'unknown',
		label: 'Handle needs attention',
		normalized: '',
		message: 'Use @name@server.example for a Fediverse account or name.bsky.social for Bluesky.'
	};
}

export type LookupFailure =
	| { reason: 'status'; status: number }
	| { reason: 'mismatch' | 'timeout' | 'unreachable' };

export interface LookupOutcome {
	status: 'missing' | 'unconfirmed';
	message: string;
}

/**
 * Says what a failed live check proves. Only the server's own "no such account"
 * answer means the account is missing. Bluesky answers 400 for those.
 */
export function describeLookupFailure(handle: ParsedHandle, failure: LookupFailure): LookupOutcome {
	const server = handle.type === 'bluesky' ? 'Bluesky' : (handle.host ?? 'The server');
	if (failure.reason === 'status') {
		const missing =
			handle.type === 'bluesky' ? failure.status === 400 : [404, 410].includes(failure.status);
		if (missing) {
			return {
				status: 'missing',
				message: `${server} has no account called ${handle.normalized}. Check the spelling. A deleted account looks the same.`
			};
		}
		return {
			status: 'unconfirmed',
			message: `${server} refused the check (error ${failure.status}). The account may still exist.`
		};
	}
	if (failure.reason === 'mismatch') {
		return {
			status: 'unconfirmed',
			message: `${server} answered, but did not confirm this handle. Open the profile to check it.`
		};
	}
	if (failure.reason === 'timeout') {
		return {
			status: 'unconfirmed',
			message: `${server} did not answer within eight seconds. The account may still exist.`
		};
	}
	return {
		status: 'unconfirmed',
		message:
			handle.type === 'bluesky'
				? 'Bluesky could not be reached. Check your connection and try again.'
				: `${server} could not be reached. The address may be wrong, the server may be down, or it may block checks from a browser. The account may still exist.`
	};
}

export function formatLinkedInText(
	value: string,
	options: { sentencesPerParagraph: number; normalizeBullets: boolean }
): string {
	const clean = value
		.replace(/\r\n?/gu, '\n')
		.split('\n')
		.map((line) => line.replace(/[ \t]+$/gu, ''))
		.join('\n')
		.replace(/\n{3,}/gu, '\n\n')
		.trim();
	if (!clean) return '';

	const bulletNormalized = options.normalizeBullets
		? clean.replace(/^\s*[-*•]\s+/gmu, '• ')
		: clean;
	const originalParagraphs = bulletNormalized.split(/\n{2,}/u);
	const output: string[] = [];
	for (const paragraph of originalParagraphs) {
		if (/^• /mu.test(paragraph) || options.sentencesPerParagraph <= 0) {
			output.push(paragraph.trim());
			continue;
		}
		const sentences = sentenceSegments(paragraph)
			.map((sentence) => sentence.trim())
			.filter(Boolean);
		for (let index = 0; index < sentences.length; index += options.sentencesPerParagraph) {
			output.push(sentences.slice(index, index + options.sentencesPerParagraph).join(' '));
		}
	}
	return output.filter(Boolean).join('\n\n');
}

export async function copyToClipboard(value: string): Promise<void> {
	if (navigator.clipboard?.writeText) {
		await navigator.clipboard.writeText(value);
		return;
	}
	const textarea = document.createElement('textarea');
	textarea.value = value;
	textarea.style.position = 'fixed';
	textarea.style.opacity = '0';
	document.body.append(textarea);
	const previous = document.activeElement;
	try {
		textarea.select();
		if (!document.execCommand('copy')) throw new Error('Clipboard access is unavailable.');
	} finally {
		textarea.remove();
		if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
	}
}

export const TIMEZONES = [
	'UTC',
	'Europe/Lisbon',
	'Europe/London',
	'Europe/Paris',
	'Europe/Berlin',
	'Europe/Madrid',
	'Europe/Rome',
	'America/New_York',
	'America/Toronto',
	'America/Chicago',
	'America/Denver',
	'America/Los_Angeles',
	'America/Vancouver',
	'America/Sao_Paulo',
	'Africa/Johannesburg',
	'Asia/Dubai',
	'Asia/Kolkata',
	'Asia/Shanghai',
	'Asia/Seoul',
	'Asia/Singapore',
	'Asia/Tokyo',
	'Australia/Sydney',
	'Australia/Melbourne',
	'Pacific/Auckland'
] as const;

export const WEEKDAYS = [
	{ value: 1, short: 'Mon', label: 'Monday' },
	{ value: 2, short: 'Tue', label: 'Tuesday' },
	{ value: 3, short: 'Wed', label: 'Wednesday' },
	{ value: 4, short: 'Thu', label: 'Thursday' },
	{ value: 5, short: 'Fri', label: 'Friday' },
	{ value: 6, short: 'Sat', label: 'Saturday' },
	{ value: 0, short: 'Sun', label: 'Sunday' }
] as const;

export interface PostingSlot {
	day: number;
	dayLabel: string;
	audienceTime: string;
	localTime: string;
	iso: string;
	adjustedForTimezone: boolean;
	requestedAudienceTime?: string;
}

function minutesFromTime(value: string): number {
	const [hour, minute] = value.split(':').map(Number);
	return hour * 60 + minute;
}

function timeFromMinutes(value: number): string {
	const hour = Math.floor(value / 60) % 24;
	const minute = value % 60;
	return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function partsInZone(date: Date, timeZone: string) {
	const parts = new Intl.DateTimeFormat('en-CA', {
		timeZone,
		year: 'numeric',
		month: '2-digit',
		day: '2-digit',
		hour: '2-digit',
		minute: '2-digit',
		second: '2-digit',
		hourCycle: 'h23'
	}).formatToParts(date);
	const result: Record<string, number> = {};
	for (const part of parts) {
		if (part.type !== 'literal') result[part.type] = Number(part.value);
	}
	return result;
}

function zonedWallTimeToInstant(date: Date, time: string, timeZone: string): Date {
	const [hour, minute] = time.split(':').map(Number);
	let candidate = Date.UTC(
		date.getUTCFullYear(),
		date.getUTCMonth(),
		date.getUTCDate(),
		hour,
		minute
	);
	const target = Date.UTC(
		date.getUTCFullYear(),
		date.getUTCMonth(),
		date.getUTCDate(),
		hour,
		minute
	);
	for (let attempt = 0; attempt < 3; attempt += 1) {
		const parts = partsInZone(new Date(candidate), timeZone);
		const represented = Date.UTC(
			parts.year,
			parts.month - 1,
			parts.day,
			parts.hour,
			parts.minute,
			parts.second
		);
		candidate += target - represented;
	}
	return new Date(candidate);
}

function nextMonday(reference: Date): Date {
	const date = new Date(
		Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth(), reference.getUTCDate())
	);
	const offset = (8 - date.getUTCDay()) % 7 || 7;
	date.setUTCDate(date.getUTCDate() + offset);
	return date;
}

export const MAX_POSTS_PER_WEEK = 14;

interface PostingPlanInput {
	audienceTimezone: string;
	localTimezone: string;
	days: number[];
	postsPerWeek: number;
	windowStart: string;
	windowEnd: string;
	reference?: Date;
}

export function validWeeklyPostCount(count: number) {
	return Number.isInteger(count) && count >= 1 && count <= MAX_POSTS_PER_WEEK;
}

function allocatePosts(days: number[], count: number) {
	const allocations = new Map<number, number>();
	const assignedDays =
		count <= days.length
			? count === 1
				? [days[Math.floor((days.length - 1) / 2)]]
				: Array.from(
						{ length: count },
						(_, index) => days[Math.round((index * (days.length - 1)) / (count - 1))]
					)
			: Array.from({ length: count }, (_, index) => days[index % days.length]);
	for (const day of assignedDays) {
		allocations.set(day, (allocations.get(day) ?? 0) + 1);
	}

	return allocations;
}

function postingSlot(
	input: PostingPlanInput,
	date: Date,
	day: number,
	minutes: number
): PostingSlot {
	const requestedAudienceTime = timeFromMinutes(minutes);
	const instant = zonedWallTimeToInstant(date, requestedAudienceTime, input.audienceTimezone);
	const actualAudience = partsInZone(instant, input.audienceTimezone);
	const adjustedForTimezone =
		actualAudience.year !== date.getUTCFullYear() ||
		actualAudience.month !== date.getUTCMonth() + 1 ||
		actualAudience.day !== date.getUTCDate() ||
		actualAudience.hour * 60 + actualAudience.minute !== minutes;
	const audienceTime = timeFromMinutes(actualAudience.hour * 60 + actualAudience.minute);
	const dayLabel = new Intl.DateTimeFormat('en-GB', {
		timeZone: input.audienceTimezone,
		weekday: 'long'
	}).format(instant);
	const localTime = new Intl.DateTimeFormat('en-GB', {
		timeZone: input.localTimezone,
		weekday: 'short',
		hour: '2-digit',
		minute: '2-digit',
		hourCycle: 'h23'
	}).format(instant);
	return {
		day,
		dayLabel,
		audienceTime,
		localTime,
		iso: instant.toISOString(),
		adjustedForTimezone,
		requestedAudienceTime: adjustedForTimezone ? requestedAudienceTime : undefined
	};
}

export function buildPostingPlan(input: PostingPlanInput): PostingSlot[] {
	const days = [...new Set(input.days)].sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
	if (!days.length || !validWeeklyPostCount(input.postsPerWeek)) return [];
	const start = minutesFromTime(input.windowStart);
	const end = minutesFromTime(input.windowEnd);
	if (!(end > start) || input.postsPerWeek > days.length * (end - start + 1)) return [];

	const allocations = allocatePosts(days, input.postsPerWeek);
	const weekStart = nextMonday(input.reference ?? new Date());
	const output: PostingSlot[] = [];
	for (const day of days) {
		const count = allocations.get(day) ?? 0;
		if (count === 0) continue;
		const date = new Date(weekStart);
		date.setUTCDate(weekStart.getUTCDate() + ((day + 6) % 7));
		for (let position = 0; position < count; position += 1) {
			// Include the endpoints when there are too few interior minutes.
			const minutes =
				count >= end - start
					? start + position
					: Math.round(start + ((end - start) * (position + 1)) / (count + 1));
			output.push(postingSlot(input, date, day, minutes));
		}
	}
	// A daylight-saving jump can also map two wall times to the same instant.
	if (new Set(output.map((slot) => slot.iso)).size !== output.length) return [];
	return output.sort((a, b) => a.iso.localeCompare(b.iso));
}

export function postingPlanCsv(
	slots: PostingSlot[],
	audienceTimezone: string,
	localTimezone: string
) {
	const rows = [
		[
			'Day',
			`Audience time (${audienceTimezone})`,
			`Local time (${localTimezone})`,
			'Example date (UTC)',
			'Clock change'
		],
		...slots.map((slot) => [
			slot.dayLabel,
			slot.audienceTime,
			slot.localTime,
			slot.iso,
			slot.adjustedForTimezone
				? `Requested ${slot.requestedAudienceTime}; shifted to ${slot.audienceTime}`
				: ''
		])
	];
	return rows
		.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(','))
		.join('\n');
}

export function downloadText(
	filename: string,
	contents: string,
	type = 'text/plain;charset=utf-8'
) {
	const url = URL.createObjectURL(new Blob([contents], { type }));
	const link = document.createElement('a');
	link.href = url;
	link.download = filename;
	document.body.append(link);
	link.click();
	link.remove();
	window.setTimeout(() => URL.revokeObjectURL(url), 0);
}
