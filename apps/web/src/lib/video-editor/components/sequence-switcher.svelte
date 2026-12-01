<!--
	Sequence switcher at the start of the timeline toolbar. Two or three
	sequences show inline as tabs; more collapse into the chip menu, which also
	creates, renames, duplicates and closes sequences. A nested sequence opened
	from a clip shows a "Back to" breadcrumb to the sequence it came from.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { mergeProps } from 'bits-ui';
	import { m } from '#lib/paraglide/messages.js';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';

	const MAX_INLINE_TABS = 3;

	interface SequenceEntry {
		id: string | null;
		name: string;
	}

	const entries = $derived<SequenceEntry[]>([
		{ id: null, name: m.video_editor_main_sequence() },
		...sequenceStore.topLevelSequenceIds.flatMap((id) => {
			const composition = sequenceStore.compositionById.get(id);
			return composition ? [{ id, name: composition.name }] : [];
		})
	]);
	const activeId = $derived(sequenceStore.activeSequenceId);
	const active = $derived(entries.find((entry) => entry.id === activeId) ?? entries[0]!);
	const inline = $derived(entries.length > 1 && entries.length <= MAX_INLINE_TABS);

	const shell = getEditorShell();
	// The breadcrumb names the sequence a nested sequence was opened from, unless
	// that sequence is already one click away as an inline tab.
	const parentName = $derived.by(() => {
		const parentId = shell?.parentSequenceIds.at(-1);
		if (parentId === undefined) return null;
		if (inline && entries.some((entry) => entry.id === parentId)) return null;
		if (parentId === null) return m.video_editor_main_sequence();
		return sequenceStore.compositionById.get(parentId)?.name ?? null;
	});

	let renaming = $state<{ id: string; draft: string } | null>(null);
	let renameInput = $state<HTMLInputElement | null>(null);

	function open(id: string | null): void {
		if (id !== activeId) void editorCommands.invoke('sequence.switch', { sequenceId: id });
	}

	async function beginRename(): Promise<void> {
		if (!active.id) return;
		renaming = { id: active.id, draft: active.name };
		await tick();
		renameInput?.focus();
		renameInput?.select();
	}

	function finishRename(commit: boolean): void {
		const current = renaming;
		renaming = null;
		const name = current?.draft.trim();
		if (commit && current && name && name !== active.name) {
			void editorCommands.invoke('sequence.rename', { sequenceId: current.id, name });
		}
	}
</script>

<div
	class="flex min-w-0 shrink items-center gap-0.5"
	role="group"
	aria-label={m.video_editor_sequences()}
>
	{#if parentName !== null && !renaming}
		<Tip label={m.video_editor_sequence_back_to({ name: parentName })}>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="flex h-7 max-w-40 min-w-0 shrink-0 items-center gap-1 rounded px-1.5 text-xs text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
					aria-label={m.video_editor_sequence_back_to({ name: parentName })}
					onclick={() => void editorCommands.invoke('sequence.returnToParent')}
				>
					<ThemeIcon role="arrow-left" class="size-3.5 shrink-0" />
					<span class="truncate">{parentName}</span>
				</button>
			{/snippet}
		</Tip>
		<span class="shrink-0 text-xs text-[var(--video-editor-muted)]" aria-hidden="true">/</span>
	{/if}
	{#if renaming}
		<Input
			bind:ref={renameInput}
			bind:value={renaming.draft}
			class="h-7 w-32 rounded border-[var(--video-editor-focus-border)] bg-[var(--video-editor-field)] px-2 py-0 text-xs text-[var(--video-editor-field-text)] md:text-xs"
			aria-label={m.common_rename()}
			onblur={() => finishRename(true)}
			onkeydown={(event) => {
				if (event.key === 'Enter') finishRename(true);
				else if (event.key === 'Escape') finishRename(false);
			}}
		/>
	{:else if inline}
		<div
			class="flex min-w-0 items-center gap-px rounded border border-[var(--video-editor-border)] p-px"
		>
			{#each entries as entry (entry.id ?? 'main')}
				<Tip label={entry.name}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							class="h-6 max-w-32 min-w-0 truncate rounded-sm px-2 text-xs focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] {entry.id ===
							activeId
								? 'bg-[var(--video-editor-selection)] font-medium text-[var(--video-editor-selection-text)]'
								: 'text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)]'}"
							aria-current={entry.id === activeId ? 'page' : undefined}
							onclick={() => open(entry.id)}
							ondblclick={() => entry.id === activeId && beginRename()}
						>
							{entry.name}
						</button>
					{/snippet}
				</Tip>
			{/each}
		</div>
	{/if}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props: menuProps })}
				<Tip label={`${m.video_editor_sequences()}: ${active.name}`}>
					{#snippet trigger(tipProps)}
						<button
							{...mergeProps(menuProps, tipProps)}
							type="button"
							class="flex h-7 min-w-0 items-center gap-1 rounded px-1.5 text-xs font-medium text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
							aria-label={`${m.video_editor_sequences()}: ${active.name}`}
						>
							{#if !inline && !renaming}
								<span class="max-w-36 truncate">{active.name}</span>
							{/if}
							<ThemeIcon
								role="chevron-down"
								class="size-3 shrink-0 text-[var(--video-editor-muted)]"
							/>
						</button>
					{/snippet}
				</Tip>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class="video-editor-theme w-56" align="start" collisionPadding={8}>
			{#if !inline}
				{#each entries as entry (entry.id ?? 'main')}
					<DropdownMenu.CheckboxItem
						checked={entry.id === activeId}
						onCheckedChange={() => open(entry.id)}
					>
						<span class="truncate">{entry.name}</span>
					</DropdownMenu.CheckboxItem>
				{/each}
				<DropdownMenu.Separator />
			{/if}
			<DropdownMenu.Item onclick={() => void editorCommands.invoke('sequence.create')}>
				{m.video_editor_new_sequence()}
			</DropdownMenu.Item>
			{#if active.id}
				<DropdownMenu.Item onclick={beginRename}>{m.common_rename()}</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => void editorCommands.invoke('sequence.duplicate')}>
					{m.video_editor_sequence_duplicate()}
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Item
					onclick={() => void editorCommands.invoke('sequence.close', { sequenceId: active.id })}
				>
					{m.video_editor_sequence_close()}
				</DropdownMenu.Item>
			{/if}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
