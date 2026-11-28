<script lang="ts">
	import { onMount } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { ThemeIcon } from '$lib/themes/icons';
	import {
		EDITOR_SHORTCUT_GROUPS,
		EDITOR_SHORTCUT_DEFINITIONS,
		browserShortcutConflict,
		createShortcutImportReview,
		createShortcutPreset,
		findShortcutConflicts,
		formatShortcutBindingWithLabels,
		hasShortcutPrimaryToken,
		parseShortcutPreset,
		splitShortcutBinding,
		shortcutBindingFromEvent,
		type EditorShortcutGroup,
		type EditorShortcutId,
		type EditorShortcutSection,
		type EditorShortcutOverrideMap,
		type ShortcutImportReview
	} from '@openpost/editor-shared/settings';
	import {
		keyboardLayoutLabelForToken,
		loadKeyboardLayoutMap,
		type KeyboardLayoutApi
	} from '$lib/video-editor/settings/keyboard-layout';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { shortcutCommandLabels } from '$lib/video-editor/commands/shortcut-labels';

	type Filter = 'all' | 'custom' | 'conflicts' | 'unassigned';
	type Feedback = { tone: 'success' | 'error'; text: string };
	type KeyboardKey = { token: string; width?: number };

	const KEYBOARD_ROWS: readonly (readonly KeyboardKey[])[] = [
		[
			{ token: 'backquote' },
			...Array.from({ length: 10 }, (_, index) => ({ token: String((index + 1) % 10) })),
			{ token: 'minus' },
			{ token: 'equal' },
			{ token: 'backspace', width: 2 }
		],
		[
			{ token: 'tab', width: 1.5 },
			...'qwertyuiop'.split('').map((token) => ({ token })),
			{ token: 'bracketleft' },
			{ token: 'bracketright' },
			{ token: 'backslash', width: 1.5 }
		],
		[
			{ token: 'shift', width: 1.75 },
			...'asdfghjkl'.split('').map((token) => ({ token })),
			{ token: 'semicolon' },
			{ token: 'quote' },
			{ token: 'enter', width: 2.25 }
		],
		[
			{ token: 'mod', width: 1.5 },
			{ token: 'alt', width: 1.5 },
			...'zxcvbnm'.split('').map((token) => ({ token })),
			{ token: 'comma' },
			{ token: 'period' },
			{ token: 'slash' },
			{ token: 'space', width: 3 }
		],
		[
			{ token: 'home', width: 1.5 },
			{ token: 'end', width: 1.5 },
			{ token: 'delete', width: 1.5 },
			{ token: 'left' },
			{ token: 'down' },
			{ token: 'up' },
			{ token: 'right' }
		]
	];
	const MODIFIER_TOKENS = new Set(['mod', 'alt', 'shift']);

	let search = $state('');
	let filter = $state<Filter>('all');
	let captureId = $state<EditorShortcutId | null>(null);
	let draftBinding = $state('');
	let feedback = $state<Feedback | null>(null);
	let confirmReset = $state(false);
	let importInput = $state<HTMLInputElement | null>(null);
	let layoutMap = $state<ReadonlyMap<string, string> | null>(null);
	let layoutStatus = $state<'loading' | 'native' | 'fallback'>('loading');
	let keyboardToken = $state<string | null>(null);
	let pendingImport = $state<ShortcutImportReview | null>(null);
	let undoImportOverrides = $state<EditorShortcutOverrideMap | null>(null);

	onMount(() => {
		let cancelled = false;
		// SAFETY: Keyboard Map is an optional Chromium API, so the extended field may be absent.
		const keyboard = (navigator as Navigator & { keyboard?: KeyboardLayoutApi }).keyboard;
		void loadKeyboardLayoutMap(keyboard).then((map) => {
			if (cancelled) return;
			layoutMap = map;
			layoutStatus = map ? 'native' : 'fallback';
		});
		return () => {
			cancelled = true;
		};
	});

	function formatBinding(binding: string): string {
		return formatShortcutBindingWithLabels(binding, {
			labelForToken: (token) => keyboardLayoutLabelForToken(layoutMap, token)
		});
	}

	const sectionLabels = {
		playback: m.video_editor_shortcuts_section_playback,
		editing: m.video_editor_shortcuts_section_editing,
		timeline: m.video_editor_shortcuts_section_timeline,
		project: m.video_editor_shortcuts_section_project
	} satisfies Record<EditorShortcutSection, () => string>;
	const sectionOrder: EditorShortcutSection[] = ['playback', 'editing', 'timeline', 'project'];
	const filters: Array<{ id: Filter; label: () => string }> = [
		{ id: 'all', label: m.video_editor_shortcuts_filter_all },
		{ id: 'custom', label: m.video_editor_shortcuts_filter_custom },
		{ id: 'conflicts', label: m.video_editor_shortcuts_filter_conflicts },
		{ id: 'unassigned', label: m.video_editor_shortcuts_filter_unassigned }
	];

	const captureConflicts = $derived(
		captureId && draftBinding
			? findShortcutConflicts(keyboardShortcuts.bindings, draftBinding, captureId)
			: []
	);
	const captureBrowserConflict = $derived(
		draftBinding ? browserShortcutConflict(draftBinding) : null
	);

	function hasConflict(id: EditorShortcutId): boolean {
		return (
			findShortcutConflicts(keyboardShortcuts.bindings, keyboardShortcuts.bindings[id], id).length >
			0
		);
	}

	function commandsForToken(token: string): EditorShortcutId[] {
		return EDITOR_SHORTCUT_DEFINITIONS.flatMap(({ id }) =>
			splitShortcutBinding(keyboardShortcuts.bindings[id]).includes(token) ? [id] : []
		);
	}

	function keyboardKeyLabel(token: string): string {
		return formatBinding(token);
	}

	function keyboardKeyAriaLabel(token: string): string {
		const commands = commandsForToken(token).map((id) => shortcutCommandLabels[id]());
		return commands.length > 0
			? `${keyboardKeyLabel(token)}: ${commands.join(', ')}`
			: keyboardKeyLabel(token);
	}

	function filterCount(id: Exclude<Filter, 'all'>): number {
		return EDITOR_SHORTCUT_DEFINITIONS.filter(({ id: commandId }) => {
			if (id === 'custom') return commandId in keyboardShortcuts.overrides;
			if (id === 'unassigned') return keyboardShortcuts.bindings[commandId] === '';
			return hasConflict(commandId);
		}).length;
	}

	const visibleDefinitions = $derived.by(() => {
		const query = search.trim().toLowerCase();
		return EDITOR_SHORTCUT_DEFINITIONS.filter((definition) => {
			const { id } = definition;
			if (filter === 'custom' && !(id in keyboardShortcuts.overrides)) return false;
			if (filter === 'conflicts' && !hasConflict(id)) return false;
			if (filter === 'unassigned' && keyboardShortcuts.bindings[id] !== '') return false;
			if (
				keyboardToken &&
				!splitShortcutBinding(keyboardShortcuts.bindings[id]).includes(keyboardToken)
			)
				return false;
			if (!query) return true;
			return [
				shortcutCommandLabels[id](),
				sectionLabels[definition.section](),
				formatBinding(keyboardShortcuts.bindings[id]),
				formatBinding(keyboardShortcuts.defaultBinding(id))
			].some((value) => value.toLowerCase().includes(query));
		});
	});

	function groupsFor(section: EditorShortcutSection): readonly EditorShortcutGroup[] {
		const visibleIds = new Set(visibleDefinitions.map(({ id }) => id));
		return EDITOR_SHORTCUT_GROUPS.filter(
			(group) =>
				group.section === section &&
				[group.primaryId, ...group.alternateIds].some((id) => visibleIds.has(id))
		);
	}

	function clearImportUndo(): void {
		undoImportOverrides = null;
	}

	function beginCapture(id: EditorShortcutId): void {
		clearImportUndo();
		captureId = id;
		draftBinding = '';
		feedback = null;
	}

	function cancelCapture(): void {
		captureId = null;
		draftBinding = '';
	}

	function captureKeydown(event: KeyboardEvent): void {
		if (!captureId) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		if (event.key === 'Escape') {
			cancelCapture();
			return;
		}
		const binding = shortcutBindingFromEvent(event);
		if (binding && hasShortcutPrimaryToken(binding)) draftBinding = binding;
	}

	function applyCapture(replace: boolean): void {
		if (!captureId || !draftBinding) return;
		if (captureConflicts.length > 0 && !replace) return;
		const next = { ...keyboardShortcuts.overrides };
		if (replace) for (const id of captureConflicts) next[id] = '';
		next[captureId] = draftBinding;
		keyboardShortcuts.replaceOverrides(next);
		cancelCapture();
	}

	function unbind(id: EditorShortcutId): void {
		clearImportUndo();
		keyboardShortcuts.unbind(id);
		if (captureId === id) cancelCapture();
	}

	function reset(id: EditorShortcutId): void {
		clearImportUndo();
		keyboardShortcuts.resetBinding(id);
		if (captureId === id) cancelCapture();
	}

	async function importPreset(file: File): Promise<void> {
		try {
			const result = parseShortcutPreset(JSON.parse(await file.text()));
			pendingImport = createShortcutImportReview(result, keyboardShortcuts.overrides);
			feedback = null;
		} catch {
			pendingImport = null;
			feedback = { tone: 'error', text: m.video_editor_shortcuts_import_failed() };
		}
	}

	function applyPendingImport(): void {
		if (!pendingImport || pendingImport.conflicts.length > 0) return;
		undoImportOverrides = { ...keyboardShortcuts.overrides };
		keyboardShortcuts.replaceOverrides(pendingImport.result.overrides);
		feedback = {
			tone: 'success',
			text: [
				m.video_editor_shortcuts_imported({ count: pendingImport.result.importedCount }),
				pendingImport.result.ignoredCount > 0
					? m.video_editor_shortcuts_import_ignored({
							count: pendingImport.result.ignoredCount
						})
					: ''
			]
				.filter(Boolean)
				.join(' ')
		};
		pendingImport = null;
	}

	function undoImport(): void {
		if (!undoImportOverrides) return;
		keyboardShortcuts.replaceOverrides(undoImportOverrides);
		undoImportOverrides = null;
		feedback = { tone: 'success', text: m.video_editor_shortcuts_import_undone() };
	}

	function exportPreset(): void {
		const document = createShortcutPreset(keyboardShortcuts.overrides);
		const name = `openpost-shortcuts-${document.exportedAt.slice(0, 10)}.json`;
		const url = URL.createObjectURL(
			new Blob([JSON.stringify(document, null, 2)], { type: 'application/json' })
		);
		const anchor = window.document.createElement('a');
		anchor.href = url;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(url);
		feedback = { tone: 'success', text: m.video_editor_shortcuts_exported({ name }) };
	}

	function resetAll(): void {
		clearImportUndo();
		keyboardShortcuts.resetAll();
		confirmReset = false;
		cancelCapture();
		feedback = { tone: 'success', text: m.video_editor_shortcuts_reset_done() };
	}
