<script lang="ts">
	import { tick } from 'svelte';
	import SegmentedControl from '#lib/components/editor-density/segmented-control.svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { Button, buttonVariants } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Label } from '@openpost/ui/components/label';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import AppSelect from '#lib/components/app-select.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ReorderList from '#lib/components/reorder-list.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import TextField from './text-field.svelte';
	import ImageField from './image-field.svelte';
	import RowActions from './row-actions.svelte';
	import { pasteConversation, type Conversation } from './document';
	let {
		value,
		workspaceId,
		onchange
	}: {
		workspaceId: string;
		value: Conversation;
		onchange: (value: Conversation, key?: string) => void;
	} = $props();
	const prefix = $props.id();
	let paste = $state('');
	let pasteError = $state('');
	const people = $derived(value.people ?? []);
	const messages = $derived(value.messages ?? []);
	const reorderMessages = $derived(messages.map((message) => ({ ...message, key: message.id })));
	function patch(update: Partial<Conversation>, key?: string) {
		onchange({ ...value, ...update }, key);
	}
	/** In a chat between two people the next message usually comes from the other one. */
	function addMessage(after = messages.length - 1) {
		const previous = messages[after]?.sender_id ?? value.self_id;
		const other = people.find((person) => person.id !== previous);
		const id = crypto.randomUUID();
		patch({
			messages: [
				...messages.slice(0, after + 1),
				{ id, sender_id: people.length === 2 && other ? other.id : previous, text: '' },
				...messages.slice(after + 1)
			]
		});
		void focusMessage(id);
	}
	async function focusMessage(id: string) {
		await tick();
		document.getElementById(`field-${id}`)?.querySelector('textarea')?.focus();
	}
	function typing(event: KeyboardEvent, index: number) {
		const message = messages[index];
		if (!message || event.isComposing) return;
		if (event.key === 'Enter' && !event.shiftKey && !event.metaKey && !event.ctrlKey) {
			event.preventDefault();
			if (messages.length < 80) addMessage(index);
		} else if (
			event.key === 'Backspace' &&
			!message.text &&
			!message.image_media_id &&
			messages.length > 1
		) {
			event.preventDefault();
			patch({ messages: messages.filter((candidate) => candidate.id !== message.id) });
			void focusMessage((messages[index - 1] ?? messages[index + 1]).id);
		}
	}
	function setSender(id: string, sender_id: string) {
		patch({
			messages: messages.map((message) => (message.id === id ? { ...message, sender_id } : message))
		});
	}
	function importMessages() {
		try {
			onchange(pasteConversation(paste, value));
			paste = '';
			pasteError = '';
		} catch (error) {
			pasteError = error instanceof Error ? error.message : m.templates_paste_invalid();
		}
	}
</script>

