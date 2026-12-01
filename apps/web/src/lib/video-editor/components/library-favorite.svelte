<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import { showToast } from '#lib/toast.ts';
	import { videoLibrary } from '../library/library-store.svelte';
	import type { LibraryRecipe } from '../library/types';
	let {
		catalogId,
		name,
		recipe,
		placement = 'overlay'
	}: {
		catalogId: string;
		name: string;
		recipe: LibraryRecipe;
		placement?: 'overlay' | 'inline';
	} = $props();
	const id = $derived(`${videoLibrary.scope}:${catalogId}`);
	const entry = $derived(videoLibrary.entries.find((value) => value.id === id));
	async function toggle(): Promise<void> {
		try {
			if (entry) await videoLibrary.update(entry, { favorite: !entry.favorite });
			else await videoLibrary.save(name, $state.snapshot(recipe), '', true, id);
		} catch (error) {
			showToast(toUserMessage(error, m.video_editor_library_favorite_failed()), 'error');
		}
	}
</script>

<Tip label={m.video_editor_library_favorite({ name })}>
	{#snippet trigger(props)}
		<Button
			{...props}
			size="icon-xs"
			variant="ghost"
			aria-label={m.video_editor_library_favorite({ name })}
			aria-pressed={entry?.favorite ?? false}
			onclick={toggle}
			class={`pointer-events-none opacity-0 group-focus-within/library-item:pointer-events-auto group-focus-within/library-item:opacity-100 group-hover/library-item:pointer-events-auto group-hover/library-item:opacity-100 [@media(hover:none)]:pointer-events-auto [@media(hover:none)]:opacity-100 ${placement === 'overlay' ? 'absolute! end-1 top-1 z-10 border border-[var(--video-editor-border)] bg-[var(--video-editor-panel)]' : ''} ${entry?.favorite ? 'text-[var(--video-editor-focus)]' : 'text-[var(--video-editor-muted)]'}`}
			><ThemeIcon role="favorite" /></Button
		>
	{/snippet}
</Tip>
