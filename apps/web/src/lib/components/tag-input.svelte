<script lang="ts">
	import { flip } from 'svelte/animate';
	import { scale } from 'svelte/transition';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	interface Props {
		id: string;
		value?: string;
		placeholder?: string;
		usernameLookup?: {
			search: (query: string) => void;
			match?: { label: string; value: string };
			loading: boolean;
			error: boolean;
		};
		onChange: (value: string) => void;
	}

	let {
		id,
		value = '',
		placeholder = m.compose_tags_placeholder(),
		usernameLookup,
		onChange
	}: Props = $props();
	let draft = $state('');
	let isComposing = $state(false);
	let armedTag = $state('');
	let status = $state('');
	let inputRef = $state<HTMLInputElement | null>(null);
	let suggestion = $state<HTMLButtonElement | null>(null);
	const username = $derived(draft.trim().replace(/^@/, '').toLowerCase());
	const match = $derived(
		usernameLookup &&
			!usernameLookup.loading &&
			!usernameLookup.error &&
			usernameLookup.match?.value.toLowerCase() === username
			? usernameLookup.match
			: undefined
	);
	// A saved value can name a tag twice.
	const tags = $derived([
		...new Set(
			value
				.split(/,|\n/)
				.map((tag) => tag.trim())
				.filter(Boolean)
		)
	]);
	const motionDuration = (duration: number) =>
		typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
			? 0
			: duration;

	function announce(message: string) {
		status = '';
		requestAnimationFrame(() => (status = message));
	}

	function commitDraft() {
		const additions = (match?.value ?? draft)
			.split(/,|\n/)
			.map((tag) => (usernameLookup ? tag.trim().replace(/^@/, '') : tag.trim()))
			.filter(Boolean);
		usernameLookup?.search('');
		if (additions.length === 0) {
			draft = '';
			armedTag = '';
			return;
		}
		const seen = tags.map((tag) => tag.toLocaleLowerCase());
		const next = [...tags];
		let added = '';
		let duplicate = '';
		for (const tag of additions) {
			const normalized = tag.toLocaleLowerCase();
			if (seen.includes(normalized)) {
				duplicate = duplicate || tag;
				continue;
			}
			seen.push(normalized);
			next.push(tag);
			added = added || tag;
		}
		if (next.length !== tags.length) {
			onChange(next.join(', '));
			announce(m.interaction_tag_added({ tag: added }));
		} else if (duplicate) {
			announce(m.interaction_tag_duplicate({ tag: duplicate }));
		}
		draft = '';
		armedTag = '';
	}

	function removeTag(index: number) {
		const tag = tags[index];
		if (!tag) return;
		onChange(tags.filter((_, tagIndex) => tagIndex !== index).join(', '));
		armedTag = '';
		announce(m.interaction_tag_removed({ tag }));
		requestAnimationFrame(() => inputRef?.focus());
	}

	function handleKeydown(event: KeyboardEvent) {
		if (event.isComposing || isComposing || event.repeat) return;
		if (event.key === 'Enter' || event.key === ',') {
			event.preventDefault();
			commitDraft();
			return;
		}
		if (event.key === 'Backspace' && draft === '' && tags.length > 0) {
			const lastTag = tags.at(-1);
			if (!lastTag) return;
			if (armedTag === lastTag) {
				removeTag(tags.length - 1);
			} else {
				armedTag = lastTag;
				announce(m.interaction_tag_armed({ tag: lastTag }));
			}
			return;
		}
		armedTag = '';
	}
</script>

<div
	class="mt-1 flex min-h-9 flex-wrap items-center gap-1 rounded-md border border-field-border bg-field px-1.5 py-0.5 transition-[border-color,box-shadow] duration-100 focus-within:border-ring focus-within:bg-field-focus focus-within:ring-2 focus-within:ring-ring/30 hover:bg-field-hover [@media(pointer:coarse)]:min-h-11"
>
	{#each tags as tag, index (tag)}
		<span
			class="tag-chip inline-flex min-h-7 max-w-full items-center gap-1 rounded-lg border border-primary/25 bg-primary/8 px-2 text-xs font-medium break-words"
			class:tag-chip-armed={armedTag === tag}
			in:scale={{ duration: motionDuration(150), start: 0.86 }}
			out:scale={{ duration: motionDuration(120), start: 0.9 }}
			animate:flip={{ duration: motionDuration(160) }}
		>
			<span class="min-w-0 break-words">{tag}</span>
			<Button
				type="button"
				variant="ghost"
				size="icon"
				class="-me-1 size-6 min-h-7 min-w-7 rounded-sm text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
				aria-label={m.compose_remove_tag({ tag })}
				onclick={() => removeTag(index)}
			>
				<ThemeIcon role="remove" class="size-3" />
			</Button>
		</span>
	{/each}
	<Input
		bind:ref={inputRef}
		{id}
		class="h-7 min-w-28 flex-1 border-0 bg-transparent px-1.5 hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0"
		bind:value={draft}
		{placeholder}
		oncompositionstart={() => (isComposing = true)}
		oncompositionend={(event) => {
			isComposing = false;
			usernameLookup?.search(event.currentTarget.value);
		}}
		oninput={(event) => {
			armedTag = '';
			if (!isComposing) usernameLookup?.search(event.currentTarget.value);
		}}
		onkeydown={handleKeydown}
		onblur={(event) => {
			if (!isComposing && (!suggestion || event.relatedTarget !== suggestion)) commitDraft();
		}}
	/>
	<div class="sr-only" role="status" aria-live="polite" aria-atomic="true">
		{status}
	</div>
</div>
{#if usernameLookup && username && !usernameLookup.error}
	{#if match}
		<Button
			bind:ref={suggestion}
			type="button"
			variant="ghost"
			class="mt-1 w-full justify-start"
			onblur={(event) => {
				if (event.relatedTarget !== inputRef) commitDraft();
			}}
			onclick={() => {
				commitDraft();
				inputRef?.focus();
			}}
		>
			<span class="truncate">{match.label}</span>
		</Button>
	{:else if !usernameLookup.loading}
		<p class="mt-1 text-xs text-muted-foreground" role="status">
			{m.compose_instagram_lookup_empty()}
		</p>
	{/if}
{/if}

<style>
	.tag-chip-armed {
		border-color: color-mix(in oklch, var(--destructive) 55%, var(--border));
		background-color: color-mix(in oklch, var(--destructive) 8%, var(--background));
		animation: tag-chip-arm 180ms ease-out;
	}

	@keyframes tag-chip-arm {
		0% {
			transform: scale(1);
		}
		55% {
			transform: scale(1.035);
		}
		100% {
			transform: scale(1);
		}
	}

	@media (prefers-reduced-motion: reduce) {
		.tag-chip-armed {
			animation: none;
		}
	}
</style>
