/** Timeline history per sequence. Ported from FreeCut (MIT), timeline-command-store.ts. */

import { createLogger } from '@openpost/editor-shared/workspace';
import { timelineStore } from '../stores/timeline-store.svelte';
import { captureSnapshot, restoreSnapshot, snapshotsEqual } from './snapshot.svelte';
import type { CommandEntry, CommandPayloadValue, TimelineCommand, TimelineSnapshot } from './types';
import { keyframeSelectionStore } from '../stores/keyframe-selection-store.svelte';

const logger = createLogger('TimelineCommands');

class CommandHistory {
	undoStack = $state.raw<CommandEntry[]>([]);
	redoStack = $state.raw<CommandEntry[]>([]);
	private activeContext = 'root';
	private executing = false;
	private readonly playheadListeners = new Set<(frame: number) => void>();
	private readonly recorders = new Set<TimelineCommand[]>();
	private readonly contextHistory = new Map<
		string,
		{ undoStack: CommandEntry[]; redoStack: CommandEntry[] }
	>();

	/** Keep the active transport aligned with an edit that shortens its timeline. */
	onPlayheadReconciled(listener: (frame: number) => void): () => void {
		this.playheadListeners.add(listener);
		return () => this.playheadListeners.delete(listener);
	}

	private reconcilePlayhead(previousItems: TimelineSnapshot['items']): void {
		const previousEnd = previousItems.reduce(
			(end, item) => Math.max(end, item.from + item.durationInFrames),
			0
		);
		const end = timelineStore.maxItemEndFrame;
		if (end >= previousEnd || timelineStore.currentFrame < end) return;
		const frame = Math.max(0, end - 1);
		timelineStore._setCurrentFrame(frame);
		for (const listener of this.playheadListeners) {
			try {
				listener(frame);
			} catch (error) {
				logger.error('playhead reconciliation listener failed', error);
			}
		}
	}

	get canUndo(): boolean {
		return this.undoStack.length > 0;
	}

	get canRedo(): boolean {
		return this.redoStack.length > 0;
	}

	/** Only the outermost command captures snapshots and decides whether to commit. */
	execute<T>(command: TimelineCommand, action: () => T, commitWhen?: (result: T) => boolean): T {
		if (this.executing) return action();
		const beforeSnapshot = captureSnapshot();
		const beforeKeyframeSelection = keyframeSelectionStore.snapshotSelection();
		this.executing = true;
		let result: T;
		try {
			result = action();
		} catch (error) {
			restoreSnapshot(beforeSnapshot, captureSnapshot().sequenceRegistry);
			keyframeSelectionStore.restoreSelection(beforeKeyframeSelection);
			throw error;
		} finally {
			this.executing = false;
		}
		if (commitWhen && !commitWhen(result)) {
			restoreSnapshot(beforeSnapshot, captureSnapshot().sequenceRegistry);
			keyframeSelectionStore.restoreSelection(beforeKeyframeSelection);
			return result;
		}
		this.addUndoEntry(command, beforeSnapshot);
		return result;
	}

	/**
	 * Commit a gesture that captured its own "before" snapshot at drag start.
	 * Returns whether the gesture changed anything (and so pushed an entry).
	 */
	addUndoEntry(command: TimelineCommand, beforeSnapshot: TimelineSnapshot): boolean {
		this.reconcilePlayhead(beforeSnapshot.items);
		const afterSnapshot = captureSnapshot();
		if (snapshotsEqual(beforeSnapshot, afterSnapshot)) return false;
		this.push(command, beforeSnapshot, afterSnapshot);
		return true;
	}

	private push(
		command: TimelineCommand,
		beforeSnapshot: TimelineSnapshot,
		afterSnapshot: TimelineSnapshot
	): void {
		const max = timelineStore.maxUndoHistory;
		const entry = { command, beforeSnapshot, afterSnapshot, timestamp: Date.now() };
		this.undoStack = [...this.undoStack.slice(-(max - 1)), entry];
		for (const added of this.recorders) added.push(command);
		this.redoStack = [];
	}

