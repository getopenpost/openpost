<!-- The conversation with an open editor: requests, what was done, and the box to ask for more. -->
<script lang="ts">
	import { onDestroy, onMount, tick, untrack } from 'svelte';
	import { createQuery } from '@tanstack/svelte-query';
	import { editorPreferencesQueryKeys } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import SectionLoading from '#lib/components/section-loading.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { queryClient } from '#lib/query/client.ts';
	import { editorAssistantStatusOptions } from '#lib/query/editor-agent.ts';
	import { auth } from '#lib/stores/auth.ts';
	import { askServer } from './ask-server';
	import { createChatGenerator } from './generation';
	import { EditorConversation, type ConversationOptions } from './conversation.svelte.ts';
	import EditorChatPreferences from './editor-chat-preferences.svelte';
	import EditorChatTurn from './editor-chat-turn.svelte';
	import EditorChatUnavailable from './editor-chat-unavailable.svelte';
	import { KeptChats } from './kept';
	import { pictureForModel } from './pictures';
	import { chatSuggestions } from './suggestions';
	import type { ChatAttachment, ChatEditor, ChatStyle } from './types';

	let {
		workspaceID,
		projectID,
		kind,
		sessionID,
		open,
		preferencesOpen = $bindable(false),
		loadEditor,
		ask,
		generator,
		conversation = $bindable(null)
	}: {
		workspaceID: string;
		projectID: string;
		kind: 'video' | 'image';
		sessionID: string | null;
		open: boolean;
		preferencesOpen?: boolean;
		loadEditor: () => Promise<ChatEditor>;
		/** Answers without a server, for tests. */
		ask?: ConversationOptions['ask'];
		generator?: ConversationOptions['generator'];
		conversation?: EditorConversation | null;
	} = $props();

	interface Attachment extends Partial<ChatAttachment> {
		key: string;
		name: string;
		state: 'adding' | 'ready' | 'failed';
	}

	const uid = $props.id();
	const status = createQuery(
		() => editorAssistantStatusOptions(workspaceID, m.editor_agent_unavailable()),
		() => queryClient
	);
	const available = $derived(
		ask ? true : (status.data?.available ?? (status.isError ? false : null))
	);

	let editor = $state.raw<ChatEditor | null>(null);
	let input = $state('');
	let field = $state<HTMLTextAreaElement | null>(null);
	let log = $state<HTMLElement | null>(null);
	let picker = $state<HTMLInputElement | null>(null);
	let attachments = $state<Attachment[]>([]);
	let style = $state<ChatStyle>({ id: 'match', version: 0 });
	let preferencesRevision = $state(0);
	let dismissed = $state('');
	let highlighted = $state(0);
	let commandsClosed = $state(false);
	let loadFailed = $state(false);

	let active = true;
	let loading = false;
	let firstRequest = false;
	async function load(): Promise<void> {
		if (loading) return;
		loading = true;
		loadFailed = false;
		// One panel per open project; the shells remount it when the project changes.
		const chats = new KeptChats(workspaceID);
		const kept = chats.read(kind, projectID);
		try {
			const loaded = await loadEditor();
			if (!active) return;
			editor = loaded;
			conversation = new EditorConversation({
				editor: loaded,
				turns: kept.turns,
				ask:
					ask ??
					askServer({
						workspaceID,
						projectID,
						kind,
						sessionID: () => sessionID,
						style: () => style
					}),
				generator: generator ?? createChatGenerator(workspaceID, () => $auth.user?.id ?? ''),
				onChange: (turns) => {
					if (active) chats.save(kind, projectID, turns);
				},
				onPreferences: () => {
					preferencesRevision += 1;
					void queryClient.invalidateQueries({
						queryKey: editorPreferencesQueryKeys.workspace(workspaceID)
					});
				}
			});
			if (kept.first) {
				input = kept.first;
				firstRequest = true;
			}
		} catch {
			loadFailed = active;
		} finally {
			loading = false;
		}
	}
	onMount(() => {
		conversation = null;
		void load();
	});
	onDestroy(() => {
		active = false;
		conversation?.close();
	});

	// A request written on the start page goes out as soon as the assistant can answer.
	$effect(() => {
		if (!open || !conversation || !available || !firstRequest) return;
		firstRequest = false;
		untrack(() => {
			if (input.trim() && conversation?.turns.length === 0) void send();
		});
	});

	$effect(() => {
		if (!open) conversation?.stop();
		else if (available && !preferencesOpen) field?.focus();
	});

	const selection = $derived.by(() => {
		const current = editor?.selection() ?? null;
		return current && current.key !== dismissed ? current : null;
	});
	const suggestions = $derived(chatSuggestions(kind, selection?.kind));
	const matches = $derived.by(() => {
		if (!input.startsWith('/') || commandsClosed) return [];
		const words = input.slice(1).trim().toLocaleLowerCase();
		return suggestions.filter((entry) => entry.toLocaleLowerCase().includes(words));
	});
	const busy = $derived(conversation?.busy ?? false);
	const adding = $derived(attachments.some((file) => file.state === 'adding'));
	const canSend = $derived(
		Boolean(conversation && input.trim()) && !adding && (!busy || Boolean(conversation?.question))
	);

	// New words and steps stay in view while the person is at the end.
	$effect(() => {
		const last = conversation?.turns.at(-1);
		void [last?.reply, last?.steps.length, last?.steps.at(-1)?.after, conversation?.question];
		untrack(() => {
			if (!log || log.scrollHeight - log.scrollTop - log.clientHeight > 160) return;
			void tick().then(() => log?.scrollTo({ top: log.scrollHeight }));
		});
	});

	/** A kept conversation opens at its end. */
	function atEnd(node: HTMLElement): void {
		node.scrollTo({ top: node.scrollHeight });
	}

	async function send(): Promise<void> {
		if (!conversation || !canSend) return;
		const chat = conversation;
		const answering = Boolean(chat.question);
		const request = input;
		const files = attachments;
		input = '';
		commandsClosed = false;
		const sent = attachments.flatMap(({ id, name, picture }) =>
			id ? [{ id, name, picture }] : []
		);
		if (!answering) attachments = [];
		const done = chat.send(request, { attachments: sent, selected: selection !== null });
		const turn = chat.turns.at(-1);
		await tick();
		log?.scrollTo({ top: log.scrollHeight });
		await done;
		if (!active || answering || chat.turns.at(-1) !== turn) return;
		if (turn?.state === 'failed' && !turn.steps.length && !input && !attachments.length) {
			input = request;
			attachments = files;
		}
	}

	async function attach(files: readonly File[]): Promise<void> {
		await Promise.all(
			files.map(async (file) => {
				const key = crypto.randomUUID();
				attachments.push({ key, name: file.name, state: 'adding' });
				const entry = attachments.at(-1)!;
				try {
					if (!editor) throw new Error('The editor is still loading');
					const [added, picture] = await Promise.all([
						editor.attach(file),
						file.type.startsWith('image/')
							? pictureForModel(file).catch(() => undefined)
							: undefined
					]);
					Object.assign(entry, added, { picture, state: 'ready' });
				} catch {
					entry.state = 'failed';
				}
			})
		);
	}

	function filesOf(data: DataTransfer | null): File[] {
		return [...(data?.files ?? [])];
	}

	function choose(entry: string | undefined): void {
		if (!entry) return;
		input = entry;
		field?.focus();
	}

	function onkeydown(event: KeyboardEvent): void {
		if (event.isComposing) return;
		if (matches.length) {
			const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
			if (step) {
				event.preventDefault();
				highlighted = (highlighted + step + matches.length) % matches.length;
				return;
			}
			if (event.key === 'Enter' || (event.key === 'Tab' && !event.shiftKey)) {
				event.preventDefault();
				choose(matches[highlighted] ?? matches[0]);
				return;
			}
			if (event.key === 'Escape') {
				event.preventDefault();
				event.stopPropagation();
				commandsClosed = true;
				return;
			}
		}
		if (event.key === 'ArrowUp' && !input && conversation?.lastRequest) {
			event.preventDefault();
			input = conversation.lastRequest;
			return;
		}
		if (event.key !== 'Enter' || event.shiftKey) return;
		event.preventDefault();
		void send();
	}
