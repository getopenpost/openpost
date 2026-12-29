import type { components } from '#lib/api/types.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { getPlatformName } from '#lib/utils.ts';
import { departurePhase, liveCount } from './departure.ts';

type Publication = components['schemas']['PublicationResponse'];

export function networkList(platforms: readonly string[]): string {
	const names = new Set(platforms.filter(Boolean).map(getPlatformName).filter(Boolean));
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(names);
}

/** How a post on its way out is doing. It says live only for networks that have it. */
export function departureHeading(publication: Publication, now: number): string {
	const phase = departurePhase(publication, now);
	const { live, total } = liveCount(publication, now);
	if (phase === 'live') {
		const networks = networkList((publication.renditions ?? []).map((item) => item.platform));
		return networks ? m.posts_live_on({ networks }) : m.publication_delivery_live();
	}
	if (live) return m.departure_count({ count: live, total });
	if (phase === 'attention') return m.post_outcome_failed();
	return phase === 'retrying' ? m.posts_will_retry() : m.posts_going_out();
}
