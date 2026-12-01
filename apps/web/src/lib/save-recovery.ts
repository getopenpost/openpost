import { auth } from '#lib/stores/auth.ts';

type SessionSource = Pick<typeof auth, 'subscribe'>;

/**
 * Calls `resume` when a save that failed for a temporary reason can run again:
 * the browser comes back online, or the person signs in again after their
 * session ended. Autosave owners use it to retry pending work without a click.
 */
export function onSaveRecovery(
	resume: () => void,
	{ session = auth, target = window }: { session?: SessionSource; target?: Window } = {}
): () => void {
	let expired = false;
	const unsubscribe = session.subscribe((state) => {
		if (state.sessionExpired) {
			expired = true;
			return;
		}
		if (expired && state.isAuthenticated) {
			expired = false;
			resume();
		}
	});
	const handleOnline = () => resume();
	target.addEventListener('online', handleOnline);
	return () => {
		unsubscribe();
		target.removeEventListener('online', handleOnline);
	};
}
