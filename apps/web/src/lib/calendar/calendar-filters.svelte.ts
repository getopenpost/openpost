import type { CalendarItem } from './calendar-item.ts';

export type StatusFilter = 'all' | 'draft' | 'scheduled' | 'published' | 'failed';

/** `null` accounts mean all of them. `null` workspaces mean the open one, like the rest of Posts. */
export class CalendarFilters {
	status = $state<StatusFilter>('all');
	platform = $state('all');
	accountIds = $state.raw<string[] | null>(null);
	workspaceIds = $state.raw<string[] | null>(null);

	get count() {
		return (
			Number(this.status !== 'all') +
			Number(this.platform !== 'all') +
			Number(this.accountIds !== null) +
			Number(this.workspaceIds !== null)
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
		this.workspaceIds = null;
	}

	toggleAccount(id: string, all: string[]) {
		this.accountIds = toggle(this.accountIds ?? all, id);
	}

	toggleWorkspace(id: string, open: string) {
		const next = toggle(this.workspaceIds ?? [open], id);
		this.workspaceIds = next.length === 0 || (next.length === 1 && next[0] === open) ? null : next;
	}
}

function toggle(ids: string[], id: string) {
	return ids.includes(id) ? ids.filter((candidate) => candidate !== id) : [...ids, id];
}
