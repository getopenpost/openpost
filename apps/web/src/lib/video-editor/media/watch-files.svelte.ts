import { untrack } from 'svelte';
import { editorSession } from '../editor.svelte';
import { mediaRecovery } from './media-recovery.svelte';

/** Checks a project's files when it opens, and those saved again when the person comes back. */
export function watchProjectFiles(projectId: () => string): void {
	const opened = $derived(
		!editorSession.loading && !editorSession.loadError && editorSession.project?.id === projectId()
	);
	$effect(() => {
		if (!opened) {
			untrack(() => mediaRecovery.reset());
			return;
		}
		// In the background, so opening a project never waits for its files.
		untrack(() => void mediaRecovery.refresh());
		const comeBack = () => {
			if (document.visibilityState === 'hidden') return;
			void import('./refresh-changed-media')
				.then(({ refreshChangedMediaOnFocus }) => refreshChangedMediaOnFocus())
				.catch(() => undefined);
		};
		window.addEventListener('focus', comeBack);
		document.addEventListener('visibilitychange', comeBack);
		return () => {
			window.removeEventListener('focus', comeBack);
			document.removeEventListener('visibilitychange', comeBack);
		};
	});
}
