/*
 * The editor's clip and transition selection. The route, panels, commands and
 * the agent executor read and write the same owner. Selecting an item clears a
 * selected transition, matching the timeline's single-target inspector.
 */
class EditorSelection {
	itemId = $state<string | null>(null);
	itemIds = $state.raw<string[]>([]);
	transitionId = $state<string | null>(null);

	/** The selected item ids, falling back to the primary item. */
	get ids(): string[] {
		if (this.itemIds.length > 0) return this.itemIds;
		return this.itemId ? [this.itemId] : [];
	}

	selectItems(ids: readonly string[], primaryId: string | null = ids[0] ?? null): void {
		this.itemIds = [...ids];
		this.itemId = primaryId;
		this.transitionId = null;
	}

	selectItem(id: string | null): void {
		this.selectItems(id ? [id] : []);
	}

	selectTransition(id: string | null): void {
		this.itemId = null;
		this.itemIds = [];
		this.transitionId = id;
	}

	clear(): void {
		this.itemId = null;
		this.itemIds = [];
		this.transitionId = null;
	}
}

export const editorSelection = new EditorSelection();
