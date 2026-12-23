import type { CalendarItem } from './calendar-item.ts';

export type StatusFilter = 'all' | 'draft' | 'scheduled' | 'published' | 'failed';

/** `null` accounts and an empty workspace list both mean "all of them". */
export class CalendarFilters {
	status = $state<StatusFilter>('all');
	platform = $state('all');
	accountIds = $state.raw<string[] | null>(null);
	workspaceIds = $state.raw<string[]>([]);

	get count() {
		return (
			Number(this.status !== 'all') +
			Number(this.platform !== 'all') +
			Number(this.accountIds !== null) +
			Number(this.workspaceIds.length > 0)
		);
	}

	get narrowsPosts() {
		return this.status !== 'all' || this.platform !== 'all' || this.accountIds !== null;
	}

	matches(item: CalendarItem) {
		const { accountIds } = this;
		return (
			(this.status === 'all' || item.status === this.status) &&
			(this.platform === 'all' || item.platforms.includes(this.platform)) &&
			(accountIds === null || item.accounts.some((account) => accountIds.includes(account.id)))
		);
	}

	clear() {
		this.status = 'all';
		this.platform = 'all';
		this.accountIds = null;
		this.workspaceIds = [];
	}

	toggleAccount(id: string, all: string[]) {
		this.accountIds = toggle(this.accountIds ?? all, id);
	}

	toggleWorkspace(id: string, all: string[]) {
		const next = toggle(this.workspaceIds.length ? this.workspaceIds : all, id);
		this.workspaceIds = next.length === all.length ? [] : next;
	}
}

function toggle(ids: string[], id: string) {
	return ids.includes(id) ? ids.filter((candidate) => candidate !== id) : [...ids, id];
}
