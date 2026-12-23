/**
 * What the workspace holds, under the commands. From two characters the palette asks the server
 * once typing pauses. Rows already shown are narrowed by each new letter until its answer
 * arrives, and an answer never moves a row someone is already choosing from. Editors show no
 * results, so their own commands keep the list.
 */
import { goto } from '$app/navigation';
import { page } from '$app/state';
import { searchQueryOptions, type Finding, type FindingGroup } from '@openpost/query-catalog';
import { createQuery } from '@tanstack/svelte-query';
import { untrack } from 'svelte';
import { isEditorRoute } from '#lib/app-navigation.ts';
import { resolveAppPath } from '#lib/app-path.ts';
import { m } from '#lib/paraglide/messages.js';
import { createDelayedVisibility } from '#lib/query/presentation.svelte.ts';
import { searchQueryAPI } from '#lib/query/search.ts';
import { findingKey, joinFindings, narrowFindings } from '#lib/search/findings.ts';
import { kindLabel } from '#lib/search/labels.ts';
import { openFinding } from '#lib/search/open-finding.ts';
import { recentFindings } from '#lib/search/recent-findings.svelte.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import {
	commandPalette,
	registerCommandProvider,
	type CommandPaletteGroup,
	type CommandPaletteItem
} from './palette-store.svelte';

const minLength = 2;
const pauseMs = 120;
/** The best kind shows more, and every other kind enough to notice it. */
const firstGroupRows = 4;
const otherGroupRows = 2;

const findingItem = (finding: Finding): CommandPaletteItem => ({
	id: findingKey(finding),
	label: finding.title,
	finding,
	enterLabel: m.video_editor_export_open(),
	run: () => openFinding(finding)
});

const seeAllId = 'found:all';

/** Call from a component's initialisation. `chosen` is the row someone moved to, if any. */
export function registerFoundCommands(chosen: () => string) {
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const text = $derived(commandPalette.query.trim());
	const active = $derived(
		commandPalette.isOpen &&
			!commandPalette.planningDraft &&
			text.length >= minLength &&
			Boolean(workspaceId) &&
			!isEditorRoute(page.url.pathname)
	);

	let asked = $state('');
	$effect(() => {
		const next = active ? text : '';
		const timer = setTimeout(() => (asked = next), next ? pauseMs : 0);
		return () => clearTimeout(timer);
	});
	const answer = createQuery(() => ({
		...searchQueryOptions(searchQueryAPI, workspaceId, { text: asked, limit: firstGroupRows }),
		enabled: active && asked === text
	}));
	const current = $derived(active && asked === text ? answer : null);

	let shown = $state.raw<{ scope: string; text: string; groups: readonly FindingGroup[] }>({
		scope: '',
		text: '',
		groups: []
	});
	const groups = $derived.by(() => {
		if (!active || shown.scope !== workspaceId) return [];
		return shown.text === text ? shown.groups : narrowFindings(shown.groups, text);
	});
	$effect(() => {
		const data = current?.data;
		if (!data) return;
		untrack(() => {
			const limited = data.groups.map((group, index) => ({
				...group,
				results: group.results.slice(0, index === 0 ? firstGroupRows : otherGroupRows)
			}));
			const kept = chosen();
			// Rows added above the last one would push it away, so choosing it holds the list.
			const next = kept === seeAllId ? groups : kept ? joinFindings(groups, limited) : limited;
			shown = { scope: workspaceId, text, groups: next };
		});
	});
	$effect(() => {
		if (!active) shown = { scope: '', text: '', groups: [] };
	});

	// Opened before: the palette lists these under Recent, beside recent commands.
	$effect(() => recentFindings.use(workspaceId));
	$effect(() =>
		registerCommandProvider('opened-before', () => {
			if (commandPalette.query.trim() || isEditorRoute(page.url.pathname)) return [];
			const items = recentFindings.items.map((finding) => ({
				...findingItem(finding),
				searchOnly: true
			}));
			return items.length ? [{ id: 'opened-before', heading: m.common_search(), items }] : [];
		})
	);

	const waiting = createDelayedVisibility(() => active && !current?.data && !current?.isError, 400);
	const empty = $derived(Boolean(current?.data && !current.data.groups.length));
	const openAll = (query: string) => goto(resolveAppPath(`/search?q=${encodeURIComponent(query)}`));
	// It waits for the first answer, so results never take its place under the pointer.
	const seeAll = $derived.by((): CommandPaletteItem | null => {
		if (!active || empty || !(groups.length || current?.data || current?.isError)) return null;
		const query = text;
		return {
			id: seeAllId,
			label: m.search_see_all({ query }),
			icon: 'search',
			passing: true,
			run: () => openAll(query)
		};
	});

	return {
		/** The palette is also searching the workspace for this text. */
		get active() {
			return active;
		},
		get groups(): CommandPaletteGroup[] {
			return groups.map((group) => ({
				id: `found:${group.kind}`,
				heading: kindLabel(group.kind),
				items: group.results.map(findingItem)
			}));
		},
		get seeAll() {
			return seeAll;
		},
		openAll,
		/** One quiet line under the results, for anything they do not say themselves. */
		get note(): string {
			if (!active) return '';
			if (current?.isError) return m.search_failed();
			if (empty) return m.engagement_search_empty_title({ query: text });
			if (current?.data?.close) return m.search_close({ query: text });
			return waiting.current ? m.editor_searching() : '';
		}
	};
}
