import type { components } from '#lib/api/types.js';
import { m } from '#lib/paraglide/messages.js';
import { getPlatformName } from '#lib/utils.ts';

export type UnresolvedReply = components['schemas']['UnresolvedReply'];

/** Why a reply has no place in the conversation yet, in one sentence. */
export function unresolvedReplyReason(reply: UnresolvedReply, platformKey: string): string {
	const platform = getPlatformName(platformKey);
	if (reply.state === 'unconfirmed') return m.messages_not_confirmed({ platform });
	switch (reply.reason) {
		case 'sign_in':
			return m.inbox_reply_signed_out({ platform });
		case 'rate_limited':
			return m.inbox_reply_rate_limited({ platform });
		case 'rejected':
			return m.inbox_reply_refused({ platform });
		default:
			return m.inbox_reply_not_started({ platform });
	}
}
