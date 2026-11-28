/*
 * Motion workspace navigation: which composite composition is open, the Edit
 * sequence and selection to return to, and per-composition selection memory.
 */
import { m } from '$lib/paraglide/messages';
import { editorSession } from '../editor.svelte';
import { editorSelection } from '../editor-selection.svelte';
import { colorPreviewStore } from '../effects/color-preview-store.svelte';
import { shuttleScrubResume } from '../preview/shuttle-scrub-resume.svelte';
import {
	createCompositeComposition,
	createCompoundClip,
	type CreateCompositeCompositionOptions
} from '../sequences/sequence-actions';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { emitEditorSound } from '../sounds/editor-sounds';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { editorWorkspace, type EditorWorkspaceId } from '../workspaces/editor-workspace.svelte';
import { showToast } from '$lib/toast';

export class MotionWorkspace {
	returnStack = $state<Array<string | null>>([]);
	#returnSequenceId = $state<string | null>(null);
	#returnSelectionIds = $state.raw<string[]>([]);
	#returnCaptured = $state(false);
	#lastCompositionId = $state<string | null>(null);
	#selectionByComposition: Record<string, string[]> = {};
	readonly switchSequence: (sequenceId: string | null) => boolean;

	readonly activeComposition = $derived(
		sequenceStore.activeSequence?.editorKind === 'composite-2d'
			? sequenceStore.activeSequence
			: undefined
	);
	readonly compositionCount = $derived(
		sequenceStore.compositions.filter((composition) => composition.editorKind === 'composite-2d')
			.length
	);

	constructor(switchSequence: (sequenceId: string | null) => boolean) {
		this.switchSequence = switchSequence;
	}

	#preferredComposition(preferredId?: string): string | null {
		const compositions = sequenceStore.compositions.filter(
			(composition) => composition.editorKind === 'composite-2d'
		);
		const selectedComposition = timelineStore.itemById.get(
			editorSelection.itemId ?? ''
		)?.compositionId;
		return (
			compositions.find((composition) => composition.id === preferredId)?.id ??
			compositions.find((composition) => composition.id === selectedComposition)?.id ??
			compositions.find((composition) => composition.id === this.#lastCompositionId)?.id ??
			compositions[0]?.id ??
			null
		);
	}

