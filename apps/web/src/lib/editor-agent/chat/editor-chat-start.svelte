<!-- "Describe what you want to make" on the editors' start pages. Shown only when the assistant can answer. -->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { queryClient } from '#lib/query/client.ts';
	import { editorAssistantStatusOptions } from '#lib/query/editor-agent.ts';
	import { startSize, type StartSize } from './start-size';

	let {
		workspaceID,
		kind,
		busy,
		onstart
	}: {
		workspaceID: string;
		kind: 'video' | 'image';
		busy: boolean;
		onstart: (request: string, size: StartSize) => void;
	} = $props();

	const uid = $props.id();
	const status = createQuery(
		() => ({
			...editorAssistantStatusOptions(workspaceID, m.editor_agent_unavailable()),
			enabled: Boolean(workspaceID)
		}),
		() => queryClient
	);
	let request = $state('');

	function start(): void {
		const text = request.trim();
		if (text && !busy) onstart(text, startSize(kind, text));
	}
</script>

{#if status.data?.available}
	<form
		class="mb-8 flex max-w-2xl flex-col gap-2"
		onsubmit={(event) => {
			event.preventDefault();
			start();
		}}
	>
		<label for="{uid}-request" class="text-sm font-medium">{m.editor_chat_start_label()}</label>
		<div class="flex items-end gap-2">
			<Textarea
				id="{uid}-request"
				bind:value={request}
				rows={2}
				maxlength={8000}
				dir="auto"
				class="max-h-40 min-w-0 flex-1"
				placeholder={kind === 'video' ? m.editor_chat_start_video() : m.editor_chat_start_image()}
				onkeydown={(event) => {
					if (event.key !== 'Enter' || event.shiftKey || event.isComposing) return;
					event.preventDefault();
					start();
				}}
			/>
			<Button
				type="submit"
				size="icon"
				class="[@media(pointer:coarse)]:size-11"
				aria-label={m.common_create()}
				disabled={busy || !request.trim()}
			>
				<ThemeIcon role="arrow-right" />
			</Button>
		</div>
	</form>
{/if}
