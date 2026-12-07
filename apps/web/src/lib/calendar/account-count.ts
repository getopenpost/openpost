import { m } from '#lib/paraglide/messages.js';

export function accountCountLabel(count: number): string {
	return count === 1 ? m.common_1_account() : m.analytics_account_total({ count });
}
