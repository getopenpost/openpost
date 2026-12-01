import { m } from '#lib/paraglide/messages.js';

export function accountCountLabel(count: number): string {
	return count === 1 ? m.calendar_account_count_one() : m.calendar_account_count_other({ count });
}
