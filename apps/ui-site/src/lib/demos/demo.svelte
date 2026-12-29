<script lang="ts">
	import { onDestroy, type Component } from 'svelte';
	import { Button } from '@openpost/ui/components/button';
	import { toast } from 'svelte-sonner';
	import Check from '@lucide/svelte/icons/check';
	import Copy from '@lucide/svelte/icons/copy';
	import type { Code } from './registry.ts';

	interface Props {
		title: string;
		note?: string;
		wide?: boolean;
		Demo: Component;
		code: Code;
	}

	let { title, note, wide = false, Demo, code }: Props = $props();
	let open = $state(false);
	let copied = $state(false);
	let reset: ReturnType<typeof setTimeout>;
	let attempt = 0;

	onDestroy(() => {
		attempt++;
		clearTimeout(reset);
	});

	async function copy() {
		const current = ++attempt;
		clearTimeout(reset);
		copied = false;
		try {
			await navigator.clipboard.writeText(code.text);
			if (current !== attempt) return;
			copied = true;
			reset = setTimeout(() => (copied = false), 1600);
		} catch {
			if (current === attempt) toast.error('Your browser did not allow copying.');
		}
	}
</script>

<section class="space-y-3">
	<div class="space-y-1">
		<h2 class="text-base font-semibold">{title}</h2>
		{#if note}<p class="max-w-prose text-sm text-muted-foreground">{note}</p>{/if}
	</div>
	<div class="overflow-hidden rounded-lg border border-border">
		<div
			class={[
				'flex min-h-40 overflow-x-auto bg-background px-[min(1.5rem,8%)] py-6 sm:px-[min(2.5rem,8%)] sm:py-10',
				wide ? 'flex-col' : 'flex-wrap items-center justify-center-safe gap-3'
			]}
		>
			<Demo />
		</div>
		<div class="flex flex-wrap items-center gap-1 border-t border-border bg-muted/40 px-2 py-1">
			<Button variant="ghost" size="sm" aria-expanded={open} onclick={() => (open = !open)}>
				{open ? 'Hide code' : 'Show code'}
			</Button>
			<Button variant="ghost" size="sm" class="ms-auto" onclick={copy}>
				{#if copied}<Check />Copied{:else}<Copy />Copy{/if}
			</Button>
		</div>
		{#if open}
			<!-- eslint-disable-next-line svelte/no-at-html-tags -- Our own files, highlighted at build time. -->
			<div class="demo-code max-h-128 overflow-auto border-t border-border">{@html code.html}</div>
		{/if}
	</div>
</section>
