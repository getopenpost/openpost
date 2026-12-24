<!--
	The timeline toolbar: one row with the sequence switcher, tools and their
	hint chip, edit actions, toggles and markers on the left, and fixed slots
	for mixer, keyframes and zoom on the right. Every button runs
	a registered command or a panel toggle; nothing here edits directly. On a coarse
	pointer the four toggles move into the options menu, the row scrolls when it is
	still too long, and the options menu stays in view.
-->
<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { mergeProps } from 'bits-ui';
	import { MediaQuery } from 'svelte/reactivity';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { EditorSlider } from '#lib/components/editor-density/index.ts';
	import {
		ProtectedIcon,
		ThemeIcon,
		type ProtectedIconRole
	} from '@openpost/ui/themes/icons/index';
	import { formatShortcutBinding, type EditorShortcutId } from '@openpost/editor-shared/settings';
	import { editorCommands } from '#lib/video-editor/commands/registry.ts';
	import type { EditorCommandArguments } from '#lib/video-editor/commands/types.ts';
	import { keyboardShortcuts } from '#lib/video-editor/settings/keyboard-shortcuts.svelte.ts';
	import { editorSettings } from '#lib/video-editor/settings/editor-settings.svelte.ts';
	import { previewPlaybackSettings } from '#lib/video-editor/preview/playback-settings.svelte.ts';
	import { timelineStore } from '#lib/video-editor/timeline/stores/timeline-store.svelte.ts';
	import {
		TRIM_TOOLS,
		isTrimTool,
		timelineTool,
		type TimelineTool,
		type TrimTool
	} from '#lib/video-editor/timeline/stores/timeline-tool-store.svelte.ts';
	import { timelineZoomToSlider } from '#lib/video-editor/timeline/zoom.ts';
	import type { TimelineMarker } from '#lib/video-editor/project/types.ts';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import MarkerListPopover from './marker-list-popover.svelte';
	import SequenceSwitcher from './sequence-switcher.svelte';

	let {
		zoom,
		hint = null,
		mixerOpen,
		keyframesOpen,
		keyframesDisabledReason,
		onzoomslider,
		onfit,
		ontogglemixer,
		ontogglekeyframes,
		onaddmarker,
		onselectmarker,
		onedit
	}: {
		zoom: number;
		/** A transient hint (smart trim intent, keyboard move) shown in the hint chip. */
		hint?: string | null;
		mixerOpen: boolean;
		keyframesOpen: boolean;
		/** Why keyframes are unavailable, or null when a clip is selected. */
		keyframesDisabledReason: string | null;
		onzoomslider: (position: number) => void;
		onfit: () => void;
		ontogglemixer: () => void;
		ontogglekeyframes: () => void;
		onaddmarker: () => void;
		onselectmarker: (marker: TimelineMarker) => void;
		onedit: () => void;
	} = $props();

	const TOOL_ICONS = {
		select: 'editor-select',
		razor: 'editor-cut',
		slip: 'editor-move',
		slide: 'editor-trim-tools',
		'rate-stretch': 'editor-speed',
		'track-push': 'editor-ripple-delete'
	} satisfies Record<TimelineTool, ProtectedIconRole>;
	const TOOL_COMMANDS = {
		select: 'tool.select',
		razor: 'tool.blade',
		slip: 'tool.slip',
		slide: 'tool.slide',
		'rate-stretch': 'tool.rateStretch',
		'track-push': 'tool.trackPush'
	} satisfies Record<TimelineTool, string>;
	const TOOL_SHORTCUTS = {
		select: 'SELECTION_TOOL',
		razor: 'RAZOR_TOOL',
		slip: 'SLIP_TOOL',
		slide: 'SLIDE_TOOL',
		'rate-stretch': 'RATE_STRETCH_TOOL',
		'track-push': undefined
	} satisfies Record<TimelineTool, EditorShortcutId | undefined>;

	function toolLabel(tool: TimelineTool): string {
		switch (tool) {
			case 'select':
				return m.video_editor_tool_select();
			case 'razor':
				return m.video_editor_tool_blade();
			case 'slip':
				return m.video_editor_tool_slip();
			case 'slide':
				return m.video_editor_tool_slide();
			case 'rate-stretch':
				return m.video_editor_tool_rate_stretch();
			case 'track-push':
				return m.video_editor_tool_track_push();
		}
	}

	function toolHint(tool: TimelineTool): string | null {
		switch (tool) {
			case 'razor':
				return m.video_editor_tool_hint_razor();
			case 'slip':
				return m.video_editor_tool_hint_slip();
			case 'slide':
				return m.video_editor_tool_hint_slide();
			case 'rate-stretch':
				return m.video_editor_tool_hint_rate_stretch();
			case 'track-push':
				return m.video_editor_tool_hint_track_push();
			default:
				return null;
		}
	}

	function shortcut(id: EditorShortcutId | undefined): string {
		const binding = id ? keyboardShortcuts.bindings[id] : '';
		return binding ? formatShortcutBinding(binding) : '';
	}

	function run(id: string, args: EditorCommandArguments = {}): void {
		void editorCommands.invoke(id, args);
	}

	const touch = new MediaQuery('pointer: coarse');
	const tool = $derived(timelineTool.tool);
	const activeTrimTool = $derived<TrimTool | null>(isTrimTool(tool) ? tool : null);
	const toolHintText = $derived(toolHint(tool));
	const escapeLabel = $derived(formatShortcutBinding('escape'));
	const chipText = $derived(hint ?? toolHintText);
	const zoomPercent = $derived(Math.round(zoom * 100));
	const cutListFormats = $derived([
		['csv-timecode', m.video_editor_cut_list_format_csv_timecode()],
		['csv-seconds', m.video_editor_cut_list_format_csv_seconds()],
		['tsv-timecode', m.video_editor_cut_list_format_tsv()],
		['chapters', m.video_editor_cut_list_format_chapters()],
		['srt', m.video_editor_cut_list_format_srt()]
	] as const);

	const iconButton =
		'inline-flex size-7 shrink-0 items-center justify-center rounded text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:pointer-events-none disabled:opacity-40 aria-pressed:bg-[var(--video-editor-selection)] aria-pressed:text-[var(--video-editor-selection-text)] [@media(pointer:coarse)]:size-11';
	// Toggles read as on with a neutral wash and full-contrast icon: Export stays the only accent.
	const toggleButton = iconButton.replace(
		'aria-pressed:bg-[var(--video-editor-selection)] aria-pressed:text-[var(--video-editor-selection-text)]',
		'aria-pressed:bg-[var(--video-editor-control-hover)] aria-pressed:text-[var(--video-editor-text)] aria-pressed:ring-1 aria-pressed:ring-[var(--video-editor-border)] aria-pressed:ring-inset'
	);
	const separator = 'mx-1 h-4 w-px shrink-0 bg-[var(--video-editor-border)]';
