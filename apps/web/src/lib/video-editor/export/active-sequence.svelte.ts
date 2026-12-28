import { editorSession } from '../editor.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { captureSnapshot } from '../timeline/commands/snapshot.svelte';
import { createExportableSequences, type ExportableSequence } from './exportable-sequences';

/** The open sequence as the exporter sees it, as it is now. */
export function activeExportableSequence(): ExportableSequence | null {
	if (!editorSession.project) return null;
	const activeId = sequenceStore.activeSequenceId;
	return (
		createExportableSequences(
			$state.snapshot(editorSession.project),
			captureSnapshot(),
			activeId
		).find((entry) => entry.id === activeId) ?? null
	);
}
