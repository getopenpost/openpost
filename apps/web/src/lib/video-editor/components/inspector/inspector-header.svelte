<!--
	Inspector header for a clip selection: type icon, editable name, the
	enable switch, and one overflow menu (copy and paste attributes, reset all,
	save as style, template fields inside a nested sequence, delete).
-->
<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import * as DropdownMenu from '#lib/components/ui/dropdown-menu/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon, ThemeIcon, type ProtectedIconRole } from '#lib/themes/icons/index.ts';
	import { showToast } from '#lib/toast.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { effectTemplatesFromItems } from '#lib/video-editor/effects/effect-presets.ts';
	import { videoLibrary } from '#lib/video-editor/library/library-store.svelte.ts';
	import { captureLibrarySelection } from '#lib/video-editor/library/selection.ts';
	import type { TimelineItem } from '#lib/video-editor/project/types.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import type { EditorCommandArguments } from '#lib/video-editor/commands/types.ts';
	import { hasCopiedItemAttributes } from '#lib/video-editor/timeline/actions/item-attributes.ts';
	import { updateItemProperties } from '#lib/video-editor/timeline/actions/items.ts';
	import { targetsLocked } from '#lib/video-editor/inspector/inspector-gestures.ts';
	import { sequenceStore } from '#lib/video-editor/sequences/sequence-store.svelte.ts';
	import {
		compositionControlKey,
		compositionControlUnavailableReason,
		getCompositionControlCandidates,
		type CompositionControlCandidate
	} from '#lib/video-editor/sequences/composition-controls.ts';
	import { defaultTemplateFieldName, templateFieldCandidateLabel } from './template-field-labels';

	let {
		items,
		primary,
		onedit
	}: {
		items: TimelineItem[];
		primary: TimelineItem;
		onedit: () => void;
	} = $props();

	const multiple = $derived(items.length > 1);
	const locked = $derived(targetsLocked(items));
	const enabled = $derived(items.every((item) => !item.disabled));
	let copied = $state(hasCopiedItemAttributes());
	let editing = $state(false);
	let saving = $state(false);
	const canSaveStyle = $derived(
		!multiple && (primary.type === 'text' || (primary.effects?.length ?? 0) > 0)
	);

	type IconSpec = { protected: ProtectedIconRole } | { theme: 'time' };
	const icon = $derived.by<IconSpec>(() => {
		if (primary.timer) return { theme: 'time' };
		switch (primary.type) {
			case 'video':
				return { protected: 'media-video' };
			case 'audio':
				return { protected: 'media-audio' };
			case 'image':
				return { protected: 'media-image' };
			case 'text':
				return { protected: 'editor-text' };
			case 'subtitle':
				return { protected: 'editor-captions' };
			case 'shape':
				return { protected: 'editor-shapes' };
			case 'background':
				return { protected: 'editor-backgrounds' };
			case 'lottie':
				return { protected: 'editor-stickers' };
			case 'adjustment':
				return { protected: 'editor-effects' };
			case 'composition':
				return { protected: 'editor-layers' };
			default:
				return { protected: 'editor-move' };
		}
	});

	const ids = $derived(items.map((item) => item.id));

	// Inside a nested sequence, a layer's text and colors can become template
	// fields that each instance of the sequence overrides.
	const nestedSequence = $derived(sequenceStore.activeSequence);
	const templateCandidates = $derived(
		nestedSequence && !multiple ? getCompositionControlCandidates([primary]) : []
	);
	/** Shown instead of the submenu when this layer has nothing to publish. */
	const templateUnavailable = $derived.by(() => {
		if (!nestedSequence || multiple || templateCandidates.length > 0) return null;
		return compositionControlUnavailableReason(primary) === 'gradient'
			? m.video_editor_template_field_reason_gradient()
			: m.video_editor_template_field_reason_layer();
	});
	const exposedFields = $derived(
		new Set((nestedSequence?.compositionControls?.controls ?? []).map(compositionControlKey))
	);

	function toggleTemplateField(candidate: CompositionControlCandidate, expose: boolean): void {
		const args = {
			itemId: candidate.targetItemId,
			property: candidate.property,
			...(candidate.spanIndex !== undefined && { spanIndex: candidate.spanIndex })
		};
		void editorCommands
			.invoke(
				expose ? 'template.addField' : 'template.removeField',
				expose ? { ...args, name: defaultTemplateFieldName(candidate) } : args
			)
			.then((result) => {
				if (result.ok) onedit();
			});
	}

	/** Header actions run through the command registry (undo, notices and autosave). */
	function run(id: string, args: EditorCommandArguments): void {
		void editorCommands.invoke(id, args);
	}

	function rename(value: string): void {
		editing = false;
		const label = value.trim();
		if (!label || label === primary.label) return;
		if (updateItemProperties(primary.id, { label }, 'RENAME_ITEM')) onedit();
	}

	function renameKey(event: KeyboardEvent & { currentTarget: HTMLInputElement }): void {
		event.stopPropagation();
		if (event.key === 'Enter') {
			event.preventDefault();
			rename(event.currentTarget.value);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			editing = false;
		}
	}

	async function saveStyle(): Promise<void> {
		if (saving || !canSaveStyle) return;
		saving = true;
		try {
			const recipe =
				primary.type === 'text'
					? { kind: 'text-style' as const, selection: await captureLibrarySelection([primary.id]) }
					: {
							kind: 'effects' as const,
							effects: effectTemplatesFromItems($state.snapshot(primary.effects ?? []))
						};
			await videoLibrary.save(primary.label.trim() || m.video_editor_clip(), recipe);
			showToast(m.video_editor_inspector_style_saved(), 'success');
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_library_failed()), 'error');
		} finally {
			saving = false;
		}
	}

	function focusSelect(node: HTMLInputElement) {
		node.focus();
		node.select();
	}
