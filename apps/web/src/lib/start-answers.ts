import { version } from '$app/env';
import {
	appBrandingQueryKey,
	bootstrapOpensWorkspace,
	openPostBootstrapQueryKeys,
	openPostQueryKeys,
	schedulingQueryKeys,
	themeQueryKeys,
	voiceProfileQueryKeys,
	workspaceSettingsQueryKeys,
	type AppBootstrap,
	type NextPostingSlot
} from '@openpost/query-catalog';
import { queryClient } from '#lib/query/client.ts';
import { readLocalStorage, removeLocalStorage, writeLocalStorage } from '#lib/safe-storage.ts';

// The app opens with the answers this browser had last, and the server's own answers correct them
// a moment later. They belong to one build, because another one may expect another shape, and to
// one workspace. Signing out removes them.
const KEY = 'openpost-start-answers';
const KEPT_FOR_MS = 7 * 24 * 60 * 60 * 1000;

interface StartAnswers {
	version: string;
	workspace: string;
	savedAt: number;
	bootstrap: AppBootstrap;
	answers: [key: readonly unknown[], data: unknown][];
}

/** What the shell and an empty new post show. */
function startQueryKeys(workspaceId: string): (readonly unknown[])[] {
	return [
		openPostQueryKeys.accounts(workspaceId),
		openPostQueryKeys.socialSets(workspaceId),
		openPostQueryKeys.capabilities(),
		voiceProfileQueryKeys.list(workspaceId),
		schedulingQueryKeys.nextPostingSlot(workspaceId),
		workspaceSettingsQueryKeys.setup(workspaceId),
		appBrandingQueryKey(workspaceId),
		themeQueryKeys.resolved(workspaceId, 'light'),
		themeQueryKeys.resolved(workspaceId, 'dark')
	];
}

let lastSaved: unknown[] = [];

export function rememberStartAnswers(workspaceId: string): void {
	const bootstrap = queryClient
		.getQueriesData<AppBootstrap>({ queryKey: openPostBootstrapQueryKeys.appRoot() })
		.map(([, data]) => data)
		.findLast((data) => bootstrapOpensWorkspace(data, workspaceId));
	if (!bootstrap) return;
	const answers = startQueryKeys(workspaceId).flatMap((key): StartAnswers['answers'] => {
		const data = queryClient.getQueryData(key);
		return data === undefined ? [] : [[key, data]];
	});
	const saved = [bootstrap, ...answers.map(([, data]) => data)];
	if (saved.length === lastSaved.length && saved.every((data, index) => data === lastSaved[index]))
		return;
	lastSaved = saved;
	const kept: StartAnswers = {
		version,
		workspace: workspaceId,
		savedAt: Date.now(),
		bootstrap,
		answers
	};
	writeLocalStorage(KEY, JSON.stringify(kept));
}

export function forgetStartAnswers(): void {
	lastSaved = [];
	removeLocalStorage(KEY);
}

/** Opens with last time's answers. The caller confirms the session with the server afterwards. */
export function restoreStartAnswers(workspaceId: string): boolean {
	const kept = readStartAnswers();
	if (
		kept?.version !== version ||
		kept.workspace !== workspaceId ||
		Date.now() - kept.savedAt > KEPT_FOR_MS ||
		!bootstrapOpensWorkspace(kept.bootstrap, workspaceId)
	) {
		forgetStartAnswers();
		return false;
	}
	queryClient.setQueryData(openPostBootstrapQueryKeys.app(workspaceId), kept.bootstrap);
	const slotKey = JSON.stringify(schedulingQueryKeys.nextPostingSlot(workspaceId));
	for (const [key, data] of kept.answers) {
		// A time that has passed is no longer the next one.
		// SAFETY: this key only ever holds the next posting slot.
		if (JSON.stringify(key) === slotKey && !isAhead(data as NextPostingSlot)) continue;
		// Old from the start, so whatever shows it also asks the server again.
		queryClient.setQueryData(key, data, { updatedAt: 0 });
	}
	return true;
}

function isAhead(slot: NextPostingSlot): boolean {
	return Boolean(slot.slot_time) && Date.parse(slot.slot_time) > Date.now();
}

function readStartAnswers(): StartAnswers | undefined {
	const stored = readLocalStorage(KEY);
	if (!stored) return undefined;
	try {
		// SAFETY: only rememberStartAnswers writes this key, and the version check covers its shape.
		return JSON.parse(stored) as StartAnswers;
	} catch {
		return undefined;
	}
}
