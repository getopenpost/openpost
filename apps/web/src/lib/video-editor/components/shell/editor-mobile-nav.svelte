<!-- Phone pane switcher for the Edit workspace, hidden from the lg breakpoint. -->
<script lang="ts">
	import { reviewStore } from '../../review/review-store.svelte';
	import { segments } from '@openpost/ui/motion';
	import { m } from '#lib/paraglide/messages.js';
	import {
		ProtectedIcon,
		ThemeIcon,
		type ProtectedIconRole
	} from '@openpost/ui/themes/icons/index';
	import {
		leftGroupForPanel,
		type LeftRailGroup
	} from '#lib/video-editor/shell/editor-layout.svelte.ts';
	import { getEditorShell } from '#lib/video-editor/shell/editor-shell.svelte.ts';

	const { layout } = getEditorShell();
	const groups: { group: LeftRailGroup; icon: ProtectedIconRole | null; label: () => string }[] = [
		{ group: 'media', icon: 'editor-media', label: m.common_media },
		{ group: 'text', icon: 'editor-text', label: m.video_editor_tool_text },
		{ group: 'speech', icon: 'editor-speech', label: m.video_editor_tool_speech },
		{ group: 'effects', icon: 'editor-effects', label: m.common_effects },
		{ group: 'notes', icon: null, label: m.compose_ai_context_notes }
	];
	const buttonClass =
		'flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center gap-0.5 rounded px-0 text-[10px] text-[var(--video-editor-muted)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] [&.active]:text-navigation-active-foreground';
</script>

<nav
	{@attach segments}
	data-slot="editor-bottom-nav"
	class="segments z-30 flex shrink-0 items-stretch gap-0 border-t border-[var(--video-editor-border)] bg-[var(--video-editor-panel)] px-1 pt-1 [--thumb-fill:var(--navigation-active)] [--thumb-shadow:none] lg:hidden"
	aria-label={m.video_editor_mobile_panels()}
>
	{#each groups as entry (entry.group)}
		{@const count = entry.group === 'notes' ? reviewStore.openNotes.length : 0}
		{@const active =
			layout.mobileEditPane === 'assets' && leftGroupForPanel(layout.leftPanel) === entry.group}
		<button
			type="button"
			class:active
			class={buttonClass}
			aria-controls="video-editor-assets-panel"
			aria-pressed={active}
			aria-label={count ? m.video_editor_notes_count({ count }) : entry.label()}
			onclick={() => {
				layout.mobileEditPane = 'assets';
				layout.openLeftGroup(entry.group);
			}}
		>
			{#if entry.icon}
				<ProtectedIcon icon={entry.icon} class="size-4" />
			{:else}
				<span class="flex items-center gap-0.5 tabular-nums"
					><ThemeIcon role="feedback" class="size-4" />{count || ''}</span
				>
			{/if}
			<span class="max-w-full truncate">{entry.label()}</span>
		</button>
	{/each}
	<button
		type="button"
		class:active={layout.mobileEditPane === 'tools'}
		class={buttonClass}
		aria-controls="video-editor-tools-panel"
		aria-pressed={layout.mobileEditPane === 'tools'}
		onclick={() => (layout.mobileEditPane = 'tools')}
	>
		<ThemeIcon role="settings" class="size-4" />
		<span class="max-w-full truncate max-[360px]:hidden">{m.common_properties()}</span>
		<span class="max-w-full truncate min-[360px]:hidden">{m.common_tools()}</span>
	</button>
	<button
		type="button"
		class:active={layout.mobileEditPane === 'program'}
		class={buttonClass}
		aria-pressed={layout.mobileEditPane === 'program'}
		onclick={() => (layout.mobileEditPane = 'program')}
	>
		<ProtectedIcon icon="editor-transitions" class="size-4" />
		<span class="max-w-full truncate">{m.video_editor_timeline()}</span>
	</button>
</nav>