</script>

<div
	class="flex h-9 max-w-full min-w-0 shrink-0 items-center gap-0.5 border-b border-[var(--video-editor-border)] px-2 [@media(pointer:coarse)]:h-12"
	role="toolbar"
	aria-label={m.video_editor_timeline()}
	data-timeline-toolbar
>
	<div
		class="contents [@media(pointer:coarse)]:flex [@media(pointer:coarse)]:min-w-0 [@media(pointer:coarse)]:flex-1 [@media(pointer:coarse)]:[scrollbar-width:none] [@media(pointer:coarse)]:items-center [@media(pointer:coarse)]:gap-0.5 [@media(pointer:coarse)]:overflow-x-auto [@media(pointer:coarse)]:[mask-image:linear-gradient(to_right,black_calc(100%-16px),transparent)] [@media(pointer:coarse)]:pe-4"
	>
		<SequenceSwitcher />
		<span class={separator} aria-hidden="true"></span>

		<div
			class="flex shrink-0 items-center gap-px rounded border border-[var(--video-editor-border)] p-px"
			role="group"
			aria-label={m.video_editor_tools()}
		>
			{#each ['select', 'razor'] as const as option (option)}
				<Tip label={toolLabel(option)} shortcut={shortcut(TOOL_SHORTCUTS[option])}>
					{#snippet trigger(props)}
						<button
							{...props}
							type="button"
							class="{iconButton} size-6!"
							aria-pressed={tool === option}
							aria-label={toolLabel(option)}
							data-timeline-tool={option}
							onclick={() => run(TOOL_COMMANDS[option])}
						>
							<ProtectedIcon icon={TOOL_ICONS[option]} class="size-3.5" />
						</button>
					{/snippet}
				</Tip>
			{/each}
			<DropdownMenu.Root>
				<DropdownMenu.Trigger>
					{#snippet child({ props: menuProps })}
						<Tip
							label={m.video_editor_tool_trim_tools()}
							hint={m.video_editor_tool_trim_tools_hint()}
						>
							{#snippet trigger(tipProps)}
								<button
									{...mergeProps(menuProps, tipProps)}
									type="button"
									class="{iconButton} h-6! w-auto! gap-0.5 px-1"
									aria-pressed={activeTrimTool !== null}
									aria-label={activeTrimTool
										? `${m.video_editor_tool_trim_tools()}: ${toolLabel(activeTrimTool)}`
										: m.video_editor_tool_trim_tools()}
									data-timeline-tool="trim"
								>
									<ProtectedIcon icon={TOOL_ICONS[activeTrimTool ?? 'slide']} class="size-3.5" />
									<ThemeIcon role="chevron-down" class="size-2.5" />
								</button>
							{/snippet}
						</Tip>
					{/snippet}
				</DropdownMenu.Trigger>
				<DropdownMenu.Content class="video-editor-theme w-56" align="start" collisionPadding={8}>
					{#each TRIM_TOOLS as option (option)}
						<DropdownMenu.CheckboxItem
							checked={tool === option}
							onCheckedChange={() => run(TOOL_COMMANDS[option])}
						>
							<ProtectedIcon icon={TOOL_ICONS[option]} class="size-3.5" />
							{toolLabel(option)}
							{#if TOOL_SHORTCUTS[option]}
								<DropdownMenu.Shortcut>{shortcut(TOOL_SHORTCUTS[option])}</DropdownMenu.Shortcut>
							{/if}
						</DropdownMenu.CheckboxItem>
					{/each}
				</DropdownMenu.Content>
			</DropdownMenu.Root>
		</div>

		<span class={separator} aria-hidden="true"></span>
		<Tip label={m.video_editor_split()} shortcut={shortcut('SPLIT_AT_PLAYHEAD_ALT')}>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class={iconButton}
					aria-label={m.video_editor_split()}
					onclick={() => run('clip.split')}
				>
					<ProtectedIcon icon="editor-split" class="size-3.5" />
				</button>
			{/snippet}
		</Tip>
		<Tip
			label={m.video_editor_ripple_delete()}
			shortcut={shortcut('RIPPLE_DELETE')}
			hint={m.video_editor_ripple_delete_hint()}
		>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class={iconButton}
					aria-label={m.video_editor_ripple_delete()}
					onclick={() => run('clip.rippleDelete')}
				>
					<ProtectedIcon icon="editor-ripple-delete" class="size-3.5" />
				</button>
			{/snippet}
		</Tip>

		<span class={separator} aria-hidden="true"></span>
		{#if !touch.current}
			<Tip label={m.video_editor_ripple_trim()} hint={m.video_editor_ripple_trim_hint()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={toggleButton}
						aria-pressed={timelineStore.rippleTrimEnabled}
						aria-label={m.video_editor_ripple_trim()}
						onclick={() => run('timeline.toggleRippleTrim')}
					>
						<ProtectedIcon icon="editor-ripple-trim" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_snap()}
				shortcut={shortcut('TOGGLE_SNAP')}
				hint={m.video_editor_snap_hint()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={toggleButton}
						aria-pressed={timelineStore.snapEnabled}
						aria-label={m.video_editor_snap()}
						onclick={() => run('timeline.toggleSnap')}
					>
						<ProtectedIcon icon="editor-snap" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip
				label={m.video_editor_linked_selection()}
				shortcut={shortcut('TOGGLE_LINKED_SELECTION')}
				hint={m.video_editor_linked_selection_hint()}
			>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={toggleButton}
						aria-pressed={timelineStore.linkedSelectionEnabled}
						aria-label={m.video_editor_linked_selection()}
						onclick={() => run('timeline.toggleLinkedSelection')}
					>
						<ThemeIcon role="link" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip label={m.video_editor_audio_skimming()} hint={m.video_editor_audio_skimming_hint()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={toggleButton}
						aria-pressed={previewPlaybackSettings.audioSkimmingEnabled}
						aria-label={m.video_editor_audio_skimming()}
						onclick={() => run('timeline.toggleAudioSkimming')}
					>
						<ProtectedIcon icon="editor-skim" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<span class={separator} aria-hidden="true"></span>
		{/if}
		<Tip label={m.video_editor_add_marker()} shortcut={shortcut('ADD_MARKER')}>
			{#snippet trigger(props)}
				<button
					{...props}
					type="button"
					class={iconButton}
					aria-label={m.video_editor_add_marker()}
					onclick={onaddmarker}
				>
					<ProtectedIcon icon="editor-marker" class="size-3.5" />
				</button>
			{/snippet}
		</Tip>
		<MarkerListPopover {onedit} onselect={onselectmarker} />

		<!-- Last on this side: a hint comes and goes with the pointer, and no button may move for it. -->
		{#if chipText}
			<p
				class="ms-1 flex h-6 min-w-0 shrink items-center gap-1.5 truncate rounded bg-[var(--video-editor-accent-soft)] px-2 text-xs text-[var(--video-editor-text)]"
				role="status"
				aria-live="polite"
				data-timeline-hint
			>
				<span class="truncate">{chipText}</span>
				{#if !hint && toolHintText}
					<kbd
						class="shrink-0 rounded border border-[var(--video-editor-border)] px-1 font-sans text-[10px] text-[var(--video-editor-muted)]"
						>{escapeLabel}</kbd
					>
				{/if}
			</p>
		{/if}

		<div class="ms-auto flex shrink-0 items-center gap-0.5">
			<Tip label={m.video_editor_mixer()} hint={m.video_editor_mixer_toggle_hint()}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={toggleButton}
						aria-pressed={mixerOpen}
						aria-label={m.video_editor_mixer()}
						onclick={ontogglemixer}
					>
						<ThemeIcon role="controls" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<!-- A disabled button gets no pointer events, so the wrapper carries the reason. -->
			<Tip
				label={keyframesDisabledReason ?? m.video_editor_keyframes()}
				shortcut={keyframesDisabledReason ? '' : shortcut('TOGGLE_KEYFRAME_EDITOR')}
			>
				{#snippet trigger(props)}
					<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
					<span {...props} class="inline-flex" tabindex={keyframesDisabledReason ? 0 : undefined}>
						<button
							type="button"
							class={iconButton}
							aria-pressed={keyframesOpen && !keyframesDisabledReason}
							aria-label={keyframesDisabledReason
								? `${m.video_editor_keyframes()}. ${keyframesDisabledReason}`
								: m.video_editor_keyframes()}
							disabled={keyframesDisabledReason !== null}
							onclick={ontogglekeyframes}
						>
							<ProtectedIcon icon="editor-keyframe" class="size-3.5" />
						</button>
					</span>
				{/snippet}
			</Tip>

			<span class={separator} aria-hidden="true"></span>
			<Tip label={m.common_zoom_out()} shortcut={shortcut('ZOOM_OUT')}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={iconButton}
						aria-label={m.common_zoom_out()}
						onclick={() => run('timeline.zoomOut')}
					>
						<ProtectedIcon icon="editor-zoom-out" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<EditorSlider
				tip
				class="w-24 shrink-0"
				label={m.common_zoom()}
				value={timelineZoomToSlider(zoom)}
				min={0}
				max={1}
				step={0.001}
				valueText={`${zoomPercent}%`}
				oninput={onzoomslider}
				oncommit={onzoomslider}
			/>
			<Tip label={m.common_zoom_in()} shortcut={shortcut('ZOOM_IN')}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class={iconButton}
						aria-label={m.common_zoom_in()}
						onclick={() => run('timeline.zoomIn')}
					>
						<ProtectedIcon icon="editor-zoom-in" class="size-3.5" />
					</button>
				{/snippet}
			</Tip>
			<Tip label={m.video_editor_zoom_fit()} shortcut={shortcut('ZOOM_TO_FIT')}>
				{#snippet trigger(props)}
					<button
						{...props}
						type="button"
						class="h-7 shrink-0 rounded px-1.5 text-xs font-medium text-[var(--video-editor-muted)] hover:bg-[var(--video-editor-control-hover)] hover:text-[var(--video-editor-text)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
						aria-label={m.video_editor_zoom_fit()}
						onclick={onfit}
					>
						{m.video_editor_preview_zoom_fit()}
					</button>
				{/snippet}
			</Tip>
		</div>
	</div>
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props: menuProps })}
				<button
					{...menuProps}
					type="button"
					class={iconButton}
					aria-label={m.video_editor_timeline_options()}
					data-timeline-menu
				>
					<ThemeIcon role="more-horizontal" class="size-3.5" />
				</button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content
			class="video-editor-theme max-h-(--bits-dropdown-menu-content-available-height) w-60 overflow-y-auto"
			align="end"
			collisionPadding={8}
		>
			<DropdownMenu.Group data-timeline-menu-tracks>
				<DropdownMenu.Item onclick={() => run('track.add', { kind: 'video' })}>
					{m.video_editor_track_add_video()}
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => run('track.add', { kind: 'audio' })}>
					{m.video_editor_track_add_audio()}
				</DropdownMenu.Item>
				<DropdownMenu.Sub>
					<DropdownMenu.SubTrigger>{m.video_editor_track_height_all()}</DropdownMenu.SubTrigger>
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
			</DropdownMenu.Group>
			<DropdownMenu.Separator />
			{#if touch.current}
				<DropdownMenu.Group>
					<DropdownMenu.CheckboxItem
						checked={timelineStore.rippleTrimEnabled}
						onCheckedChange={() => run('timeline.toggleRippleTrim')}
					>
						{m.video_editor_ripple_trim()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.CheckboxItem
						checked={timelineStore.snapEnabled}
						onCheckedChange={() => run('timeline.toggleSnap')}
					>
						{m.video_editor_snap()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.CheckboxItem
						checked={timelineStore.linkedSelectionEnabled}
						onCheckedChange={() => run('timeline.toggleLinkedSelection')}
					>
						{m.video_editor_linked_selection()}
					</DropdownMenu.CheckboxItem>
					<DropdownMenu.CheckboxItem
						checked={previewPlaybackSettings.audioSkimmingEnabled}
						onCheckedChange={() => run('timeline.toggleAudioSkimming')}
					>
						{m.video_editor_audio_skimming()}
					</DropdownMenu.CheckboxItem>
				</DropdownMenu.Group>
				<DropdownMenu.Separator />
			{/if}
			<DropdownMenu.Group data-timeline-menu-view>
				<DropdownMenu.CheckboxItem
					checked={editorSettings.showFilmstrips}
					onCheckedChange={() => run('timeline.toggleFilmstrips')}
				>
					{m.video_editor_settings_show_filmstrips()}
				</DropdownMenu.CheckboxItem>
				<DropdownMenu.CheckboxItem
					checked={editorSettings.showWaveforms}
					onCheckedChange={() => run('timeline.toggleWaveforms')}
				>
					{m.video_editor_settings_show_waveforms()}
				</DropdownMenu.CheckboxItem>
				<DropdownMenu.CheckboxItem
					checked={editorSession.snapCutsToKeyframes}
					onCheckedChange={() => run('snapping.toggleKeyframeCuts')}
				>
					{m.video_editor_snap_cuts_command()}
				</DropdownMenu.CheckboxItem>
			</DropdownMenu.Group>
			<DropdownMenu.Separator />
			<DropdownMenu.Group data-timeline-menu-cut-list>
				<DropdownMenu.Item
					disabled={timelineStore.inPoint === null || timelineStore.outPoint === null}
					onclick={() => run('range.extract')}
				>
					{m.video_editor_shortcuts_command_extract()}
					<DropdownMenu.Shortcut>{shortcut('EXTRACT_IN_OUT')}</DropdownMenu.Shortcut>
				</DropdownMenu.Item>
				<DropdownMenu.Item onclick={() => run('cutList.import')}>
					{m.video_editor_cut_list_import()}
				</DropdownMenu.Item>
				<DropdownMenu.Sub>
					<DropdownMenu.SubTrigger disabled={timelineStore.items.length === 0}>
						{m.video_editor_cut_list_export()}
					</DropdownMenu.SubTrigger>
					<DropdownMenu.SubContent class="video-editor-theme w-52">
						{#each cutListFormats as [format, label] (format)}
							<DropdownMenu.Item onclick={() => run('cutList.export', { format })}>
								{label}
							</DropdownMenu.Item>
						{/each}
					</DropdownMenu.SubContent>
				</DropdownMenu.Sub>
			</DropdownMenu.Group>
		</DropdownMenu.Content>
	</DropdownMenu.Root>
</div>
