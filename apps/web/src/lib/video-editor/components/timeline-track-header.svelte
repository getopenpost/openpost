<!--
	Track header: a V1/A1 badge that targets the track for placing, pasting and
	source edits, an editable name, always-visible state icons (eye or mute and
	solo, lock; sync lock only when off) and a "..." menu. States that differ
	from the default are filled so a hidden, muted or locked track reads at a
	glance. Every switch runs a track command. Touch targets are too wide for all
	of them, so a coarse pointer keeps eye or mute beside the menu, lists the rest
	in the menu, and shows small marks for the states that are not the default.
-->
<script lang="ts">
	import { tick, type Snippet } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import type { HTMLButtonAttributes } from 'svelte/elements';
	import { m } from '#lib/paraglide/messages.js';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Input } from '@openpost/ui/components/input';
	import { ThemeIcon, ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import type { TimelineTrack } from '#lib/video-editor/project/types.ts';
	import {
		eventMatchesShortcut,
		formatShortcutAriaKey,
		formatShortcutBinding
	} from '@openpost/editor-shared/settings';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import type { EditorCommandArguments } from '#lib/video-editor/commands/types.ts';
	import { isTrackSyncLockActive } from '#lib/video-editor/timeline/utils/track-sync-lock.ts';
	import { isDefaultTrackName } from '#lib/video-editor/timeline/utils/track-names.ts';

	let {
		track,
		effectiveTrack = track,
		badge,
		targeted,
		clipCount,
		canDelete,
		selected = false,
		child = false,
		inheritedLocked = false,
		inheritedVisible = false,
		inheritedMuted = false,
		inheritedSolo = false,
		onselect = () => {},
		oncollapse = () => {},
		onungroup = () => {},
		ondeletegroup = () => {},
		onmoveup = () => {},
		onmovedown = () => {},
		ongroup = () => {},
		canGroup = () => false,
		canCloseGaps = () => false,
		onclosegaps = () => {},
		emptyTrackCount = () => 0,
		ondeleteempty = () => {},
		onmenuopen = () => {},
		onreorderpointerdown
	}: {
		track: TimelineTrack;
		effectiveTrack?: Pick<TimelineTrack, 'visible' | 'locked' | 'muted' | 'solo'>;
		/** V1, V2, A1... from stacking; undefined for groups. */
		badge?: string;
		targeted: boolean;
		clipCount: number;
		canDelete: boolean;
		selected?: boolean;
		child?: boolean;
		inheritedLocked?: boolean;
		inheritedVisible?: boolean;
		inheritedMuted?: boolean;
		inheritedSolo?: boolean;
		onselect?: (event: MouseEvent) => void;
		oncollapse?: () => void;
		onungroup?: () => void;
		ondeletegroup?: () => void;
		onmoveup?: () => void;
		onmovedown?: () => void;
		/** Groups this track with the other selected tracks. */
		ongroup?: () => void;
		/** Availability is read only while the menu is open. */
		canGroup?: () => boolean;
		canCloseGaps?: () => boolean;
		onclosegaps?: () => void;
		emptyTrackCount?: () => number;
		ondeleteempty?: () => void;
		/** Right-click or the "..." button opened the track menu. */
		onmenuopen?: () => void;
		onreorderpointerdown?: (event: PointerEvent) => void;
	} = $props();

	const audio = $derived(track.kind === 'audio');
	const touch = new MediaQuery('pointer: coarse');
	// "V1 Visual 1" says the same thing twice: a default name stays for screen
	// readers only, and a renamed track shows its name. A default name from any
	// language counts, so a project made in English reads the same in Arabic.
	const showName = $derived(!isDefaultTrackName(track.name, audio));
	const syncLockOn = $derived(isTrackSyncLockActive(track));
	let editingName = $state(false);
	let menuOpen = $state(false);

	// Right-click opens the same menu as the "..." button, so the two never differ.
	function openMenuFromContext(event: MouseEvent): void {
		event.preventDefault();
		event.stopPropagation();
		onmenuopen();
		menuOpen = true;
	}
	let nameDraft = $state('');
	let nameInput = $state<HTMLInputElement | null>(null);
	const renameShortcut = $derived(
		keyboardShortcuts.bindings.TRACK_RENAME
			? formatShortcutBinding(keyboardShortcuts.bindings.TRACK_RENAME)
			: ''
	);
	const nameAriaKeyShortcuts = $derived(
		[
			keyboardShortcuts.bindings.TRACK_RENAME,
			keyboardShortcuts.bindings.TRACK_MOVE_UP,
			keyboardShortcuts.bindings.TRACK_MOVE_DOWN
		]
			.filter(Boolean)
			.map((binding) => formatShortcutAriaKey(binding))
			.join(' ')
	);

	function run(id: string, args: EditorCommandArguments = {}): void {
		void editorCommands.invoke(id, { trackId: track.id, ...args });
	}

	async function startRename(): Promise<void> {
		nameDraft = track.name;
		editingName = true;
		await tick();
		nameInput?.focus();
		nameInput?.select();
	}

	function finishRename(commit: boolean): void {
		if (!editingName) return;
		editingName = false;
		const name = nameDraft.trim();
		if (commit && name && name !== track.name) run('track.rename', { name });
	}

	async function nameKeydown(event: KeyboardEvent): Promise<void> {
		const bindings = keyboardShortcuts.bindings;
		const target = event.currentTarget;
		if (eventMatchesShortcut(event, bindings.TRACK_RENAME)) {
			event.preventDefault();
			void startRename();
		} else if (eventMatchesShortcut(event, bindings.TRACK_MOVE_UP)) {
			event.preventDefault();
			onmoveup();
		} else if (eventMatchesShortcut(event, bindings.TRACK_MOVE_DOWN)) {
			event.preventDefault();
			onmovedown();
		} else {
			return;
		}
		if (editingName) return;
		await tick();
		if (target instanceof HTMLElement && target.isConnected) target.focus();
	}

	// Default states sit back at reduced contrast; a state that differs from the
	// default is filled so it reads from across the timeline.
	// A disabled button gets no pointer events, so an inherited state shows its reason
	// on a focusable wrapper; otherwise the tooltip props go straight onto the button.
	type ControlProps = HTMLButtonAttributes;
	const stateButton =
		'inline-flex size-5 shrink-0 items-center justify-center rounded text-[var(--video-editor-muted)] opacity-75 hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:pointer-events-none data-[on=true]:bg-[var(--video-editor-selection)] data-[on=true]:text-[var(--video-editor-selection-text)] data-[on=true]:opacity-100 [@media(pointer:coarse)]:size-11';
</script>

{#snippet guarded(label: string, reason: string | null, control: Snippet<[ControlProps]>)}
	<Tip label={reason ?? label}>
		{#snippet trigger(props)}
			{#if reason}
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span {...props} class="inline-flex" tabindex="0">{@render control({})}</span>
			{:else}
				{@render control(props)}
			{/if}
		{/snippet}
	</Tip>
{/snippet}

{#snippet muteControl(props: ControlProps)}
	<button
		{...props}
		type="button"
		class={stateButton}
		data-on={effectiveTrack.muted}
		aria-pressed={effectiveTrack.muted}
		disabled={inheritedMuted}
		aria-label={effectiveTrack.muted ? m.video_editor_track_unmute() : m.video_editor_track_mute()}
		onclick={() => run('track.set', { muted: !track.muted })}
	>
		<ProtectedIcon
			icon={effectiveTrack.muted ? 'editor-volume-muted' : 'editor-volume-high'}
			class="size-3"
		/>
	</button>
{/snippet}

{#snippet soloControl(props: ControlProps)}
	<button
		{...props}
		type="button"
		class="{stateButton} font-mono text-[11px] leading-none font-semibold"
		data-on={effectiveTrack.solo}
		aria-pressed={effectiveTrack.solo}
		disabled={inheritedSolo}
		aria-label={effectiveTrack.solo ? m.video_editor_track_unsolo() : m.video_editor_track_solo()}
		onclick={() => run('track.set', { solo: !track.solo })}
	>
		S
	</button>
{/snippet}

{#snippet visibleControl(props: ControlProps)}
	<button
		{...props}
		type="button"
		class={stateButton}
		data-on={!effectiveTrack.visible}
		aria-pressed={!effectiveTrack.visible}
		disabled={inheritedVisible}
		aria-label={effectiveTrack.visible ? m.video_editor_track_hide() : m.video_editor_track_show()}
		onclick={() => run('track.set', { visible: track.visible === false })}
	>
		<ThemeIcon role={effectiveTrack.visible ? 'eye' : 'eye-off'} class="size-3" />
	</button>
{/snippet}

{#snippet lockControl(props: ControlProps)}
	<button
		{...props}
		type="button"
		class={stateButton}
		data-on={effectiveTrack.locked}
		aria-pressed={effectiveTrack.locked}
		disabled={inheritedLocked}
		aria-label={effectiveTrack.locked ? m.video_editor_track_unlock() : m.video_editor_track_lock()}
		onclick={() => run('track.set', { locked: !track.locked })}
	>
		{#if effectiveTrack.locked}
			<ThemeIcon role="lock" class="size-3" />
		{:else}
			<ProtectedIcon icon="editor-unlock" class="size-3" />
		{/if}
	</button>
{/snippet}

<div
	class="group/header flex size-full min-w-0 items-center gap-1 border-e border-[var(--video-editor-border)] ps-1 pe-0.5 {selected
		? 'bg-[var(--video-editor-selection)]'
		: 'bg-[var(--video-editor-panel)]'}"
	data-track-header={track.id}
	role="group"
	aria-label={badge ? `${badge} ${track.name}` : track.name}
	oncontextmenu={openMenuFromContext}
>
	{#if track.isGroup}
		<button
			type="button"
			class="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)]"
			data-track-primary-control
			aria-label={track.isCollapsed
				? m.video_editor_track_group_expand()
				: m.video_editor_track_group_collapse()}
			onclick={oncollapse}
		>
			<ThemeIcon role={track.isCollapsed ? 'chevron-right' : 'chevron-down'} class="size-3.5" />
		</button>
	{:else if badge}
		<Tip
			label={targeted
				? m.video_editor_track_targeted({ badge })
				: m.video_editor_track_target_hint({ badge })}
		>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class="relative inline-flex h-5 w-7 shrink-0 items-center justify-center rounded border font-mono text-[10px] font-semibold focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-0! [@media(pointer:coarse)]:min-w-0! [@media(pointer:coarse)]:after:absolute [@media(pointer:coarse)]:after:-inset-x-2 [@media(pointer:coarse)]:after:-inset-y-3 {child
						? 'ms-2'
						: ''} {targeted
						? audio
							? 'border-transparent bg-[var(--video-editor-clip-audio)] text-[var(--video-editor-clip-label)]'
							: 'border-transparent bg-[var(--video-editor-clip-video)] text-[var(--video-editor-clip-label)]'
						: 'border-[var(--video-editor-border)] text-[var(--video-editor-muted)] hover:text-[var(--video-editor-text)]'}"
					aria-pressed={targeted}
					aria-label={targeted
						? m.video_editor_track_targeted({ badge })
						: m.video_editor_track_target_hint({ badge })}
					data-track-badge={badge}
					data-track-primary-control
					onclick={() => run('track.target')}
				>
					{badge}
				</button>
			{/snippet}
		</Tip>
	{/if}

	<div class="flex min-w-0 flex-1 items-center">
		{#if editingName}
			<Input
				bind:ref={nameInput}
				bind:value={nameDraft}
				class="h-5 rounded border-[var(--video-editor-focus-border)] bg-[var(--video-editor-field)] px-1 py-0 text-[11px] text-[var(--video-editor-field-text)] md:text-[11px]"
				aria-label={m.video_editor_track_rename()}
				onblur={() => finishRename(true)}
				onkeydown={(event) => {
					if (event.key === 'Enter') finishRename(true);
					else if (event.key === 'Escape') finishRename(false);
				}}
			/>
		{:else}
			<button
				type="button"
				dir="auto"
				class="min-h-5 min-w-0 flex-1 cursor-grab touch-none truncate rounded-sm px-0.5 text-start text-[11px] font-medium text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] active:cursor-grabbing [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-0!"
				aria-pressed={selected}
				aria-keyshortcuts={nameAriaKeyShortcuts || undefined}
				data-track-primary-control
				onclick={onselect}
				onpointerdown={onreorderpointerdown}
				ondblclick={startRename}
				onkeydown={nameKeydown}
			>
				{#if showName}{track.name}{:else}<span class="sr-only">{track.name}</span>{/if}
			</button>
		{/if}
	</div>

	{#if touch.current && !editingName}
		<span class="flex shrink-0 flex-col items-center gap-0.5 text-[var(--video-editor-text)]">
			{#if effectiveTrack.locked}<ThemeIcon role="lock" class="size-3" />{/if}
			{#if (audio || track.isGroup) && effectiveTrack.solo}
				<span class="font-mono text-[11px] leading-3 font-semibold" aria-hidden="true">S</span>
			{/if}
			{#if track.isGroup && !effectiveTrack.visible}<ThemeIcon role="eye-off" class="size-3" />{/if}
			{#if !track.isGroup && !syncLockOn}<ThemeIcon role="unlink" class="size-3" />{/if}
		</span>
	{/if}

	<!-- A touch rename needs the whole row, so the switches step aside until it ends. -->
	<div class="flex shrink-0 items-center gap-0.5 {touch.current && editingName ? 'hidden' : ''}">
		{#if !touch.current && !track.isGroup && !syncLockOn}
			<Tip label={m.video_editor_track_sync_lock_off()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={stateButton}
						data-on="true"
						aria-label={m.video_editor_track_sync_lock()}
						onclick={() => run('track.set', { syncLock: true })}
					>
						<ThemeIcon role="unlink" class="size-3" />
					</button>
				{/snippet}
			</Tip>
		{/if}
		{#if audio || track.isGroup}
			{@render guarded(
				effectiveTrack.muted ? m.video_editor_track_unmute() : m.video_editor_track_mute(),
				inheritedMuted ? m.video_editor_track_group_mute_inherited() : null,
				muteControl
			)}
			{#if !touch.current}
				{@render guarded(
					effectiveTrack.solo ? m.video_editor_track_unsolo() : m.video_editor_track_solo(),
					inheritedSolo ? m.video_editor_track_group_solo_inherited() : null,
					soloControl
				)}
			{/if}
		{/if}
		{#if !audio && !(touch.current && track.isGroup)}
			{@render guarded(
				effectiveTrack.visible ? m.video_editor_track_hide() : m.video_editor_track_show(),
				inheritedVisible ? m.video_editor_track_group_visibility_inherited() : null,
				visibleControl
			)}
		{/if}
		{#if !touch.current}
			{@render guarded(
				effectiveTrack.locked ? m.video_editor_track_unlock() : m.video_editor_track_lock(),
				inheritedLocked ? m.video_editor_track_group_lock_inherited() : null,
				lockControl
			)}
		{/if}

		<DropdownMenu.Root
			bind:open={menuOpen}
			onOpenChange={(open) => {
				if (open) onmenuopen();
			}}
		>
			<DropdownMenu.Trigger>
				{#snippet child({ props: menuProps })}
					<button
						{...menuProps}
						type="button"
						class="{stateButton} opacity-60"
						data-track-primary-control
						aria-label={m.video_editor_track_more_actions()}
					>
						<ThemeIcon role="more-horizontal" class="size-3" />
					</button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content
				class="video-editor-theme w-56"
				align="start"
				side="right"
				collisionPadding={8}
			>
				{#if touch.current}
					{#if audio || track.isGroup}
						<DropdownMenu.Item
							disabled={inheritedSolo}
							reason={inheritedSolo ? m.video_editor_track_group_solo_inherited() : undefined}
							onSelect={() => run('track.set', { solo: !track.solo })}
						>
							{effectiveTrack.solo ? m.video_editor_track_unsolo() : m.video_editor_track_solo()}
						</DropdownMenu.Item>
					{/if}
					{#if track.isGroup}
						<DropdownMenu.Item
							onSelect={() => run('track.set', { visible: track.visible === false })}
						>
							{effectiveTrack.visible ? m.video_editor_track_hide() : m.video_editor_track_show()}
						</DropdownMenu.Item>
					{/if}
					<DropdownMenu.Item
						disabled={inheritedLocked}
						reason={inheritedLocked ? m.video_editor_track_group_lock_inherited() : undefined}
						onSelect={() => run('track.set', { locked: !track.locked })}
					>
						{effectiveTrack.locked ? m.video_editor_track_unlock() : m.video_editor_track_lock()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
				{/if}
				{#if track.isGroup}
					<DropdownMenu.Item onclick={startRename}
						>{m.video_editor_track_rename()}</DropdownMenu.Item
					>
					<DropdownMenu.Item onclick={onungroup}>
						{m.video_editor_track_group_ungroup_hint()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item variant="destructive" disabled={!canDelete} onclick={ondeletegroup}>
						{m.video_editor_track_group_delete()}
					</DropdownMenu.Item>
				{:else}
					<DropdownMenu.Item onclick={startRename}>
						{m.video_editor_track_rename()}
						<DropdownMenu.Shortcut>{renameShortcut}</DropdownMenu.Shortcut>
					</DropdownMenu.Item>
					<DropdownMenu.Sub>
						<DropdownMenu.SubTrigger>{m.video_editor_track_height()}</DropdownMenu.SubTrigger>
						<DropdownMenu.SubContent class="video-editor-theme w-40">
							<DropdownMenu.Item onclick={() => run('track.setHeight', { preset: 's' })}>
								{m.video_editor_track_height_small()}
							</DropdownMenu.Item>
							<DropdownMenu.Item onclick={() => run('track.setHeight', { preset: 'm' })}>
								{m.video_editor_track_height_medium()}
							</DropdownMenu.Item>
							<DropdownMenu.Item onclick={() => run('track.setHeight', { preset: 'l' })}>
								{m.video_editor_track_height_large()}
							</DropdownMenu.Item>
						</DropdownMenu.SubContent>
					</DropdownMenu.Sub>
					<DropdownMenu.CheckboxItem
						checked={syncLockOn}
						onCheckedChange={() => run('track.set', { syncLock: !syncLockOn })}
					>
						{m.video_editor_track_sync_lock_label()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						onclick={() => run('track.add', { kind: audio ? 'audio' : 'video', where: 'above' })}
					>
						{m.video_editor_track_add_above()}
					</DropdownMenu.Item>
					<DropdownMenu.Item
						onclick={() => run('track.add', { kind: audio ? 'audio' : 'video', where: 'below' })}
					>
						{m.video_editor_track_add_below()}
					</DropdownMenu.Item>
					<DropdownMenu.Item disabled={!canGroup()} onclick={ongroup}>
						{m.video_editor_track_group_selected()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item disabled={!canCloseGaps()} onclick={onclosegaps}>
						{m.video_editor_track_close_all_gaps()}
					</DropdownMenu.Item>
					<DropdownMenu.Item disabled={emptyTrackCount() === 0} onclick={ondeleteempty}>
						{m.video_editor_track_delete_empty()}
					</DropdownMenu.Item>
					<DropdownMenu.Separator />
					<DropdownMenu.Item
						variant="destructive"
						disabled={!canDelete}
						reason={canDelete ? undefined : m.video_editor_track_keep_one()}
						onclick={() => run('track.remove')}
					>
						{clipCount > 0
							? m.video_editor_track_delete_with_clips({ count: clipCount })
							: m.video_editor_track_delete_only()}
					</DropdownMenu.Item>
				{/if}
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>
</div>
