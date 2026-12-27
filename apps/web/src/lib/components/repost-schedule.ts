import { m } from '#lib/paraglide/messages.js';
import { getLocaleTag } from '#lib/i18n.ts';
import type { components } from '#lib/api/types.js';

type Rule = components['schemas']['Rule'];
type Stage = components['schemas']['Stage'];

const day = 86400;
export const maxRepostStages = 20;
export const maxDeadline = 30 * day;
export const repostTimes = [
	0,
	900,
	1800,
	...[1, 2, 3, 6, 12].map((hours) => hours * 3600),
	...[1, 2, 3, 4, 5, 6, 7, 10, 14, 18, 21, 28, 29, 30].map((days) => days * day)
];

export function defaultRepostRule(): Rule {
	return {
		delay_seconds: day,
		evaluation_window_seconds: 7 * day,
		threshold_mode: 'all',
		min_likes: 0,
		min_comments: 0,
		min_reposts: 0,
		min_views: 0,
		require_plateau: false,
		plateau_checks: 2,
		stages: [{ delay_seconds: day, unrepost_previous: false }]
	};
}

export function nextRepostDelay(stages: Stage[]) {
	if (stages.length >= maxRepostStages) return;
	const last = stages[stages.length - 1].delay_seconds;
	return repostTimes.find((time) => time > last && time < maxDeadline);
}

export function applyRepostStages(rule: Rule, stages: Stage[]) {
	const first = { ...stages[0], unrepost_previous: false };
	rule.stages = [first, ...stages.slice(1)];
	// Legacy clients read the first delay separately.
	rule.delay_seconds = first.delay_seconds;
	const last = stages[stages.length - 1].delay_seconds;
	if (last >= rule.evaluation_window_seconds) {
		rule.evaluation_window_seconds = repostTimes.find((time) => time > last) ?? maxDeadline;
	}
}

const formats = [
	[86400, 'day'],
	[3600, 'hour'],
	[60, 'minute'],
	[1, 'second']
] as const;
const units = formats.map(([seconds, unit]) => ({
	seconds,
	format: new Intl.NumberFormat(getLocaleTag(), { style: 'unit', unit, unitDisplay: 'long' })
}));

export function repostTimeLabel(seconds: number) {
	if (!seconds) return m.repost_delay_immediately();

	const unit = units.find((unit) => seconds % unit.seconds === 0) ?? units[units.length - 1];
	return unit.format.format(seconds / unit.seconds);
}