	#rememberSelection(): void {
		const active = sequenceStore.activeSequence;
		if (active?.editorKind !== 'composite-2d') return;
		this.#selectionByComposition[active.id] = [...editorSelection.itemIds];
	}

	switchComposition = (compositionId: string): boolean => {
		this.#rememberSelection();
		if (!this.switchSequence(compositionId)) return false;
		this.#lastCompositionId = compositionId;
		const restored = (this.#selectionByComposition[compositionId] ?? []).filter((id) =>
			timelineStore.itemById.has(id)
		);
		editorSelection.selectItems(restored);
		return true;
	};

	enter(preferredId?: string): void {
		const current = sequenceStore.activeSequence;
		if (!this.#returnCaptured && current?.editorKind !== 'composite-2d') {
			this.#returnSequenceId = sequenceStore.activeSequenceId;
			this.#returnSelectionIds = [...editorSelection.itemIds];
			this.#returnCaptured = true;
		}
		editorWorkspace.set('motion');
		const targetId = this.#preferredComposition(preferredId);
		if (targetId) {
			this.switchComposition(targetId);
			showToast(
				m.video_editor_motion_opened({
					name: sequenceStore.compositionById.get(targetId)?.name ?? ''
				}),
				'info'
			);
		} else editorSelection.clear();
	}

	leave(workspace: Exclude<EditorWorkspaceId, 'motion'>): void {
		this.#rememberSelection();
		if (this.activeComposition) this.#lastCompositionId = this.activeComposition.id;
		if (this.#returnCaptured) {
			this.switchSequence(this.#returnSequenceId);
			editorSelection.selectItems(
				this.#returnSelectionIds.filter((id) => timelineStore.itemById.has(id))
			);
		}
		this.#returnCaptured = false;
		this.#returnSequenceId = null;
		this.#returnSelectionIds = [];
		this.returnStack = [];
		editorWorkspace.set(workspace);
	}

	/** Switches between the Edit, Color and Motion workspaces. */
	changeWorkspace(workspace: EditorWorkspaceId): void {
		const active = editorWorkspace.current;
		if (workspace === active) return;
		colorPreviewStore.setComparisonMode('after');
		if (workspace === 'motion') this.enter();
		else if (active === 'motion') this.leave(workspace);
		else {
			shuttleScrubResume.cancel();
			editorSession.pausePlayback();
			editorWorkspace.set(workspace);
		}
		emitEditorSound('select', false);
	}

	/** Opens a nested sequence tab, or the Motion workspace for a composite composition. */
	openSequence(compositionId: string): void {
		shuttleScrubResume.cancel();
		const composition = sequenceStore.compositionById.get(compositionId);
		if (composition?.editorKind === 'composite-2d') {
			this.enter(compositionId);
			return;
		}
		sequenceStore.promoteToTab(compositionId);
		this.returnStack = [];
		this.switchSequence(compositionId);
	}

	createFromSelection = (): void => {
		const parentSequenceId = sequenceStore.activeSequenceId;
		const compositionId = createCompoundClip(
			editorSelection.ids,
			m.video_editor_motion_composition_title(),
			'composite-2d'
		);
		if (!compositionId) return;
		this.returnStack = [...this.returnStack, parentSequenceId];
		if (!this.switchSequence(compositionId)) return;
		editorSession.scheduleAutosave();
		showToast(m.video_editor_compound_created(), 'success');
	};

	editMotionClip = (): void => {
		const selected = editorSelection.ids;
		if (selected.length === 1) {
			const item = timelineStore.itemById.get(selected[0]!);
			const composition = item?.compositionId
				? sequenceStore.compositionById.get(item.compositionId)
				: undefined;
			if (composition?.editorKind === 'composite-2d') {
				this.enter(composition.id);
				return;
			}
		}
		const sourceLabel = editorSelection.itemId
			? timelineStore.itemById.get(editorSelection.itemId)?.label.trim()
			: '';
		const compositionId = createCompoundClip(
			selected,
			sourceLabel ? `${sourceLabel} Motion` : m.video_editor_motion_composition_title(),
			'composite-2d'
		);
		if (!compositionId) return;
		editorSelection.selectItems(
			timelineStore.items
				.filter((item) => item.compositionId === compositionId)
				.map((item) => item.id)
		);
		this.enter(compositionId);
		editorSession.scheduleAutosave();
		showToast(m.video_editor_motion_composition_created(), 'success');
	};

	createEmpty = (options: CreateCompositeCompositionOptions): void => {
		const compositionId = createCompositeComposition({
			...options,
			backgroundColor: editorSession.project?.metadata.backgroundColor
		});
		this.#lastCompositionId = compositionId;
		this.switchComposition(compositionId);
		editorSession.scheduleAutosave();
		showToast(m.video_editor_motion_composition_created(), 'success');
	};

	returnFromComposition = (): void => {
		shuttleScrubResume.cancel();
		const parentSequenceId = this.returnStack.at(-1);
		if (parentSequenceId === undefined && this.returnStack.length === 0) return;
		if (!this.switchSequence(parentSequenceId ?? null)) return;
		this.returnStack = this.returnStack.slice(0, -1);
	};

	/**
	 * Keeps the Motion workspace on a composite composition after loads and
	 * composition list changes, remembering where Edit should return.
	 */
	reconcile(): void {
		const compositions = sequenceStore.compositions;
		const active = sequenceStore.activeSequence;
		if (editorWorkspace.current !== 'motion' || editorSession.loading) return;
		if (active?.editorKind === 'composite-2d') {
			if (!this.#returnCaptured) {
				this.#returnSequenceId = editorSession.editSequenceId;
				this.#returnCaptured = true;
			}
			this.#lastCompositionId = active.id;
			return;
		}
		if (!this.#returnCaptured) {
			this.#returnSequenceId = sequenceStore.activeSequenceId;
			this.#returnCaptured = true;
		}
		const targetId =
			compositions.find(
				(composition) =>
					composition.editorKind === 'composite-2d' && composition.id === this.#lastCompositionId
			)?.id ?? compositions.find((composition) => composition.editorKind === 'composite-2d')?.id;
		if (targetId) this.switchComposition(targetId);
	}
}
