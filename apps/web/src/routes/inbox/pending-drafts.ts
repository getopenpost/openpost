import { auth } from '#lib/stores/auth.ts';

/**
 * KeptMap survives reloads. While a write is in flight, a remounted inbox must also
 * share its current maps and locks, or the older response can overwrite new drafts.
 * Release the reference as soon as the last write settles.
 */
export function pendingDrafts<T>(create: (workspaceId: string) => T) {
	const pending = new Map<string, { state: T; writes: number }>();
	return (workspaceId: string) => {
		const identity = auth.captureIdentity();
		const key = JSON.stringify([identity?.userID, identity?.epoch, workspaceId]);
		const entry = pending.get(key) ?? { state: create(workspaceId), writes: 0 };
		return {
			state: entry.state,
			retain() {
				entry.writes++;
				pending.set(key, entry);
				return () => {
					if (--entry.writes === 0) pending.delete(key);
				};
			}
		};
	};
}
