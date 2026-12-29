import type { Finding } from '@openpost/query-catalog';
import { z } from 'zod';
import {
	readSessionStorage,
	removeSessionStorage,
	writeSessionStorage
} from '#lib/safe-storage.ts';
import { auth } from '#lib/stores/auth.ts';
import { findingKey } from './findings.ts';
import { findingKinds } from './labels.ts';

const limit = 6;
const opened = z.looseObject({
	kind: z.enum(findingKinds),
	id: z.string(),
	title: z.string(),
	occurred_at: z.string(),
	excerpt: z.array(z.object({ text: z.string(), match: z.boolean().optional() }))
});
// This class writes the values from a Finding, so the check only has to guard other data.
const saved = z.array(z.custom<Finding>((value) => opened.safeParse(value).success));

/** What someone opened from a search in this tab, newest first, for one person and Workspace. */
class RecentFindings {
	#items = $state.raw<readonly Finding[]>([]);
	#key = '';

	/** The results opened in this Workspace. Call `use` first. */
	get items() {
		return this.#items;
	}

	use(workspaceId: string) {
		const actor = auth.captureIdentity()?.userID;
		const key = actor && workspaceId ? `openpost:search:${actor}:${workspaceId}` : '';
		if (key === this.#key) return;
		this.#key = key;
		this.#items = key ? this.#read(key) : [];
	}

	remember(finding: Finding) {
		if (!this.#key) return;
		this.#items = [
			finding,
			...this.#items.filter((item) => findingKey(item) !== findingKey(finding))
		].slice(0, limit);
		writeSessionStorage(this.#key, JSON.stringify(this.#items));
	}

	#read(key: string): readonly Finding[] {
		try {
			const parsed = saved.safeParse(JSON.parse(readSessionStorage(key) ?? '[]'));
			if (parsed.success) return parsed.data.slice(0, limit);
		} catch {
			// Fall through to forget it.
		}
		removeSessionStorage(key);
		return [];
	}
}

export const recentFindings = new RecentFindings();
