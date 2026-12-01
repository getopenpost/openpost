<script lang="ts">
	import { EditorTabs } from '#lib/components/editor-density/index.ts';
	import { List as TabsList, Trigger as TabsTrigger } from '#lib/components/ui/tabs/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { InspectorTab } from '#lib/video-editor/inspector/inspector-view.svelte.ts';

	let {
		tabs,
		value = $bindable('edit')
	}: {
		tabs: readonly InspectorTab[];
		value?: InspectorTab;
	} = $props();

	function label(tab: InspectorTab): string {
		switch (tab) {
			case 'animate':
				return m.video_editor_inspector_animate();
			default:
				return m.video_editor_inspector_edit();
		}
	}

	function select(next: string): void {
		const tab = tabs.find((candidate) => candidate === next);
		if (!tab || tab === value) return;
		value = tab;
	}
</script>

<EditorTabs
	{value}
	onValueChange={select}
	class="shrink-0 border-b border-[var(--video-editor-border)]"
>
	<TabsList aria-label={m.video_editor_inspector()}>
		{#each tabs as tab (tab)}
			<TabsTrigger value={tab} data-edit-inspector-tab={tab}>{label(tab)}</TabsTrigger>
		{/each}
	</TabsList>
</EditorTabs>
