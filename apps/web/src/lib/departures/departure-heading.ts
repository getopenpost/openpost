import type { components } from '#lib/api/types.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { getPlatformName } from '#lib/utils.ts';
import { departurePhase, liveCount } from './departure.ts';

type Publication = components['schemas']['PublicationResponse'];

/** How a post on its way out is doing. It says live only for networks that have it. */
export function departureHeading(publication: Publication, now: number): string {
	const phase = departurePhase(publication, now);
	const { live, total } = liveCount(publication, now);
	if (phase === 'live') {
		const networks = new Set(
			(publication.renditions ?? []).map((item) => getPlatformName(item.platform))
		);
		return m.posts_live_on({
			networks: new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(networks)
		});
	}
	if (live) return m.departure_count({ count: live, total });
	if (phase === 'attention') return m.post_outcome_failed();
	return phase === 'retrying' ? m.posts_will_retry() : m.posts_going_out();
}
