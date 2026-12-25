<script lang="ts">
	import AppSelect from '#lib/components/app-select.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import type { EditorPreferences } from '../preferences';
	import PreferencesPanel from '../preferences-panel.svelte';
	import type { ChatStyle } from './types';

	let {
		workspaceID,
		projectID,
		kind,
		revision,
		style = $bindable()
	}: {
		workspaceID: string;
		projectID: string;
		kind: 'video' | 'image';
		revision: number;
		style: ChatStyle;
	} = $props();

	let preferences = $state.raw<EditorPreferences | null>(null);

	function builtInName(id: string | undefined): string | undefined {
		switch (id) {
			case 'builtin:clean-demo':
				return m.editor_agent_clean_demo();
			case 'builtin:talking-head':
				return m.editor_agent_talking_head();
			case 'builtin:fast-short':
				return m.editor_agent_fast_short();
			case 'builtin:calm-explainer':
				return m.editor_agent_calm_explainer();
			case 'builtin:announcement':
				return m.editor_agent_announcement();
		}
	}
	const options = $derived([
		{ value: 'match@0', label: m.editor_agent_match() },
		{ value: 'auto@0', label: m.editor_agent_auto() },
		...(preferences?.styles ?? []).map((entry) => ({
			value: `${entry.id}@${entry.version}`,
			label: builtInName(entry.id) ?? `${entry.name} (v${entry.version})`
		}))
	]);
</script>

<div class="min-h-0 flex-1 overflow-y-auto">
	<div class="space-y-1 p-3">
		<AppSelect
			value={`${style.id}@${style.version}`}
			{options}
			ariaLabel={m.editor_agent_style()}
			onValueChange={(value) => {
				const at = value.lastIndexOf('@');
				style = { id: value.slice(0, at), version: Number(value.slice(at + 1)) };
			}}
		/>
		<p class="text-xs text-muted-foreground">{m.editor_agent_style_help()}</p>
	</div>
	<PreferencesPanel
		workspaceId={workspaceID}
		projectId={projectID}
		{kind}
		{revision}
		onchange={(data) => {
			preferences = data;
			const kept = (data.styles ?? []).some(
				(entry) => entry.id === style.id && entry.version === style.version
			);
			if (style.version > 0 && !kept) style = { id: 'match', version: 0 };
		}}
	/>
</div>
