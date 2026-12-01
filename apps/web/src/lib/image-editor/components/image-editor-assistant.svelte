<script lang="ts">
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import * as Sheet from '#lib/components/ui/sheet/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import HostedChatPanel from '#lib/editor-agent/hosted-chat-panel.svelte';
	import IconTooltip from './icon-tooltip.svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { editorAssistantStatusOptions } from '#lib/query/editor-agent.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { assistantUnavailable } from '#lib/editor-agent/assistant-availability.ts';

	let {
		workspaceId,
		projectId,
		sessionId,
		status = 'disconnected'
	}: {
		workspaceId: string;
		projectId: string;
		sessionId: string | null;
		status?: 'connected' | 'disconnected' | 'working';
	} = $props();
	let open = $state(false);
	let mounted = $state(false);
	const assistantStatus = createQuery(
		() => editorAssistantStatusOptions(workspaceId, m.editor_agent_unavailable()),
		() => queryClient
	);
	const unavailableMessage = $derived(
		assistantStatus.data?.available === false || assistantStatus.isError
			? assistantUnavailable(assistantStatus.data?.reason, assistantStatus.isError).message
			: ''
	);
	// The panel is the assistant, so its availability outranks an agent connection.
	const statusLabel = $derived(
		unavailableMessage
			? `${m.video_editor_agent_assistant()}: ${unavailableMessage}`
			: status === 'working'
				? m.editor_agent_status_working()
				: status === 'connected'
					? m.editor_agent_status_connected()
					: m.video_editor_agent_assistant()
	);
</script>

<Sheet.Root
	{open}
	onOpenChange={(next) => {
		open = next;
		if (next) mounted = true;
	}}
>
	<IconTooltip label={statusLabel}>
		{#snippet trigger(tooltipProps)}
			{#if unavailableMessage}
				<span {...tooltipProps} class="inline-flex">
					<Button
						variant="ghost"
						size="icon-sm"
						disabled
						class="relative size-8 shrink-0 [@media(pointer:coarse)]:size-11"
						aria-label={statusLabel}
					>
						<ThemeIcon role="assistant" />
					</Button>
				</span>
			{:else}
				<Sheet.Trigger {...tooltipProps}>
					{#snippet child({ props })}
						<Button
							{...props}
							variant={open ? 'secondary' : 'ghost'}
							size="icon-sm"
							class="relative size-8 shrink-0 [@media(pointer:coarse)]:size-11"
							aria-label={statusLabel}
						>
							<ThemeIcon role="assistant" />
							{#if status !== 'disconnected'}
								<span
									class="absolute end-1.5 bottom-1.5 size-1.5 rounded-full bg-success-foreground {status ===
									'working'
										? 'motion-safe:animate-pulse'
										: ''}"
									aria-hidden="true"
								></span>
							{/if}
						</Button>
					{/snippet}
				</Sheet.Trigger>
			{/if}
		{/snippet}
	</IconTooltip>
	{#if mounted}
		<Sheet.Portal>
			<!-- Use the dialog behavior without the modal sheet scrim so the canvas stays usable. -->
			<DialogPrimitive.Content
				forceMount
				trapFocus={false}
				preventScroll={false}
				onInteractOutside={(event) => event.preventDefault()}
			>
				{#snippet child({ props })}
					<div
						{...props}
						aria-modal="false"
						aria-describedby={undefined}
						hidden={!open}
						inert={!open}
						class="fixed inset-x-0 bottom-0 z-30 h-[60dvh] min-h-64 flex-col border-t border-border bg-background text-foreground outline-none lg:start-auto lg:top-20 lg:h-auto lg:w-80 lg:border-s lg:border-t-0 {open
							? 'flex'
							: 'hidden'}"
						onkeydown={(event) => {
							if (event.key !== 'Escape') event.stopPropagation();
						}}
					>
						<div
							class="flex shrink-0 items-center justify-between border-b border-border px-3 py-1"
						>
							<Sheet.Title class="text-sm font-medium"
								>{m.video_editor_agent_assistant()}</Sheet.Title
							>
							<Sheet.Close>
								{#snippet child({ props })}
									<Button
										{...props}
										variant="ghost"
										size="icon-sm"
										class="size-8 [@media(pointer:coarse)]:size-11"
										aria-label={m.common_close()}
									>
										<ThemeIcon role="close" />
									</Button>
								{/snippet}
							</Sheet.Close>
						</div>
						<div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
							<HostedChatPanel {workspaceId} {projectId} {sessionId} kind="image" />
						</div>
					</div>
				{/snippet}
			</DialogPrimitive.Content>
		</Sheet.Portal>
	{/if}
</Sheet.Root>
