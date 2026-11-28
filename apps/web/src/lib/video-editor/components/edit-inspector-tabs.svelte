<script lang="ts">
	import { EditorTabs } from '$lib/components/editor-density';
	import { List as TabsList, Trigger as TabsTrigger } from '$lib/components/ui/tabs';
	import { m } from '$lib/paraglide/messages';
	import type { InspectorTab } from '$lib/video-editor/inspector/inspector-view.svelte';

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
			case 'transcript':
				return m.video_editor_transcript();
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
