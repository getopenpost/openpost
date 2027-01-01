import { m } from '#lib/paraglide/messages.js';
import { getPlatformName } from '#lib/utils.ts';
import type { Destination } from './destination-state.ts';

type RefusedPart = NonNullable<Destination['refused_parts']>[number];

/** A newer server may name a part this page does not know yet. */
function partMessage(part: RefusedPart, platform: string): string | undefined {
	switch (part) {
		case 'thumbnail':
			return m.publication_refused_thumbnail({ platform });
		case 'captions':
			return m.publication_refused_captions({ platform });
		case 'translations':
			return m.publication_refused_translations({ platform });
		case 'playlist':
			return m.publication_refused_playlist({ platform });
		case 'reply_limit':
			return m.publication_refused_reply_limit({ platform });
	}
}

/** What a live post is missing because its network refused it, one sentence per part. */
export function refusedPartMessages(
	destination: Pick<Destination, 'platform' | 'refused_parts'>
): string[] {
	const platform = getPlatformName(destination.platform);
	return (destination.refused_parts ?? [])
		.map((part) => partMessage(part, platform))
		.filter((message) => message !== undefined);
}