	/**
	 * Applies a change to the timeline and to every state undo and redo can return to. For changes
	 * that are no edit, such as a file saved again on disk. Returns whether the timeline changed.
	 */
	rebase(change: (snapshot: TimelineSnapshot) => TimelineSnapshot): boolean {
		const rebased = (stack: CommandEntry[]) => {
			const next = stack.map((entry) => {
				const beforeSnapshot = change(entry.beforeSnapshot);
				const afterSnapshot = change(entry.afterSnapshot);
				return beforeSnapshot === entry.beforeSnapshot && afterSnapshot === entry.afterSnapshot
					? entry
					: { ...entry, beforeSnapshot, afterSnapshot };
			});
			return next.some((entry, index) => entry !== stack[index]) ? next : stack;
		};
		this.undoStack = rebased(this.undoStack);
		this.redoStack = rebased(this.redoStack);
		for (const [context, { undoStack, redoStack }] of this.contextHistory)
			this.contextHistory.set(context, {
				undoStack: rebased(undoStack),
				redoStack: rebased(redoStack)
			});
		const current = captureSnapshot();
		const next = change(current);
		if (next === current) return false;
		restoreSnapshot(next, undefined, { preserveView: true });
		this.reconcilePlayhead(current.items);
		return true;
	}

	undo(): void {
		if (this.undoStack.length === 0) return;
		const entry = this.undoStack[this.undoStack.length - 1];
		if (!entry) return;
		const previousItems = timelineStore.items;
		restoreSnapshot(entry.beforeSnapshot, entry.afterSnapshot.sequenceRegistry, {
			preserveView: true
		});
		this.reconcilePlayhead(previousItems);
		this.undoStack = this.undoStack.slice(0, -1);
		this.redoStack = [...this.redoStack, entry];
		logger.debug(`undo ${entry.command.type}`);
	}

	redo(): void {
		if (this.redoStack.length === 0) return;
		const entry = this.redoStack[this.redoStack.length - 1];
		if (!entry) return;
		const previousItems = timelineStore.items;
		restoreSnapshot(entry.afterSnapshot, entry.beforeSnapshot.sequenceRegistry, {
			preserveView: true
		});
		this.reconcilePlayhead(previousItems);
		this.redoStack = this.redoStack.slice(0, -1);
		this.undoStack = [...this.undoStack, entry];
		logger.debug(`redo ${entry.command.type}`);
	}

	clearHistory(): void {
		this.undoStack = [];
		this.redoStack = [];
		this.contextHistory.clear();
		this.activeContext = 'root';
		this.executing = false;
	}

	setActiveContext(context: string | null): void {
		const key = context ?? 'root';
		if (key === this.activeContext) return;
		this.contextHistory.set(this.activeContext, {
			undoStack: [...this.undoStack],
			redoStack: [...this.redoStack]
		});
		const next = this.contextHistory.get(key);
		this.undoStack = next ? [...next.undoStack] : [];
		this.redoStack = next ? [...next.redoStack] : [];
		this.activeContext = key;
	}

	removeContext(context: string): void {
		this.contextHistory.delete(context);
	}

	/** Collects the commands added from now until `stop`, in whichever sequence they are added. */
	recordAdded() {
		const added: TimelineCommand[] = [];
		this.recorders.add(added);
		const commands: readonly TimelineCommand[] = added;
		return { commands, stop: () => this.recorders.delete(added) };
	}

	/** Adds payload to these commands, so the author of an edit can find them after undo and redo. */
	tag(commands: readonly TimelineCommand[], payload: Record<string, CommandPayloadValue>): void {
		if (commands.length === 0) return;
		const wanted = new Set(commands);
		const tagged = (stack: CommandEntry[]) =>
			stack.map((entry) =>
				wanted.has(entry.command)
					? {
							...entry,
							command: { ...entry.command, payload: { ...entry.command.payload, ...payload } }
						}
					: entry
			);
		this.undoStack = tagged(this.undoStack);
		this.redoStack = tagged(this.redoStack);
		for (const [context, { undoStack, redoStack }] of this.contextHistory)
			this.contextHistory.set(context, {
				undoStack: tagged(undoStack),
				redoStack: tagged(redoStack)
			});
	}

	getLastCommandType(): string | null {
		return this.undoStack[this.undoStack.length - 1]?.command.type ?? null;
	}
}

export const commandHistory = new CommandHistory();

export function execute<T>(
	commandType: string,
	action: () => T,
	payload?: Record<string, CommandPayloadValue>
): T {
	return commandHistory.execute({ type: commandType, payload }, action);
}

/** Roll back the whole transaction when any nested action reports failure. */
export function executeAtomicBoolean(
	commandType: string,
	action: () => boolean,
	payload?: Record<string, CommandPayloadValue>
): boolean {
	return commandHistory.execute({ type: commandType, payload }, action, Boolean);
}