</script>

<div
	class="flex h-full min-h-0 flex-col"
	role="group"
	aria-label={m.video_editor_agent_assistant()}
	data-testid="editor-chat"
	ondragover={(event) => {
		if (!available || !event.dataTransfer?.types.includes('Files')) return;
		event.preventDefault();
		event.stopPropagation();
	}}
	ondrop={(event) => {
		const files = filesOf(event.dataTransfer);
		if (!available || !files.length) return;
		event.preventDefault();
		event.stopPropagation();
		void attach(files);
	}}
>
	{#if available === false || loadFailed}
		<EditorChatUnavailable
			reason={status.data?.reason}
			failed={status.isError || loadFailed}
			onretry={() => void (loadFailed ? load() : status.refetch())}
		/>
	{:else if !conversation || available === null}
		<div class="p-3"><SectionLoading rows={3} /></div>
	{:else if preferencesOpen}
		<EditorChatPreferences
			{workspaceID}
			{projectID}
			{kind}
			revision={preferencesRevision}
			bind:style
		/>
	{:else}
		<div
			bind:this={log}
			{@attach atEnd}
			class="flex min-h-0 min-w-0 flex-1 flex-col gap-5 overflow-y-auto p-3 wrap-anywhere"
			role="log"
			aria-label={m.compose_ai_objective_conversation()}
			aria-busy={busy}
		>
			{#each conversation.turns as turn (turn.id)}
				<EditorChatTurn
					{turn}
					{busy}
					canRetry={conversation.canRetry(turn)}
					onreveal={(place) => editor?.reveal(place)}
					onundo={() => conversation!.undo(turn)}
					onretry={() => {
						if (input.trim() === turn.request && !attachments.length) input = '';
						void conversation?.retry();
					}}
				/>
			{:else}
				<div class="mt-auto flex flex-col items-start gap-1">
					{#each suggestions as entry (entry)}
						<Button
							multiline
							variant="outline"
							size="sm"
							class="max-w-full text-start"
							onclick={() => choose(entry)}
						>
							{entry}
						</Button>
					{/each}
				</div>
			{/each}
			{#if conversation.question}
				{@const question = conversation.question}
				<div class="flex flex-col gap-2" role="group" aria-labelledby="{uid}-question">
					<p id="{uid}-question" class="text-sm font-medium break-words" dir="auto">
						{question.text}
					</p>
					{#if question.detail}
						<p
							class="max-h-40 overflow-y-auto text-xs break-words whitespace-pre-wrap text-muted-foreground"
							dir="auto"
						>
							{question.detail}
						</p>
					{/if}
					<div class="flex flex-wrap gap-1.5">
						{#each new Set(question.choices) as choice (choice)}
							<Button
								multiline
								variant="outline"
								size="sm"
								class="max-w-full text-start"
								onclick={() => question.answer(choice)}
							>
								<span class="min-w-0 wrap-anywhere" dir="auto">{choice}</span>
							</Button>
						{/each}
					</div>
				</div>
			{:else if conversation.thinking}
				<p class="flex items-center gap-2 text-xs text-muted-foreground">
					<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
					{m.editor_chat_thinking()}
				</p>
			{/if}
		</div>

		<div class="relative shrink-0 border-t border-border p-2">
			{#if matches.length}
				<div
					id="{uid}-requests"
					role="listbox"
					aria-label={m.editor_chat_requests()}
					class="absolute inset-x-2 bottom-full z-10 mb-1 max-h-[30dvh] overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-md"
				>
					{#each matches as entry, index (entry)}
						<button
							type="button"
							id="{uid}-request-{index}"
							role="option"
							tabindex="-1"
							aria-selected={index === highlighted}
							class="block w-full rounded-sm px-2 py-1.5 text-start text-xs hover:bg-muted [@media(pointer:coarse)]:min-h-11 {index ===
							highlighted
								? 'bg-muted'
								: ''}"
							onpointerdown={(event) => event.preventDefault()}
							onclick={() => choose(entry)}
						>
							{entry}
						</button>
					{/each}
				</div>
			{/if}
			{#if selection || attachments.length}
				<ul class="mb-1.5 flex max-h-24 flex-wrap gap-1 overflow-y-auto">
					{#if selection}
						{@render chip(selection.label, () => (dismissed = selection.key))}
					{/if}
					{#each attachments as file (file.key)}
						{@render chip(
							file.name,
							() => (attachments = attachments.filter((entry) => entry.key !== file.key)),
							file.state
						)}
					{/each}
				</ul>
			{/if}
			<Textarea
				bind:ref={field}
				bind:value={input}
				rows={2}
				maxlength={8000}
				dir="auto"
				class="max-h-32 min-h-14 [@media(pointer:coarse)]:min-h-11"
				placeholder={conversation.question
					? m.editor_chat_answer_placeholder()
					: m.editor_chat_placeholder()}
				aria-label={conversation.question
					? m.editor_chat_answer_placeholder()
					: m.editor_chat_placeholder()}
				aria-controls={matches.length ? `${uid}-requests` : undefined}
				aria-activedescendant={matches.length ? `${uid}-request-${highlighted}` : undefined}
				oninput={() => {
					highlighted = 0;
					if (!input.startsWith('/')) commandsClosed = false;
				}}
				onpaste={(event) => {
					const files = filesOf(event.clipboardData);
					if (!files.length) return;
					event.preventDefault();
					void attach(files);
				}}
				{onkeydown}
			/>
			<div class="mt-1.5 flex items-center justify-between">
				<Button
					variant="ghost"
					size="icon-sm"
					class="[@media(pointer:coarse)]:size-11"
					aria-label={m.editor_chat_attach()}
					onclick={() => picker?.click()}
				>
					<ThemeIcon role="image-add" />
				</Button>
				<Input
					bind:ref={picker}
					type="file"
					multiple
					class="hidden"
					aria-label={m.editor_chat_attach()}
					accept={kind === 'image' ? 'image/*' : 'image/*,video/*,audio/*'}
					onchange={() => {
						void attach([...(picker?.files ?? [])]);
						if (picker) picker.value = '';
					}}
				/>
				{#if busy && !(conversation.question && input.trim())}
					<Button
						variant="outline"
						size="sm"
						class="[@media(pointer:coarse)]:h-11"
						onclick={() => conversation?.stop()}
					>
						<ProtectedIcon icon="editor-stop" />{m.video_editor_stop()}
					</Button>
				{:else}
					<Button
						size="sm"
						class="[@media(pointer:coarse)]:h-11"
						disabled={!canSend}
						onclick={() => void send()}
					>
						<ThemeIcon role="send" />{m.messages_send()}
					</Button>
				{/if}
			</div>
		</div>
	{/if}
</div>

{#snippet chip(label: string, remove: () => void, state: Attachment['state'] = 'ready')}
	<li
		class="flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md bg-muted ps-2 text-xs [@media(pointer:coarse)]:h-11 {state ===
		'failed'
			? 'text-destructive'
			: ''}"
	>
		{#if state === 'adding'}
			<ProtectedIcon
				icon="loading"
				class="size-3 shrink-0 animate-spin motion-reduce:animate-none"
			/>
		{/if}
		<span class="min-w-0 truncate" dir="auto">
			{state === 'failed' ? m.editor_chat_attach_failed({ name: label }) : label}
		</span>
		<button
			type="button"
			class="flex size-6 shrink-0 items-center justify-center rounded-md outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring [@media(pointer:coarse)]:size-11"
			aria-label={m.media_upload_remove({ name: label })}
			onclick={remove}
		>
			<ThemeIcon role="close" class="size-3" />
		</button>
	</li>
{/snippet}
