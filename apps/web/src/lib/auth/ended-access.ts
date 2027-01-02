import type { components } from '#lib/api/types.js';
import { formatCount } from '#lib/format-number.ts';
import { m } from '#lib/paraglide/messages.js';

type EndedAccess = components['schemas']['Ended'];

/**
 * Says which API tokens and connected apps a new password ended, and which still work.
 * A server without the breakdown has still changed the password.
 */
export function endedAccessLines(
	ended: Pick<EndedAccess, 'tokens' | 'apps'> | undefined,
	left: { tokens: number; apps: number } = { tokens: 0, apps: 0 }
): string[] {
	return [
		ended?.tokens && m.ended_access_tokens({ count: formatCount(ended.tokens) }),
		ended?.apps && m.ended_access_apps({ count: formatCount(ended.apps) }),
		left.tokens && m.ended_access_tokens_left({ count: formatCount(left.tokens) }),
		left.apps && m.ended_access_apps_left({ count: formatCount(left.apps) })
	].filter((line) => typeof line === 'string');
}
