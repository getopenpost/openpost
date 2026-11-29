<script lang="ts">
	/*
	 * Keyboard shortcuts dialog: drawn keyboard with modifier layers, the
	 * selected command, and a dense command list.
	 * Adapted from FreeCut (MIT), src/features/settings/components/hotkey-editor.tsx.
	 */
	import { onMount } from 'svelte';
	import { m } from '$lib/paraglide/messages';
	import * as Dialog from '$lib/components/ui/dialog';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import SegmentedControl from '$lib/components/editor-density/segmented-control.svelte';
	import { ThemeIcon } from '$lib/themes/icons';
	import {
		browserShortcutConflict,
		createShortcutImportReview,
		createShortcutPreset,
		findShortcutConflicts,
		formatShortcutBindingWithLabels,
		hasShortcutPrimaryToken,
		parseShortcutPreset,
		shortcutBindingFromEvent,
		splitShortcutBinding,
		type EditorShortcutGroup,
		type EditorShortcutId,
		type EditorShortcutOverrideMap,
		type EditorShortcutSection,
		type ShortcutImportReview
	} from '@openpost/editor-shared/settings';
	import {
		keyboardLayoutLabelForToken,
		loadKeyboardLayoutMap,
		type KeyboardLayoutApi
	} from '$lib/video-editor/settings/keyboard-layout';
	import { keyboardShortcuts } from '$lib/video-editor/settings/keyboard-shortcuts.svelte';
	import { shortcutCommandLabels } from '$lib/video-editor/commands/shortcut-labels';
	import ShortcutKeyboard from './shortcut-keyboard.svelte';
	import {
		SHORTCUT_MODIFIERS,
		bindingParts,
		commandsByKeyOnLayer,
		conflictingShortcutIds,
		keyboardRows,
		layerBinding,
		shortcutGroup,
		shortcutSection,
		visibleShortcutGroups,
		type ShortcutFilter,
		type ShortcutModifier
	} from './keyboard-shortcuts-model';

	let { open = $bindable(false) }: { open?: boolean } = $props();

	type Feedback = { tone: 'success' | 'error'; text: string };

	const SECTION_ORDER: EditorShortcutSection[] = ['playback', 'editing', 'timeline', 'project'];
	const SECTION_LABELS = {
		playback: m.video_editor_shortcuts_section_playback,
		editing: m.video_editor_shortcuts_section_editing,
		timeline: m.video_editor_shortcuts_section_timeline,
		project: m.video_editor_shortcuts_section_project
	} satisfies Record<EditorShortcutSection, () => string>;
	// Group palette from the theme's chart tokens, so keys follow the theme.
	const SECTION_COLORS = {
		playback: 'var(--chart-3)',
		editing: 'var(--chart-1)',
		timeline: 'var(--chart-2)',
		project: 'var(--chart-4)'
	} satisfies Record<EditorShortcutSection, string>;

	const mac = /mac|iphone|ipad/i.test(
		globalThis.navigator?.platform || globalThis.navigator?.userAgent || ''
	);
	const rows = keyboardRows(mac);
	const LAYER_MODIFIERS: readonly ShortcutModifier[] = ['shift', 'mod', 'alt'];

	let layoutMap = $state.raw<ReadonlyMap<string, string> | null>(null);
	let layoutFallback = $state(false);
	let layer = $state.raw<ShortcutModifier[]>([]);
	let selectedId = $state<EditorShortcutId>('PLAY_PAUSE');
	let captureId = $state<EditorShortcutId | null>(null);
	let draftBinding = $state('');
	let search = $state('');
	let filter = $state<ShortcutFilter>('all');
	let keyFilter = $state<string | null>(null);
	let feedback = $state<Feedback | null>(null);
	let confirmReset = $state(false);
	let importInput = $state<HTMLInputElement | null>(null);
	let pendingImport = $state.raw<ShortcutImportReview | null>(null);
	let undoImportOverrides = $state.raw<EditorShortcutOverrideMap | null>(null);

	onMount(() => {
		let cancelled = false;
		// SAFETY: Keyboard Map is an optional Chromium API, so the extended field may be absent.
		const keyboard = (navigator as Navigator & { keyboard?: KeyboardLayoutApi }).keyboard;
		void loadKeyboardLayoutMap(keyboard).then((map) => {
			if (cancelled) return;
			layoutMap = map;
			layoutFallback = map === null;
		});
		return () => {
			cancelled = true;
		};
	});

	const bindings = $derived(keyboardShortcuts.bindings);
	const overrides = $derived(keyboardShortcuts.overrides);
	const conflicts = $derived(conflictingShortcutIds(bindings));
	const layerCommands = $derived(commandsByKeyOnLayer(bindings, layer));
	const selectedGroup = $derived(shortcutGroup(selectedId));
	const selectedSlots = $derived([selectedGroup.primaryId, ...selectedGroup.alternateIds]);
	const litTokens = $derived(
		new Set(splitShortcutBinding(captureId ? draftBinding : bindings[selectedId]))
	);
	const filteredToken = $derived(keyFilter ? bindingParts(keyFilter).primary : null);
	const customCount = $derived(Object.keys(overrides).length);
	const captureConflicts = $derived(
		captureId && draftBinding ? findShortcutConflicts(bindings, draftBinding, captureId) : []
	);
	const browserConflict = $derived.by(() => {
		const binding = captureId ? draftBinding : bindings[selectedId];
		return binding ? browserShortcutConflict(binding) : null;
	});
	const visibleSections = $derived.by(() => {
		const groups = visibleShortcutGroups(bindings, overrides, conflicts, {
			search,
			filter,
			binding: keyFilter,
			label: label,
			format: formatBinding
		});
		return SECTION_ORDER.map((section) => ({
			section,
			groups: groups.filter((group) => group.section === section)
		})).filter((entry) => entry.groups.length > 0);
	});

	function label(id: EditorShortcutId): string {
		return shortcutCommandLabels[id]();
	}

	function keyLabel(token: string): string {
		return formatShortcutBindingWithLabels(token, {
			labelForToken: (value) => keyboardLayoutLabelForToken(layoutMap, value)
		});
	}

	function formatBinding(binding: string): string {
		return formatShortcutBindingWithLabels(binding, {
			labelForToken: (value) => keyboardLayoutLabelForToken(layoutMap, value)
		});
	}

	function commandColor(id: EditorShortcutId): string {
		return SECTION_COLORS[shortcutSection(id)];
	}

	function cancelCapture(): void {
		captureId = null;
		draftBinding = '';
	}

	function select(id: EditorShortcutId, { followLayer = true } = {}): void {
		cancelCapture();
		selectedId = id;
		if (followLayer && bindings[id]) layer = bindingParts(bindings[id]).modifiers;
	}

	function toggleModifier(modifier: ShortcutModifier): void {
		layer = layer.includes(modifier)
			? layer.filter((value) => value !== modifier)
			: SHORTCUT_MODIFIERS.filter((value) => value === modifier || layer.includes(value));
		keyFilter = null;
	}

	function clickKey(token: string): void {
		const ids = layerCommands.get(token) ?? [];
		const binding = layerBinding(layer, token);
		if (ids[0]) select(ids[0], { followLayer: false });
		keyFilter = ids.length === 1 || keyFilter === binding ? null : binding;
	}

	function beginCapture(): void {
		undoImportOverrides = null;
		feedback = null;
		captureId = selectedId;
		draftBinding = '';
	}

	function captureKeydown(event: KeyboardEvent): void {
		if (!captureId) return;
		event.preventDefault();
		event.stopImmediatePropagation();
		// Esc cancels the recording and keeps the dialog open.
		if (event.key === 'Escape') {
			cancelCapture();
			return;
		}
		const binding = shortcutBindingFromEvent(event);
		if (binding && hasShortcutPrimaryToken(binding)) draftBinding = binding;
	}

	function applyCapture(): void {
		if (!captureId || !draftBinding) return;
		const next = { ...overrides };
		for (const id of captureConflicts) next[id] = '';
		next[captureId] = draftBinding;
		keyboardShortcuts.replaceOverrides(next);
		layer = bindingParts(draftBinding).modifiers;
		cancelCapture();
	}

	function unbind(): void {
		undoImportOverrides = null;
		cancelCapture();
		keyboardShortcuts.unbind(selectedId);
	}

	function resetSelected(): void {
		undoImportOverrides = null;
		cancelCapture();
		keyboardShortcuts.resetBinding(selectedId);
	}

	function resetAll(): void {
		undoImportOverrides = null;
		cancelCapture();
		keyboardShortcuts.resetAll();
		confirmReset = false;
		feedback = { tone: 'success', text: m.video_editor_shortcuts_reset_done() };
	}

	async function importPreset(file: File): Promise<void> {
		cancelCapture();
		try {
			const result = parseShortcutPreset(JSON.parse(await file.text()));
			pendingImport = createShortcutImportReview(result, overrides);
			feedback = null;
		} catch {
			pendingImport = null;
			feedback = { tone: 'error', text: m.video_editor_shortcuts_import_failed() };
		}
	}

	function applyPendingImport(): void {
		if (!pendingImport || pendingImport.conflicts.length > 0) return;
		const { importedCount, ignoredCount } = pendingImport.result;
		undoImportOverrides = { ...overrides };
		keyboardShortcuts.replaceOverrides(pendingImport.result.overrides);
		pendingImport = null;
		feedback = {
			tone: 'success',
			text: [
				m.video_editor_shortcuts_imported({ count: importedCount }),
				ignoredCount > 0 ? m.video_editor_shortcuts_import_ignored({ count: ignoredCount }) : ''
			]
				.filter(Boolean)
				.join(' ')
		};
	}

	function undoImport(): void {
		if (!undoImportOverrides) return;
		keyboardShortcuts.replaceOverrides(undoImportOverrides);
		undoImportOverrides = null;
		feedback = { tone: 'success', text: m.video_editor_shortcuts_import_undone() };
	}

	function exportPreset(): void {
		const preset = createShortcutPreset(overrides);
		const name = `openpost-shortcuts-${preset.exportedAt.slice(0, 10)}.json`;
		const url = URL.createObjectURL(
			new Blob([JSON.stringify(preset, null, 2)], { type: 'application/json' })
		);
		const anchor = document.createElement('a');
		anchor.href = url;
		anchor.download = name;
		anchor.click();
		URL.revokeObjectURL(url);
		feedback = { tone: 'success', text: m.video_editor_shortcuts_exported({ name }) };
	}

	function toggleFilter(next: Exclude<ShortcutFilter, 'all'>): void {
		filter = filter === next ? 'all' : next;
	}

	function groupIsCustom(group: EditorShortcutGroup): boolean {
		return [group.primaryId, ...group.alternateIds].some((id) => id in overrides);
	}

	function groupHasConflict(group: EditorShortcutGroup): boolean {
		return [group.primaryId, ...group.alternateIds].some((id) => conflicts.has(id));
	}
