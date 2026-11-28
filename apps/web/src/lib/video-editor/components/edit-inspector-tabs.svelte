<script lang="ts">
	import { EditorTabs } from '$lib/components/editor-density';
	import { List as TabsList, Trigger as TabsTrigger } from '$lib/components/ui/tabs';
	import { m } from '$lib/paraglide/messages';
	import type { EditInspectorTab } from './edit-inspector-tabs';

	let {
		tabs,
		value = $bindable('properties'),
		onchange = () => {}
	}: {
		tabs: readonly EditInspectorTab[];
		value?: EditInspectorTab;
		onchange?: (tab: EditInspectorTab) => void;
	} = $props();

	function label(tab: EditInspectorTab): string {
		switch (tab) {
			case 'motion':
				return m.video_editor_inspector_animation();
			case 'effects':
				return m.video_editor_effects();
			case 'transcript':
				return m.video_editor_transcript();
			default:
				return m.video_editor_inspector();
		}
	}

	function select(next: string): void {
		const tab = tabs.find((candidate) => candidate === next);
		if (!tab || tab === value) return;
		value = tab;
		onchange(tab);
	}
</script>

<EditorTabs
	{value}
	onValueChange={select}
	class="shrink-0 border-t border-[var(--video-editor-border)]"
>
	<TabsList aria-label={m.video_editor_inspector()}>
		{#each tabs as tab (tab)}
			<TabsTrigger value={tab} data-edit-inspector-tab={tab}>{label(tab)}</TabsTrigger>
		{/each}
	</TabsList>
</EditorTabs>
