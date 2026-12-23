<!-- A file name you can click and change in place. Enter or leaving saves, Escape puts it back. -->
<script lang="ts">
	import { tick } from 'svelte';
	import { Input } from '@openpost/ui/components/input';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		name,
		canEdit,
		editing = $bindable(false),
		onRename
	}: {
		name: string;
		canEdit: boolean;
		editing?: boolean;
		/** Throws with the reason when the name cannot be saved. */
		onRename: (name: string) => Promise<void>;
	} = $props();

	const errorId = $props.id();
	let input = $state<HTMLInputElement | null>(null);
	let trigger = $state<HTMLButtonElement | null>(null);
	let draft = $state('');
	let saving = $state(false);
	let error = $state('');

	async function start(): Promise<void> {
		draft = name;
		error = '';
		editing = true;
		await tick();
		input?.focus();
		// Typing replaces the name and leaves the extension alone.
		const extension = name.lastIndexOf('.');
		input?.setSelectionRange(0, extension > 0 ? extension : name.length);
	}

	async function stop(refocus: boolean): Promise<void> {
		editing = false;
		error = '';
		if (!refocus) return;
		await tick();
		trigger?.focus();
	}

	async function save(refocus: boolean): Promise<void> {
		if (saving || !editing) return;
		const next = draft.trim();
		if (!next || next === name) return stop(refocus);
		saving = true;
		try {
			await onRename(next);
			await stop(refocus);
		} catch (cause) {
			error = toUserMessage(cause, m.media_rename_failed());
			input?.focus();
		} finally {
			saving = false;
		}
	}

	function onkeydown(event: KeyboardEvent): void {
		if (event.isComposing) return;
		if (event.key === 'Enter') {
			event.preventDefault();
			void save(true);
		} else if (event.key === 'Escape') {
			event.preventDefault();
			event.stopPropagation();
			void stop(true);
		}
	}
</script>

{#if editing}
	<Input
		bind:ref={input}
		bind:value={draft}
		dir="auto"
		class="-mx-2 w-[calc(100%+0.5rem)] px-2 text-base font-semibold"
		aria-label={m.media_filename()}
		aria-invalid={Boolean(error)}
		aria-describedby={error ? errorId : undefined}
		readonly={saving}
		{onkeydown}
		onblur={() => void save(false)}
	/>
	{#if error}<p id={errorId} role="alert" class="mt-1 text-xs text-destructive">{error}</p>{/if}
{:else if canEdit}
	<button
		bind:this={trigger}
		type="button"
		class="group/name -mx-2 flex max-w-full min-w-0 items-center gap-2 rounded-md px-2 py-1 text-start text-base font-semibold outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
		aria-label={`${m.media_rename()}: ${name}`}
		onclick={() => void start()}
	>
		<span class="line-clamp-2 min-w-0 wrap-anywhere"><bdi>{name}</bdi></span>
		<ThemeIcon
			role="edit"
			class="size-3.5 shrink-0 text-muted-foreground opacity-0 group-hover/name:opacity-100 group-focus-visible/name:opacity-100 [@media(pointer:coarse)]:opacity-100"
		/>
	</button>
{:else}
	<p class="line-clamp-2 py-1 text-base font-semibold wrap-anywhere"><bdi>{name}</bdi></p>
{/if}