</script>

<svelte:window onkeydowncapture={captureKeydown} />

{#snippet keycaps(binding: string, size: 'sm' | 'md' = 'sm')}
	{#if binding}
		<span class="inline-flex shrink-0 items-center gap-0.5" dir="ltr">
			{#each splitShortcutBinding(binding) as token (token)}
				<kbd
					class={[
						'inline-flex items-center justify-center rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] font-sans font-medium text-[var(--video-editor-text)]',
						size === 'sm' ? 'h-5 min-w-5 px-1 text-[11px]' : 'h-6 min-w-6 px-1.5 text-xs'
					]}>{keyLabel(token)}</kbd
				>
			{/each}
		</span>
	{:else}
		<span class="shrink-0 text-[var(--video-editor-muted)]"
			>{m.video_editor_shortcuts_unassigned()}</span
		>
	{/if}
{/snippet}

<Dialog.Root bind:open onOpenChange={(next) => !next && cancelCapture()}>
	<Dialog.Content
		class="video-editor-theme editor-density flex h-[min(820px,90vh)] w-[min(1180px,94vw)] max-w-none flex-col gap-0 overflow-hidden border-border bg-popover p-0 text-popover-foreground shadow-2xl sm:max-w-none"
		data-density="editor"
		data-editor-shortcuts-disabled
	>
		<Dialog.Header class="border-b border-border px-5 py-3 pe-14">
			<Dialog.Title class="text-sm font-medium">{m.video_editor_shortcuts_title()}</Dialog.Title>
		</Dialog.Header>

		<Input
			bind:ref={importInput}
			type="file"
			accept="application/json,.json"
			class="sr-only"
			tabindex={-1}
			aria-hidden="true"
			onchange={(event) => {
				const file = event.currentTarget.files?.[0];
				if (file) void importPreset(file);
				event.currentTarget.value = '';
			}}
		/>

		<div class="flex min-h-0 flex-1 flex-col overflow-y-auto lg:overflow-hidden">
			<div
				class="grid shrink-0 gap-4 border-b border-border p-4 lg:grid-cols-[minmax(0,1fr)_17.5rem]"
			>
				<div class="min-w-0 space-y-3">
					<div class="flex flex-wrap items-center justify-between gap-2">
						<div
							class="inline-flex items-center gap-1"
							role="group"
							aria-label={m.video_editor_shortcuts_layer()}
						>
							<button
								type="button"
								class="layer-toggle"
								aria-pressed={layer.length === 0}
								onclick={() => {
									layer = [];
									keyFilter = null;
								}}>{m.video_editor_shortcuts_layer_none()}</button
							>
							{#each LAYER_MODIFIERS as modifier (modifier)}
								<button
									type="button"
									class="layer-toggle"
									aria-pressed={layer.includes(modifier)}
									onclick={() => toggleModifier(modifier)}>{keyLabel(modifier)}</button
								>
							{/each}
						</div>
						<ul
							class="flex flex-wrap items-center gap-3 text-[11px] text-[var(--video-editor-muted)]"
						>
							{#each SECTION_ORDER as section (section)}
								<li class="inline-flex items-center gap-1.5">
									<span
										class="size-2.5 rounded-sm"
										style:background={SECTION_COLORS[section]}
										aria-hidden="true"
									></span>
									{SECTION_LABELS[section]()}
								</li>
							{/each}
						</ul>
					</div>
					<ShortcutKeyboard
						{rows}
						{layer}
						commands={layerCommands}
						lit={litTokens}
						{filteredToken}
						{keyLabel}
						commandLabel={label}
						{commandColor}
						onToggleModifier={toggleModifier}
						onKey={clickKey}
					/>
					{#if layoutFallback}
						<p class="text-[11px] text-[var(--video-editor-muted)]">
							{m.video_editor_shortcuts_layout_fallback()}
						</p>
					{/if}
				</div>

				<aside
					class="min-w-0 space-y-3 border-border text-xs lg:border-s lg:ps-4"
					aria-labelledby="shortcut-selected-title"
				>
					{#if pendingImport}
						<div class="space-y-2" role="group" aria-labelledby="shortcut-import-review-title">
							<h3 id="shortcut-import-review-title" class="text-sm font-medium">
								{m.video_editor_shortcuts_import_review()}
							</h3>
							<p class="text-[var(--video-editor-muted)]">
								{m.video_editor_shortcuts_import_review_description({
									count: pendingImport.changes.length
								})}
							</p>
							{#if pendingImport.conflicts.length > 0}
								<div class="space-y-1 text-destructive" role="alert">
									<p>
										{m.video_editor_shortcuts_import_conflicts({
											count: pendingImport.conflicts.length
										})}
									</p>
									{#each pendingImport.conflicts as conflict (conflict.binding)}
										<p>{formatBinding(conflict.binding)}: {conflict.ids.map(label).join(', ')}</p>
									{/each}
								</div>
							{/if}
							<ul class="max-h-40 space-y-1 overflow-y-auto">
								{#each pendingImport.changes as change (change.id)}
									<li class="flex min-w-0 items-center justify-between gap-2">
										<span class="min-w-0 truncate">{label(change.id)}</span>
										{@render keycaps(change.to)}
									</li>
								{/each}
							</ul>
							<div class="flex justify-end gap-2">
								<Button
									type="button"
									variant="ghost"
									size="sm"
									onclick={() => (pendingImport = null)}
								>
									{m.common_cancel()}
								</Button>
								<Button
									type="button"
									size="sm"
									disabled={pendingImport.conflicts.length > 0 ||
										pendingImport.changes.length === 0}
									onclick={applyPendingImport}
								>
									{m.video_editor_shortcuts_import_apply()}
								</Button>
							</div>
						</div>
					{:else}
						<div>
							<p class="text-[var(--video-editor-muted)]">{m.video_editor_shortcuts_selected()}</p>
							<h3 id="shortcut-selected-title" class="mt-0.5 text-sm font-medium">
								{label(selectedGroup.primaryId)}
								{#if selectedSlots.some((id) => id in overrides)}
									<span class="ms-1 text-xs font-normal text-[var(--video-editor-focus)]">
										{m.video_editor_shortcuts_custom()}
									</span>
								{/if}
							</h3>
						</div>
						{#if selectedSlots.length > 1}
							<SegmentedControl
								label={m.video_editor_shortcuts_slot()}
								value={selectedId}
								options={selectedSlots.map((id, index) => ({
									value: id,
									label:
										index === 0
											? m.video_editor_shortcuts_primary()
											: m.video_editor_shortcuts_alternate()
								}))}
								onchange={(id) => select(id)}
							/>
						{/if}
						<dl class="grid grid-cols-2 gap-2">
							<div class="min-w-0">
								<dt class="text-[var(--video-editor-muted)]">
									{m.video_editor_shortcuts_current()}
								</dt>
								<dd class="mt-1">{@render keycaps(bindings[selectedId], 'md')}</dd>
							</div>
							<div class="min-w-0">
								<dt class="text-[var(--video-editor-muted)]">
									{m.video_editor_shortcuts_default()}
								</dt>
								<dd class="mt-1">
									{@render keycaps(keyboardShortcuts.defaultBinding(selectedId), 'md')}
								</dd>
							</div>
						</dl>

						{#if captureId}
							<div
								class="space-y-2 rounded-md bg-[var(--video-editor-control)] p-2.5"
								role="group"
								aria-label={m.video_editor_shortcuts_record()}
							>
								<p class="font-medium" aria-live="polite">
									{draftBinding
										? m.video_editor_shortcuts_captured({ binding: formatBinding(draftBinding) })
										: m.video_editor_shortcuts_listening({ command: label(captureId) })}
								</p>
								<p class="text-[var(--video-editor-muted)]">
									{m.video_editor_shortcuts_listening_hint()}
								</p>
								{#if captureConflicts.length > 0}
									<p class="text-warning-foreground" role="alert">
										{m.video_editor_shortcuts_conflict({
											command: captureConflicts.map(label).join(', ')
										})}
									</p>
								{/if}
								<div class="flex flex-wrap justify-end gap-1.5">
									<Button type="button" variant="ghost" size="sm" onclick={cancelCapture}>
										{m.video_editor_shortcuts_cancel()}
									</Button>
									<Button type="button" size="sm" disabled={!draftBinding} onclick={applyCapture}>
										{captureConflicts.length > 0
											? m.video_editor_shortcuts_replace()
											: m.video_editor_shortcuts_use()}
									</Button>
								</div>
							</div>
						{:else}
							<div class="flex flex-wrap gap-1.5">
								<Button type="button" size="sm" onclick={beginCapture}>
									{m.video_editor_shortcuts_record()}
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={bindings[selectedId] === ''}
									onclick={unbind}
								>
									{m.video_editor_shortcuts_unbind()}
								</Button>
								<Button
									type="button"
									variant="outline"
									size="sm"
									disabled={!(selectedId in overrides)}
									onclick={resetSelected}
								>
									{m.video_editor_shortcuts_reset_one()}
								</Button>
							</div>
						{/if}
						{#if browserConflict}
							<p class="text-warning-foreground">
								{m.video_editor_shortcuts_browser_conflict({
									action: browserConflict.browserAction.toLowerCase()
								})}
							</p>
						{/if}
						{#if selectedGroup.section === 'playback'}
							<p class="text-[var(--video-editor-muted)]">
								{m.video_editor_shortcuts_playback_scope()}
							</p>
						{/if}
					{/if}
				</aside>
			</div>

			<div class="flex shrink-0 flex-wrap items-center gap-2 px-4 pt-3 pb-2">
				<div class="relative w-60 max-w-full">
					<ThemeIcon
						role="search"
						class="pointer-events-none absolute start-2 top-1/2 size-3.5 -translate-y-1/2 text-[var(--video-editor-muted)]"
					/>
					<Input
						bind:value={search}
						type="search"
						class="h-7 ps-7 text-xs"
						placeholder={m.video_editor_shortcuts_search()}
						aria-label={m.video_editor_shortcuts_search()}
					/>
				</div>
				<div
					class="flex items-center gap-1"
					role="group"
					aria-label={m.video_editor_shortcuts_filter_label()}
				>
					{#if customCount > 0 || filter === 'custom'}
						<button
							type="button"
							class="layer-toggle"
							aria-pressed={filter === 'custom'}
							onclick={() => toggleFilter('custom')}
						>
							{m.video_editor_shortcuts_filter_custom()}
							<span class="tabular-nums">{customCount}</span>
						</button>
					{/if}
					{#if conflicts.size > 0 || filter === 'conflicts'}
						<button
							type="button"
							class="layer-toggle"
							aria-pressed={filter === 'conflicts'}
							onclick={() => toggleFilter('conflicts')}
						>
							{m.video_editor_shortcuts_filter_conflicts()}
							<span class="tabular-nums">{conflicts.size}</span>
						</button>
					{/if}
					{#if keyFilter}
						<span class="inline-flex items-center gap-1 ps-1">
							{@render keycaps(keyFilter)}
							<button
								type="button"
								class="inline-flex size-5 items-center justify-center rounded text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
								aria-label={m.video_editor_shortcuts_key_filter_clear()}
								title={m.video_editor_shortcuts_key_filter_clear()}
								onclick={() => (keyFilter = null)}
							>
								<ThemeIcon role="close" class="size-3" />
							</button>
						</span>
					{/if}
				</div>
				{#if feedback}
					<p
						class={[
							'flex items-center gap-2 text-xs',
							feedback.tone === 'error' ? 'text-destructive' : 'text-[var(--video-editor-muted)]'
						]}
						role="status"
					>
						{feedback.text}
						{#if undoImportOverrides}
							<Button type="button" variant="ghost" size="sm" onclick={undoImport}>
								{m.video_editor_shortcuts_import_undo()}
							</Button>
						{/if}
					</p>
				{/if}
				<div class="ms-auto flex flex-wrap items-center gap-1.5">
					{#if confirmReset}
						<span class="text-xs text-[var(--video-editor-muted)]">
							{m.video_editor_shortcuts_reset_confirm()}
						</span>
						<Button type="button" variant="ghost" size="sm" onclick={() => (confirmReset = false)}>
							{m.common_cancel()}
						</Button>
						<Button type="button" variant="destructive" size="sm" onclick={resetAll}>
							{m.video_editor_shortcuts_reset_all()}
						</Button>
					{:else}
						<Button type="button" variant="ghost" size="sm" onclick={() => importInput?.click()}>
							<ThemeIcon role="upload" class="size-3.5" />
							{m.video_editor_shortcuts_import()}
						</Button>
						<Button type="button" variant="ghost" size="sm" onclick={exportPreset}>
							<ThemeIcon role="download" class="size-3.5" />
							{m.video_editor_shortcuts_export()}
						</Button>
						<Button
							type="button"
							variant="ghost"
							size="sm"
							disabled={customCount === 0}
							onclick={() => (confirmReset = true)}
						>
							<ThemeIcon role="undo" class="size-3.5" />
							{m.video_editor_shortcuts_reset_all()}
						</Button>
					{/if}
				</div>
			</div>

			<div class="px-4 pb-4 lg:min-h-0 lg:flex-1 lg:overflow-y-auto" data-shortcut-list>
				{#if visibleSections.length === 0}
					<p class="py-8 text-center text-xs text-[var(--video-editor-muted)]">
						{m.video_editor_shortcuts_no_results()}
					</p>
				{:else}
					<div class="shortcut-columns">
						{#each visibleSections as entry (entry.section)}
							<section
								class="shortcut-section"
								aria-labelledby={`shortcut-section-${entry.section}`}
							>
								<h3
									id={`shortcut-section-${entry.section}`}
									class="flex items-center gap-1.5 pt-2 pb-1 text-xs font-medium text-[var(--video-editor-muted)]"
								>
									<span
										class="size-2 rounded-sm"
										style:background={SECTION_COLORS[entry.section]}
										aria-hidden="true"
									></span>
									{SECTION_LABELS[entry.section]()}
								</h3>
								<ul>
									{#each entry.groups as group (group.primaryId)}
										{@const slots = [group.primaryId, ...group.alternateIds]}
										{@const bound = slots.filter((id) => bindings[id] !== '')}
										<li>
											<button
												type="button"
												class="shortcut-row"
												aria-pressed={slots.includes(selectedId)}
												data-conflict={groupHasConflict(group) || undefined}
												onclick={() => select(group.primaryId)}
											>
												<span class="min-w-0 truncate">{label(group.primaryId)}</span>
												{#if groupIsCustom(group)}
													<span
														class="size-1.5 shrink-0 rounded-full bg-[var(--video-editor-focus)]"
														title={m.video_editor_shortcuts_custom()}
													></span>
												{/if}
												<span class="shortcut-leader" aria-hidden="true"></span>
												{#if bound.length === 0}
													{@render keycaps('')}
												{:else}
													{#each bound as id, index (id)}
														{#if index > 0}
															<span class="text-[var(--video-editor-muted)]"
																>{m.video_editor_shortcuts_or()}</span
															>
														{/if}
														{@render keycaps(bindings[id])}
													{/each}
												{/if}
											</button>
										</li>
									{/each}
								</ul>
							</section>
						{/each}
					</div>
				{/if}
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>

<style>
	.layer-toggle {
		display: inline-flex;
		height: 1.5rem;
		align-items: center;
		gap: 0.25rem;
		border: 1px solid var(--video-editor-border);
		border-radius: 5px;
		padding-inline: 0.5rem;
		font-size: 12px;
		color: var(--video-editor-muted);
		background: transparent;
	}
	.layer-toggle:hover {
		color: var(--video-editor-text);
	}
	.layer-toggle:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: 1px;
	}
	.layer-toggle[aria-pressed='true'] {
		border-color: var(--video-editor-focus);
		background: color-mix(in oklab, var(--video-editor-focus) 14%, transparent);
		color: var(--video-editor-text);
	}
	.shortcut-columns {
		columns: 17rem 3;
		column-gap: 1.75rem;
	}
	.shortcut-section h3 {
		break-after: avoid;
	}
	.shortcut-section li {
		break-inside: avoid;
	}
	.shortcut-row {
		display: flex;
		width: 100%;
		min-height: 1.75rem;
		align-items: center;
		gap: 0.375rem;
		border-radius: 5px;
		padding-inline: 0.375rem;
		font-size: 12px;
		color: var(--video-editor-text);
		text-align: start;
	}
	.shortcut-row:hover {
		background: var(--video-editor-control-hover);
	}
	.shortcut-row:focus-visible {
		outline: 2px solid var(--video-editor-focus);
		outline-offset: -2px;
	}
	.shortcut-row[aria-pressed='true'] {
		background: var(--video-editor-selection);
		color: var(--video-editor-selection-text);
	}
	.shortcut-row[data-conflict] > :first-child {
		color: var(--video-editor-danger-text, var(--video-editor-danger));
	}
	.shortcut-leader {
		flex: 1 1 0.75rem;
		min-width: 0.75rem;
		align-self: center;
		border-block-end: 1px dotted var(--video-editor-border);
		margin-block-start: 0.5rem;
	}
	@media (pointer: coarse) {
		.shortcut-row,
		.layer-toggle {
			min-height: 2.75rem;
		}
	}
</style>
