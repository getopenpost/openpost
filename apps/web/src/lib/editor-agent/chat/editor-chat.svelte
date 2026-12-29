<!-- The Assistant button and its panel, the same in both editors. -->
<script lang="ts">
	import { untrack } from 'svelte';
	import { Dialog as DialogPrimitive } from 'bits-ui';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import * as Sheet from '@openpost/ui/components/sheet';
	import { Button } from '@openpost/ui/components/button';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { EditorConversation } from './conversation.svelte.ts';
	import EditorChatPanel from './editor-chat-panel.svelte';
	import { KeptChats } from './kept';
	import type { ChatEditor } from './types';

	let {
		workspaceID,
		projectID,
		kind,
		sessionID,
		agentWorking = false,
		open = $bindable(false),
		class: className = '',
		loadEditor
	}: {
		workspaceID: string;
		projectID: string;
		kind: 'video' | 'image';
		sessionID: string | null;
		/** Shows on the button that an outside agent is editing. */
		agentWorking?: boolean;
		open?: boolean;
		class?: string;
		loadEditor: () => Promise<ChatEditor>;
	} = $props();

	let mounted = $state(false);
	let preferencesOpen = $state(false);
	let conversation = $state<EditorConversation | null>(null);
	const project = $derived(`${kind}:${workspaceID}:${projectID}`);

	$effect(() => {
		void project;
		untrack(() => {
			preferencesOpen = false;
			// The start page left a request for this project.
			if (new KeptChats(workspaceID).read(kind, projectID).first) open = true;
		});
	});
	$effect(() => {
		if (open) mounted = true;
	});
</script>

<Sheet.Root bind:open>
	<Tip
		label={m.video_editor_agent_assistant()}
		hint={agentWorking ? m.editor_agent_status_working() : m.video_editor_assistant_hint()}
	>
		{#snippet trigger(tooltipProps)}
			<Sheet.Trigger {...tooltipProps}>
				{#snippet child({ props })}
					<Button
						{...props}
						variant={open ? 'secondary' : 'ghost'}
						size="icon-sm"
						class="relative shrink-0 [@media(pointer:coarse)]:size-11 {className}"
						aria-label={m.video_editor_agent_assistant()}
					>
						<ThemeIcon role="assistant" />
						{#if agentWorking}
							<span
								class="absolute end-1.5 bottom-1.5 size-1.5 rounded-full bg-success-foreground motion-safe:animate-pulse"
								aria-hidden="true"
							></span>
						{/if}
					</Button>
				{/snippet}
			</Sheet.Trigger>
		{/snippet}
	</Tip>
	{#if mounted}
		<Sheet.Portal>
			<!-- Not modal: the editor stays usable, and visible above the phone sheet. -->
			<DialogPrimitive.Content
				forceMount
				trapFocus={false}
				preventScroll={false}
				escapeKeydownBehavior="ignore"
				onOpenAutoFocus={(event) => event.preventDefault()}
				onInteractOutside={(event) => event.preventDefault()}
			>
				{#snippet child({ props })}
					<div
						{...props}
						aria-modal="false"
						aria-describedby={undefined}
						hidden={!open}
						inert={!open}
						class="fixed inset-x-0 bottom-0 z-30 h-[50dvh] min-h-64 flex-col border-t border-border bg-background text-foreground outline-none lg:start-auto lg:top-12 lg:h-auto lg:w-80 lg:border-s lg:border-t-0 {open
							? 'flex'
							: 'hidden'}"
						onkeydown={(event) => {
							// Editor shortcuts must not run while someone writes, and Escape in
							// the editor must not close the conversation.
							event.stopPropagation();
							if (event.key === 'Escape' && !event.defaultPrevented && !event.isComposing)
								open = false;
						}}
					>
						<div class="flex shrink-0 items-center gap-1 border-b border-border py-1 ps-3 pe-1">
							{#if preferencesOpen}
								<Button
									variant="ghost"
									size="icon-sm"
									class="-ms-2 [@media(pointer:coarse)]:size-11"
									aria-label={m.common_back()}
									onclick={() => (preferencesOpen = false)}
								>
									<ThemeIcon role="arrow-left" />
								</Button>
							{/if}
							<Sheet.Title class="min-w-0 flex-1 truncate text-sm font-medium">
								{preferencesOpen ? m.common_preferences() : m.video_editor_agent_assistant()}
							</Sheet.Title>
							{#if conversation && !preferencesOpen}
								<DropdownMenu.Root>
									<DropdownMenu.Trigger>
										{#snippet child({ props })}
											<Button
												{...props}
												variant="ghost"
												size="icon-sm"
												class="[@media(pointer:coarse)]:size-11"
												aria-label={m.common_more_options()}
											>
												<ThemeIcon role="more-horizontal" />
											</Button>
										{/snippet}
									</DropdownMenu.Trigger>
									<DropdownMenu.Content align="end">
										<DropdownMenu.Item
											disabled={conversation.turns.length === 0}
											reason={m.editor_chat_new_empty()}
											onSelect={() => conversation?.clear()}
										>
											{m.editor_chat_new()}
										</DropdownMenu.Item>
										<DropdownMenu.Item onSelect={() => (preferencesOpen = true)}>
											{m.common_preferences()}
										</DropdownMenu.Item>
									</DropdownMenu.Content>
								</DropdownMenu.Root>
							{/if}
							<Sheet.Close>
								{#snippet child({ props })}
									<Button
										{...props}
										variant="ghost"
										size="icon-sm"
										class="[@media(pointer:coarse)]:size-11"
										aria-label={m.common_close()}
									>
										<ThemeIcon role="close" />
									</Button>
								{/snippet}
							</Sheet.Close>
						</div>
						<div class="min-h-0 flex-1 pb-[env(safe-area-inset-bottom)]">
							{#key project}
								<EditorChatPanel
									{workspaceID}
									{projectID}
									{kind}
									{sessionID}
									{open}
									{loadEditor}
									bind:preferencesOpen
									bind:conversation
								/>
							{/key}
						</div>
					</div>
				{/snippet}
			</DialogPrimitive.Content>
		</Sheet.Portal>
	{/if}
</Sheet.Root>
