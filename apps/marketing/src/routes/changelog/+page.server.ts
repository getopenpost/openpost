import { parseChangelog, type ChangelogSection } from '@openpost/changelog';
import {
	firstSentence,
	isHighlight,
	presentRelease,
	releaseDemo
} from '@openpost/changelog/release-items';
import { readCanonicalChangelog } from '../../lib/changelog';
import type { PageServerLoad } from './$types';

export const prerender = true;

const RELEASES_SHOWN = 24;
const ITEMS_SHOWN = 4;
const HIGHLIGHTS = 3;
const PACE_WEEKS = 12;
const DAY_MS = 86_400_000;

function countItems(section: ChangelogSection) {
	return section.groups.reduce((total, group) => total + group.items.length, 0);
}

const shortDate = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric',
	timeZone: 'UTC'
});
const longDate = new Intl.DateTimeFormat('en', {
	month: 'short',
	day: 'numeric',
	year: 'numeric',
	timeZone: 'UTC'
});
const monthName = new Intl.DateTimeFormat('en', {
	month: 'long',
	year: 'numeric',
	timeZone: 'UTC'
});

export const load = (async () => {
	const all = parseChangelog(await readCanonicalChangelog()).filter(
		(section) => countItems(section) > 0
	);
	const releases = all.filter((section) => section.label !== 'Unreleased' && section.date);

	const sections = all.slice(0, RELEASES_SHOWN).map((section) => {
		const time = section.date ? Date.parse(section.date) : Number.NaN;
		return {
			label: section.label,
			date: section.date,
			displayDate: Number.isNaN(time) ? undefined : longDate.format(time),
			month: Number.isNaN(time) ? undefined : monthName.format(time),
			intro: section.intro,
			total: countItems(section),
			...presentRelease(section.groups, ITEMS_SHOWN)
		};
	});

	// The newest user-facing addition from each shipped release, verbatim, first sentence only.
	// One per release, so a release with many notes cannot crowd out a newer one, and only plain
	// notes about the app itself: a release with no such addition is left to the list below.
	const highlights = sections
		.filter((section) => section.label !== 'Unreleased' && section.date)
		.flatMap((section) => {
			const text = [...section.lead, ...section.more]
				.filter((group) => group.kind === 'New')
				.flatMap((group) => group.items)
				.map((item) => firstSentence(releaseDemo(item) ? item.slice(0, -1) : item))
				.find(isHighlight);
			return text ? [{ label: section.label, displayDate: section.displayDate, text }] : [];
		})
		.slice(0, HIGHLIGHTS);

	// Pace, measured back from the newest dated release so the prerendered page stays true.
	const latest = releases[0];
	const latestTime = latest ? Date.parse(latest.date) : 0;
	const ageInDays = (section: ChangelogSection) => (latestTime - Date.parse(section.date)) / DAY_MS;
	const recent = releases.filter((section) => ageInDays(section) < 90);
	const weeks = Array.from({ length: PACE_WEEKS }, (_, index) => {
		const end = latestTime - index * 7 * DAY_MS;
		return {
			week: shortDate.format(end - 6 * DAY_MS),
			releases: 0,
			changes: 0
		};
	});
	for (const section of releases) {
		const index = Math.floor(ageInDays(section) / 7);
		if (index >= 0 && index < PACE_WEEKS) {
			weeks[index].releases += 1;
			weeks[index].changes += countItems(section);
		}
	}

	return {
		sections,
		highlights,
		pace: {
			latestLabel: latest?.label ?? '',
			latestDate: latest ? longDate.format(latestTime) : '',
			releases90: recent.length,
			changes90: recent.reduce((total, section) => total + countItems(section), 0),
			weeks: weeks.reverse()
		}
	};
}) satisfies PageServerLoad;
