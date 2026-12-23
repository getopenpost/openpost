import type { PublicationBuildRequest, PublicationPostOption } from './client';

/** A post with nothing in it has no identity yet, so every blank post shares one unfinished idea. */
export const blankPostContext = 'composer:blank';

export interface IdeateEntry {
	workspaceId: string;
	contextKey: string;
	buildId?: string;
	input?: PublicationBuildRequest;
	scratchpad?: { item_id: string; expected_revision: number };
	/** A post was picked, so nothing is left to come back to. */
	used?: boolean;
	apply?: (option: PublicationPostOption, media: Record<string, string[]>) => Promise<void>;
	/** Accounts were connected from the dialog, so the composer behind it takes them too. */
	onAccountsConnected?: (accountIds: string[]) => Promise<void>;
}

// The shell owns the dialog lifetime. Callers supply context, never generation state.
class Ideate {
	open = $state(false);
	entry = $state.raw<IdeateEntry>();
	sequence = $state(0);
	status = $state<'idle' | 'working' | 'ready' | 'failed'>('idle');
	/** What is ready, in words. */
	readyLabel = $state('');
	/** The Ideas page's mount point; the shell's single builder renders there while set. */
	pageTarget = $state<HTMLElement>();
	show(entry?: IdeateEntry) {
		if (entry) this.select(entry);
		this.open = true;
	}
	/** Sets the builder context without opening the dialog (the Ideas page). */
	select(entry: IdeateEntry) {
		if (
			entry.contextKey !== this.entry?.contextKey ||
			entry.workspaceId !== this.entry?.workspaceId
		) {
			this.entry = entry;
			this.sequence++;
		} else {
			this.entry = { ...this.entry, ...entry };
		}
	}
	reset() {
		this.open = false;
		this.entry = undefined;
		this.status = 'idle';
		this.sequence++;
	}
}

export const ideate = new Ideate();
