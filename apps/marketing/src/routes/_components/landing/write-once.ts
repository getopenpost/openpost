import { PLATFORM_LIMITS } from '@openpost/platform-text';
import { platformTextCount, splitSmartThread } from '../../tools/_lib/tool-utils';

export const writeOnceChannels = [
	{ key: 'x', name: 'X', limit: PLATFORM_LIMITS.x.charLimit, threads: true },
	{
		key: 'linkedin',
		name: 'LinkedIn',
		limit: PLATFORM_LIMITS.linkedin.charLimit,
		threads: false
	},
	{
		key: 'bluesky',
		name: 'Bluesky',
		limit: PLATFORM_LIMITS.bluesky.charLimit,
		threads: true
	},
	{
		key: 'threads',
		name: 'Threads',
		limit: PLATFORM_LIMITS.threads.charLimit,
		threads: true
	}
] as const;

export type WriteOnceChannel = (typeof writeOnceChannels)[number];
export type WriteOnceKey = WriteOnceChannel['key'];

export const writeOnceSample =
	'We shipped recurring invoices today. You set the amount and the day once, and every client gets their invoice on time, with a reminder three days before it is due. It took us six weeks and two rewrites of the billing code. If you run a small studio and chase payments by hand, try it this week and tell us what is missing.';

export interface ChannelFit {
	count: number;
	limit: number;
	over: boolean;
	/** The post as it would go out: one part, or a thread when it runs past the limit. */
	parts: string[];
}

/** Counts the text the way the app does and, where the channel supports threads, splits it to fit. */
export function fitToChannel(text: string, channel: WriteOnceChannel): ChannelFit {
	const count = platformTextCount(text, channel.key);
	const over = count > channel.limit;
	const parts =
		over && channel.threads
			? splitSmartThread(text, channel.key, channel.limit, false).map((part) => part.text)
			: [text];
	return {
		count,
		limit: channel.limit,
		over,
		parts: parts.length ? parts : ['']
	};
}

export interface FitSummary {
	/** The count beside the channel name: characters against the limit, or the per-post limit of a thread. */
	count: string;
	status: string;
	tone: 'ok' | 'over';
}

/** Words the fit as a visitor reads it: a split post is a thread whose parts each fit, never an overflow. */
export function summarizeFit(fit: ChannelFit, format: (value: number) => string): FitSummary {
	if (fit.parts.length > 1) {
		return {
			count: `≤ ${format(fit.limit)} each`,
			status: `Thread of ${fit.parts.length}`,
			tone: 'ok'
		};
	}
	return {
		count: `${format(fit.count)} / ${format(fit.limit)}`,
		status: fit.over ? `Over by ${format(fit.count - fit.limit)}` : 'Fits',
		tone: fit.over ? 'over' : 'ok'
	};
}
