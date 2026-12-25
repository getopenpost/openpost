/**
 * Inspector view state shared with the surfaces that open it: the active tab
 * and requests to reveal one section (an effect applied from the Effects
 * gallery opens Edit with the Effects section expanded).
 */
import { rememberSectionOpen } from '#lib/components/editor-density/section-state.ts';
import type { InspectorSectionId } from './inspector-sections';

export type InspectorTab = 'edit' | 'animate';

let tab = $state<InspectorTab>('edit');
let reveal = $state.raw<{ id: InspectorSectionId; serial: number } | null>(null);
let typeOver = $state<string | null>(null);
let serial = 0;

export function inspectorSectionStateId(id: InspectorSectionId): string {
	return `inspector.${id}`;
}

export const inspectorView = {
	get tab(): InspectorTab {
		return tab;
	},
	set tab(next: InspectorTab) {
		tab = next;
	},
	/** The latest reveal request; the inspector remounts that section open. */
	get reveal(): { id: InspectorSectionId; serial: number } | null {
		return reveal;
	},
	/** Shows the Edit tab with `id` expanded and scrolled into view. */
	revealSection(id: InspectorSectionId): void {
		tab = 'edit';
		rememberSectionOpen(inspectorSectionStateId(id), true);
		reveal = { id, serial: ++serial };
	},
	/** Text someone just added and will type over; its field takes the focus, then clears this. */
	get typeOver(): string | null {
		return typeOver;
	},
	set typeOver(itemId: string | null) {
		typeOver = itemId;
		if (itemId) this.revealSection('text');
	}
};