{#snippet photo(message: { id: string; image_media_id?: string }, index: number, compact = false)}
	<ImageField
		{compact}
		{workspaceId}
		mediaId={message.image_media_id}
		label={m.templates_message_photo({ number: index + 1 })}
		onchange={(image_media_id) =>
			patch({
				messages: messages.map((msg) => (msg.id === message.id ? { ...msg, image_media_id } : msg))
			})}
	/>
{/snippet}

<div class="space-y-5">
	<TextField
		label={m.templates_contact()}
		value={value.name}
		oninput={(name) => patch({ name }, 'contact')}
	/>
	<details class="group border-b pb-4">
		<summary
			class="cursor-pointer text-sm font-medium focus-visible:outline-ring [@media(pointer:coarse)]:py-3"
			>{m.templates_conversation_settings()}</summary
		>
		<div class="mt-4 space-y-4">
			<div class="flex items-center justify-between">
				<Label for="{prefix}-header">{m.templates_show_header()}</Label><Checkbox
					id="{prefix}-header"
					checked={value.show_header}
					onCheckedChange={(show_header) => patch({ show_header })}
				/>
			</div>
			<TextField
				label={m.common_date_and_time()}
				value={value.timestamp}
				oninput={(timestamp) => patch({ timestamp }, 'timestamp')}
			/>
			<TextField
				label={m.templates_read_receipt()}
				value={value.read_receipt}
				oninput={(read_receipt) => patch({ read_receipt }, 'read-receipt')}
			/>
			<p class="text-xs text-muted-foreground">{m.templates_read_receipt_help()}</p>
			{#each people as person (person.id)}<div class="space-y-2">
					<div class="flex items-end gap-2">
						<div class="min-w-0 flex-1">
							<TextField
								label={person.id === value.self_id ? m.templates_you() : m.templates_participant()}
								value={person.name}
								oninput={(name) =>
									patch(
										{ people: people.map((p) => (p.id === person.id ? { ...p, name } : p)) },
										person.id
									)}
							/>
						</div>
						<Tip
							label={person.id === value.self_id
								? m.tip_conversation_owner_stays()
								: people.length <= 2
									? m.tip_conversation_two_people()
									: messages.some((message) => message.sender_id === person.id)
										? m.tip_delete_their_messages_first()
										: ''}
						>
							{#snippet trigger(tipProps)}
								<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
								<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
								<span
									{...tipProps}
									tabindex={person.id === value.self_id ||
									people.length <= 2 ||
									messages.some((message) => message.sender_id === person.id)
										? 0
										: undefined}
									class="inline-flex"
								>
									<Button
										variant="ghost"
										size="icon"
										disabled={person.id === value.self_id ||
											people.length <= 2 ||
											messages.some((message) => message.sender_id === person.id)}
										onclick={() => patch({ people: people.filter((p) => p.id !== person.id) })}
										aria-label={m.common_delete()}
										><ThemeIcon role="delete" class="size-4" /></Button
									>
								</span>
							{/snippet}
						</Tip>
					</div>
					<ImageField
						{workspaceId}
						mediaId={person.avatar_media_id}
						avatar
						label={m.templates_person_photo({
							name:
								person.id === value.self_id
									? m.templates_you()
									: person.name || m.templates_participant()
						})}
						onchange={(avatar_media_id) =>
							patch({
								people: people.map((p) => (p.id === person.id ? { ...p, avatar_media_id } : p))
							})}
					/>
				</div>{/each}
			<p class="text-xs text-muted-foreground">{m.templates_remove_person_help()}</p>
			<Button
				variant="outline"
				size="sm"
				disabled={people.length >= 12}
				onclick={() =>
					patch({
						people: [...people, { id: crypto.randomUUID(), name: m.templates_participant() }]
					})}><ThemeIcon role="add" class="size-4" />{m.templates_add_person()}</Button
			>
		</div>
	</details>
	<div class="space-y-3">
		<div class="flex items-center justify-between">
			<h2 class="text-sm font-medium">{m.common_messages()}</h2>
			<span class="text-xs text-muted-foreground"
				>{messages.length < 70 ? m.templates_enter_hint() : `${messages.length}/80`}</span
			>
		</div>
		<ReorderList
			items={reorderMessages}
			scope={prefix}
			label={m.common_messages()}
			onReorder={(items) => patch({ messages: items.map(({ key: _key, ...message }) => message) })}
			>{#snippet item(message, index, handle)}<div
					id="field-{message.id}"
					class="border-t bg-card py-2.5"
				>
					<div class="flex items-center justify-between gap-1">
						<button
							{...handle}
							type="button"
							class={buttonVariants({ variant: 'ghost', size: 'icon-sm' })}
							aria-label={`${m.video_editor_composition_timeline_reorder()} ${m.templates_message_number({ number: index + 1 })}`}
							><ThemeIcon role="drag" class="size-3.5" /></button
						>
						{#if people.length === 2}
							<SegmentedControl
								class="h-7 min-w-0 flex-1"
								label={m.templates_sender()}
								value={message.sender_id}
								options={people.map((person) => ({
									value: person.id,
									label: person.name || m.templates_participant()
								}))}
								onchange={(sender_id) => setSender(message.id, sender_id)}
							/>
						{:else}
							<AppSelect
								ariaLabel={m.templates_sender()}
								value={message.sender_id}
								options={people.map((person) => ({
									value: person.id,
									label: person.name || m.templates_participant()
								}))}
								class="h-8 min-w-0 flex-1"
								onValueChange={(sender_id) => setSender(message.id, sender_id)}
							/>
						{/if}
						{#if !message.image_media_id}{@render photo(message, index, true)}{/if}
						<RowActions
							{index}
							count={messages.length}
							maximum={80}
							onduplicate={() =>
								patch({
									messages: [
										...messages.slice(0, index + 1),
										{ ...messages[index], id: crypto.randomUUID() },
										...messages.slice(index + 1)
									]
								})}
							onremove={() => patch({ messages: messages.filter((msg) => msg.id !== message.id) })}
						/>
					</div>
					<Textarea
						aria-label={m.templates_message_number({ number: index + 1 })}
						value={message.text}
						rows={1}
						maxlength={2000}
						class="mt-1.5 field-sizing-content min-h-9 resize-none"
						onkeydown={(event) => typing(event, index)}
						oninput={(event) =>
							patch(
								{
									messages: messages.map((msg) =>
										msg.id === message.id ? { ...msg, text: event.currentTarget.value } : msg
									)
								},
								message.id
							)}
					/>
					{#if message.image_media_id}<div class="mt-1.5">{@render photo(message, index)}</div>{/if}
				</div>{/snippet}</ReorderList
		>
		<Button
			variant="outline"
			class="w-full"
			disabled={messages.length >= 80}
			onclick={() => addMessage()}
			><ThemeIcon role="add" class="size-4" />{m.templates_add_message()}</Button
		>
	</div>
	<details>
		<summary
			class="cursor-pointer text-sm font-medium focus-visible:outline-ring [@media(pointer:coarse)]:py-3"
			>{m.templates_paste()}</summary
		>
		<div class="mt-3 space-y-3">
			<Label for="{prefix}-paste">{m.templates_paste_help()}</Label><Textarea
				id="{prefix}-paste"
				bind:value={paste}
				rows={5}
				maxlength={160000}
				placeholder="Me: Hey!&#10;Alex: Hello"
			/>
			{#if pasteError}<InlineNotice tone="error" message={pasteError} />{/if}
			<Button variant="outline" disabled={!paste.trim()} onclick={importMessages}
				>{m.templates_replace_messages()}</Button
			>
		</div>
	</details>
</div>