</script>

<div class="flex h-8 min-w-0 items-center gap-1.5" data-inspector-header>
	<span
		class="grid size-5 shrink-0 place-items-center text-[var(--video-editor-muted)]"
		aria-hidden="true"
	>
		{#if 'theme' in icon}
			<ThemeIcon role={icon.theme} class="size-3.5" />
		{:else}
			<ProtectedIcon icon={icon.protected} class="size-3.5" />
		{/if}
	</span>
	{#if multiple}
		<h2 class="min-w-0 flex-1 truncate text-sm font-medium text-[var(--video-editor-text)]">
			{m.video_editor_items_selected({ count: items.length })}
		</h2>
	{:else if editing}
		<Input
			class="h-6 min-w-0 flex-1 rounded border-[var(--video-editor-focus-border)] bg-[var(--video-editor-field)] px-1.5 text-sm text-[var(--video-editor-field-text)]"
			aria-label={m.video_editor_inspector_rename()}
			value={primary.label}
			maxlength={120}
			onkeydown={renameKey}
			onblur={(event) => rename(event.currentTarget.value)}
			{@attach focusSelect}
		/>
	{:else}
		<h2 class="min-w-0 flex-1">
			<Tip
				label={primary.label.trim() || m.video_editor_clip()}
				hint={m.video_editor_inspector_rename()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="w-full min-w-0 truncate rounded px-1 text-start text-sm font-medium text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:hover:bg-transparent"
						disabled={locked}
						onclick={() => (editing = true)}
					>
						{primary.label.trim() || m.video_editor_clip()}
					</button>
				{/snippet}
			</Tip>
		</h2>
	{/if}
	<Tip label={enabled ? m.video_editor_inspector_disable() : m.video_editor_inspector_enable()}>
		{#snippet trigger(props)}
			<button
				{...props}
				type="button"
				class="grid size-6 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:opacity-45 [@media(pointer:coarse)]:size-11"
				aria-pressed={!enabled}
				aria-label={enabled
					? m.video_editor_inspector_disable()
					: m.video_editor_inspector_enable()}
				disabled={locked}
				onclick={() => run('clip.setEnabled', { itemIds: ids, enabled: !enabled })}
			>
				<ThemeIcon role={enabled ? 'eye' : 'eye-off'} class="size-3.5" />
			</button>
		{/snippet}
	</Tip>
	<DropdownMenu.Root onOpenChange={(open) => open && (copied = hasCopiedItemAttributes())}>
		<DropdownMenu.Trigger>
			{#snippet child({ props: menuProps })}
				<Tip label={m.image_editor_more_actions()}>
					{#snippet trigger(tipProps)}
						<button
							{...mergeProps(menuProps, tipProps)}
							type="button"
							class="grid size-6 shrink-0 place-items-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:size-11"
							aria-label={m.image_editor_more_actions()}
						>
							<ThemeIcon role="more-horizontal" class="size-3.5" />
						</button>
					{/snippet}
				</Tip>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class="video-editor-theme w-56" align="end">
			<DropdownMenu.Item
				disabled={multiple}
				onclick={() => {
					run('clip.copyAttributes', { itemId: primary.id });
					copied = true;
				}}
			>
				{m.video_editor_inspector_copy_attributes()}
			</DropdownMenu.Item>
			<DropdownMenu.Item
				disabled={!copied || locked}
				onclick={() => run('clip.pasteAttributes', { itemIds: ids })}
			>
				{m.video_editor_inspector_paste_attributes()}
			</DropdownMenu.Item>
			<DropdownMenu.Item
				disabled={locked}
				onclick={() => run('clip.resetAttributes', { itemIds: ids })}
			>
				{m.video_editor_inspector_reset_all()}
			</DropdownMenu.Item>
			<DropdownMenu.Item disabled={!canSaveStyle || saving} onclick={() => void saveStyle()}>
				{m.video_editor_inspector_save_style()}
			</DropdownMenu.Item>
			{#if templateCandidates.length > 0}
				<DropdownMenu.Sub>
					<DropdownMenu.SubTrigger disabled={locked}>
						{m.video_editor_template_field_menu()}
					</DropdownMenu.SubTrigger>
					<DropdownMenu.SubContent class="video-editor-theme w-48">
						{#each templateCandidates as candidate (compositionControlKey(candidate))}
							<DropdownMenu.CheckboxItem
								checked={exposedFields.has(compositionControlKey(candidate))}
								onCheckedChange={(checked) => toggleTemplateField(candidate, checked)}
							>
								{templateFieldCandidateLabel(candidate)}
							</DropdownMenu.CheckboxItem>
						{/each}
					</DropdownMenu.SubContent>
				</DropdownMenu.Sub>
			{:else if templateUnavailable}
				<DropdownMenu.Item disabled reason={templateUnavailable}>
					{m.video_editor_template_field_menu()}
				</DropdownMenu.Item>
			{/if}
			<DropdownMenu.Separator />
			<DropdownMenu.Item
				variant="destructive"
				disabled={locked}
				onclick={() => run('clip.delete', { itemIds: ids })}
			>
				{m.common_delete()}
			</DropdownMenu.Item>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