</script>

<svelte:window onkeydowncapture={captureKeydown} />

<section class="space-y-4" data-editor-shortcuts-disabled aria-labelledby="shortcut-settings-title">
	<div class="flex flex-wrap items-start justify-between gap-3">
		<div>
			<h3 id="shortcut-settings-title" class="text-sm font-medium">
				{m.video_editor_settings_shortcuts()}
			</h3>
			<p class="mt-1 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_shortcuts_description()}
			</p>
			{#if layoutStatus === 'fallback'}
				<p class="mt-1 max-w-lg text-xs leading-relaxed text-[var(--video-editor-muted)]">
					{m.video_editor_shortcuts_layout_fallback()}
				</p>
			{/if}
		</div>
		<div class="flex flex-wrap gap-1.5">
			<Input
				bind:ref={importInput}
				type="file"
				accept="application/json,.json"
				class="hidden"
				aria-hidden="true"
				tabindex={-1}
				onchange={(event) => {
					const file = event.currentTarget.files?.[0];
					if (file) void importPreset(file);
					event.currentTarget.value = '';
				}}
			/>
			<Button type="button" variant="outline" size="sm" onclick={() => importInput?.click()}>
				<ThemeIcon role="upload" class="size-3.5" />
				{m.video_editor_shortcuts_import()}
			</Button>
			<Button type="button" variant="outline" size="sm" onclick={exportPreset}>
				<ThemeIcon role="download" class="size-3.5" />
				{m.video_editor_shortcuts_export()}
			</Button>
		</div>
	</div>

	{#if feedback}
		<div
			class={`flex flex-wrap items-center justify-between gap-2 rounded-md border px-3 py-2 text-xs ${
				feedback.tone === 'error'
					? 'border-destructive/30 bg-destructive/10 text-destructive'
					: 'border-success/30 bg-success/10 text-success'
			}`}
			role="status"
		>
			<span>{feedback.text}</span>
			{#if undoImportOverrides}
				<Button type="button" variant="outline" size="sm" onclick={undoImport}>
					<ThemeIcon role="undo" class="size-3.5" />
					{m.video_editor_shortcuts_import_undo()}
				</Button>
			{/if}
		</div>
	{/if}

	{#if pendingImport}
		<div
			class="rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] p-3"
			role="group"
			aria-labelledby="shortcut-import-review-title"
		>
			<h4 id="shortcut-import-review-title" class="text-sm font-medium">
				{m.video_editor_shortcuts_import_review()}
			</h4>
			<p class="mt-1 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_shortcuts_import_review_description({
					count: pendingImport.changes.length
				})}
			</p>
			{#if pendingImport.conflicts.length > 0}
				<div class="mt-2 space-y-1 text-xs text-destructive" role="alert">
					<p>
						{m.video_editor_shortcuts_import_conflicts({ count: pendingImport.conflicts.length })}
					</p>
					{#each pendingImport.conflicts as conflict (formatBinding(conflict.binding))}
						<p>
							{formatBinding(conflict.binding)}:
							{conflict.ids.map((id) => shortcutCommandLabels[id]()).join(', ')}
						</p>
					{/each}
				</div>
			{/if}
			<div
				class="mt-3 max-h-40 space-y-1 overflow-y-auto rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-2"
			>
				{#each pendingImport.changes as change (change.id)}
					<div class="flex min-w-0 items-center justify-between gap-3 text-xs">
						<span class="min-w-0 flex-1 truncate">{shortcutCommandLabels[change.id]()}</span>
						<span class="shrink-0 text-[var(--video-editor-muted)] tabular-nums">
							<span class="line-through">{formatBinding(change.from)}</span>
							<span aria-hidden="true"> → </span>
							<span class="text-[var(--video-editor-text)]">{formatBinding(change.to)}</span>
						</span>
					</div>
				{/each}
			</div>
			<div class="mt-3 flex justify-end gap-2">
				<Button type="button" variant="ghost" size="sm" onclick={() => (pendingImport = null)}>
					{m.common_cancel()}
				</Button>
				<Button
					type="button"
					size="sm"
					disabled={pendingImport.conflicts.length > 0 || pendingImport.changes.length === 0}
					onclick={applyPendingImport}
				>
					{m.video_editor_shortcuts_import_apply()}
				</Button>
			</div>
		</div>
	{/if}

	<div class="overflow-x-auto pb-1">
		<div
			class="min-w-[760px] space-y-1 rounded-lg border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] p-2"
			role="group"
			aria-label={m.video_editor_shortcuts_keyboard()}
		>
			{#each KEYBOARD_ROWS as row, rowIndex (`keyboard-row-${rowIndex}`)}
				<div class="flex gap-1">
					{#each row as key (`${rowIndex}-${key.token}`)}
						{@const modifier = MODIFIER_TOKENS.has(key.token)}
						{@const commandCount = commandsForToken(key.token).length}
						{#if modifier}
							<span
								class="flex h-8 min-w-8 items-center justify-center rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2 font-mono text-xs text-[var(--video-editor-muted)]"
								style:flex-grow={key.width ?? 1}
								aria-hidden="true"
							>
								{keyboardKeyLabel(key.token)}
							</span>
						{:else}
							<button
								type="button"
								class="flex h-8 min-w-8 items-center justify-center rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2 font-mono text-xs text-[var(--video-editor-muted)] transition-colors hover:border-[var(--video-editor-focus)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--video-editor-focus)] data-[active=true]:border-[var(--video-editor-focus)] data-[active=true]:bg-[var(--video-editor-control-hover)] data-[active=true]:text-[var(--video-editor-focus)] data-[assigned=true]:text-[var(--video-editor-text)] motion-reduce:transition-none [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
								style:flex-grow={key.width ?? 1}
								data-active={keyboardToken === key.token}
								data-assigned={commandCount > 0}
								aria-pressed={keyboardToken === key.token}
								aria-label={keyboardKeyAriaLabel(key.token)}
								title={keyboardKeyAriaLabel(key.token)}
								onclick={() => (keyboardToken = keyboardToken === key.token ? null : key.token)}
							>
								{keyboardKeyLabel(key.token)}
							</button>
						{/if}
					{/each}
				</div>
			{/each}
		</div>
	</div>

	<div class="space-y-2">
		<Input
			bind:value={search}
			type="search"
			placeholder={m.video_editor_shortcuts_search()}
			aria-label={m.video_editor_shortcuts_search()}
		/>
		<div
			class="flex gap-1 overflow-x-auto pb-1"
			role="group"
			aria-label={m.video_editor_shortcuts_filter_label()}
		>
			{#each filters as item (item.id)}
				<button
					type="button"
					class="min-h-6 shrink-0 rounded-md border border-[var(--video-editor-border)] px-2.5 text-xs text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] data-[active=true]:border-[var(--video-editor-focus)] data-[active=true]:text-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
					data-active={filter === item.id}
					aria-pressed={filter === item.id}
					onclick={() => (filter = item.id)}
				>
					<span>{item.label()}</span>
					{#if item.id !== 'all'}
						<span class="ms-1 text-xs tabular-nums">{filterCount(item.id)}</span>
					{/if}
				</button>
			{/each}
		</div>
	</div>

	{#if captureId}
		<div
			class="rounded-lg border border-[var(--video-editor-focus)]/50 bg-[var(--video-editor-control)] p-3"
			role="group"
			aria-label={m.video_editor_shortcuts_change()}
		>
			<p class="text-sm font-medium">
				{m.video_editor_shortcuts_listening({ command: shortcutCommandLabels[captureId]() })}
			</p>
			<p class="mt-0.5 text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_shortcuts_listening_hint()}
			</p>
			{#if draftBinding}
				<p class="mt-3 text-xs">
					{m.video_editor_shortcuts_captured({
						binding: formatBinding(draftBinding)
					})}
				</p>
				{#if captureConflicts.length > 0}
					<p class="mt-1 text-xs text-warning-foreground" role="alert">
						{m.video_editor_shortcuts_conflict({
							command: captureConflicts.map((id) => shortcutCommandLabels[id]()).join(', ')
						})}
					</p>
				{/if}
				{#if captureBrowserConflict}
					<p class="mt-1 text-xs text-warning-foreground">
						{m.video_editor_shortcuts_browser_conflict({
							action: captureBrowserConflict.browserAction.toLowerCase()
						})}
					</p>
				{/if}
			{/if}
			<div class="mt-3 flex flex-wrap justify-end gap-2">
				<Button type="button" variant="ghost" size="sm" onclick={cancelCapture}>
					{m.video_editor_shortcuts_cancel()}
				</Button>
				{#if captureConflicts.length > 0}
					<Button
						type="button"
						size="sm"
						disabled={!draftBinding}
						onclick={() => applyCapture(true)}
					>
						{m.video_editor_shortcuts_replace()}
					</Button>
				{:else}
					<Button
						type="button"
						size="sm"
						disabled={!draftBinding}
						onclick={() => applyCapture(false)}
					>
						{m.video_editor_shortcuts_use()}
					</Button>
				{/if}
			</div>
		</div>
	{/if}

	<div
		class="divide-y divide-[var(--video-editor-border)] rounded-lg border border-[var(--video-editor-border)]"
	>
		{#each sectionOrder as section (section)}
			{@const groups = groupsFor(section)}
			{#if groups.length > 0}
				<div
					class="bg-[var(--video-editor-control)] px-3 py-2 text-xs font-medium tracking-wide text-[var(--video-editor-muted)] uppercase"
				>
					{sectionLabels[section]()}
				</div>
				{#if section === 'playback'}
					<p class="px-3 pt-3 text-xs text-[var(--video-editor-muted)]">
						{m.video_editor_shortcuts_playback_scope()}
					</p>
				{/if}
				{#each groups as group (group.primaryId)}
					{@const ids = [group.primaryId, ...group.alternateIds]}
					<div
						class="flex flex-col gap-3 px-3 py-3 lg:flex-row lg:items-start"
						role="group"
						aria-label={shortcutCommandLabels[group.primaryId]()}
					>
						<div class="min-w-0 lg:w-48 lg:shrink-0">
							<div class="flex flex-wrap items-center gap-1.5">
								<span class="text-sm">{shortcutCommandLabels[group.primaryId]()}</span>
								{#if ids.some((id) => id in keyboardShortcuts.overrides)}
									<span
										class="rounded border border-[var(--video-editor-focus)]/40 px-1.5 py-0.5 text-xs text-[var(--video-editor-focus)] uppercase"
									>
										{m.video_editor_shortcuts_custom()}
									</span>
								{/if}
							</div>
						</div>
						<div class="grid min-w-0 flex-1 gap-2 sm:grid-cols-2">
							{#each ids as id, index (id)}
								{@const binding = keyboardShortcuts.bindings[id]}
								<div
									class="min-w-0 rounded-md border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] p-2"
								>
									<div class="flex items-center justify-between gap-2">
										<span class="text-xs text-[var(--video-editor-muted)]">
											{index === 0
												? m.video_editor_shortcuts_primary()
												: m.video_editor_shortcuts_alternate()}
										</span>
										<kbd
											class="min-w-0 truncate rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-2 py-1 font-mono text-xs text-[var(--video-editor-text)]"
										>
											{binding ? formatBinding(binding) : m.video_editor_shortcuts_unassigned()}
										</kbd>
									</div>
									<div class="mt-2 flex flex-wrap justify-end gap-1.5">
										<Button
											type="button"
											variant="outline"
											size="sm"
											onclick={() => beginCapture(id)}
										>
											{m.video_editor_shortcuts_change()}
										</Button>
										<Button type="button" variant="ghost" size="sm" onclick={() => unbind(id)}>
											{m.video_editor_shortcuts_unbind()}
										</Button>
										{#if id in keyboardShortcuts.overrides}
											<Button type="button" variant="ghost" size="sm" onclick={() => reset(id)}>
												{m.video_editor_shortcuts_reset_one()}
											</Button>
										{/if}
									</div>
								</div>
							{/each}
						</div>
					</div>
				{/each}
			{/if}
		{/each}
		{#if visibleDefinitions.length === 0}
			<p class="px-3 py-8 text-center text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_shortcuts_no_results()}
			</p>
		{/if}
	</div>

	<div
		class="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--video-editor-border)] pt-3"
	>
		{#if confirmReset}
			<span class="me-auto text-xs text-[var(--video-editor-muted)]">
				{m.video_editor_shortcuts_reset_confirm()}
			</span>
			<Button type="button" variant="ghost" size="sm" onclick={() => (confirmReset = false)}>
				{m.common_cancel()}
			</Button>
			<Button type="button" variant="destructive" size="sm" onclick={resetAll}>
				{m.video_editor_shortcuts_reset_all()}
			</Button>
		{:else}
			<Button type="button" variant="ghost" size="sm" onclick={() => (confirmReset = true)}>
				<ThemeIcon role="undo" class="size-3.5" />
				{m.video_editor_shortcuts_reset_all()}
			</Button>
		{/if}
	</div>
</section>
