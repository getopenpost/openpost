<!--
	Help with the words that are selected. It floats beside them, never over them, and on a phone
	it sits above the keyboard. The change itself is drawn in the text; this only chooses it.
-->
<script lang="ts">
	import { tick } from 'svelte';
	import { Input } from '@openpost/ui/components/input';
	import { KeyboardInset } from '@openpost/ui/components/panel/keyboard.svelte.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import type { ComposerRewrite, RewriteIntent } from './composer-rewrite.svelte';

	interface Props {
		rewrite: ComposerRewrite;
		phone: boolean;
		/** The part of the window the text scrolls in. */
		area: () => DOMRect | undefined;
	}
	let { rewrite, phone, area }: Props = $props();

	const actions: { intent: RewriteIntent; label: () => string }[] = [
		{ intent: 'shorter', label: m.compose_rewrite_shorter },
		{ intent: 'clearer', label: m.compose_rewrite_clearer },
		{ intent: 'punchier', label: m.compose_rewrite_punchier },
		{ intent: 'spelling', label: m.compose_rewrite_spelling }
	];
	const GAP = 5;

	let bar = $state<HTMLDivElement>();
	let field = $state<HTMLInputElement | null>(null);
	let instruction = $state('');
	let position = $state<{ x: number; y: number } | null>(null);
	const keyboard = new KeyboardInset();
	$effect(() => (phone ? keyboard.watch(() => null) : undefined));

	function place() {
		const target = rewrite.target;
		const bounds = area();
		if (phone || !bar || !target || !bounds) return;
		const lines = target.source.editor.rangeRects(target.range);
		if (!lines.length) return;
		const width = bar.offsetWidth;
		const height = bar.offsetHeight;
		const top = Math.min(...lines.map((line) => line.top));
		const bottom = Math.max(...lines.map((line) => line.bottom));
		const above = top - GAP - height;
		const below = bottom + GAP;
		const lowest = Math.min(bounds.bottom, innerHeight) - height - GAP;
		// A finger's own selection menu opens above the words.
		const touch = matchMedia('(pointer: coarse)').matches;
		const fitsAbove = above >= bounds.top + 2;
		const y = fitsAbove && !(touch && below <= lowest) ? above : Math.min(below, lowest);
		const rtl = document.documentElement.dir === 'rtl';
		const edge = rtl ? lines[0].right - width : lines[0].left;
		position = {
			x: Math.max(8, Math.min(edge, innerWidth - width - 8)),
			y: Math.max(bounds.top + 2, y)
		};
	}
	let placeFrame: number | null = null;
	function schedulePlace() {
		if (placeFrame !== null) return;
		placeFrame = requestAnimationFrame(() => {
			placeFrame = null;
			place();
		});
	}

	$effect(() => {
		void [rewrite.phase, rewrite.index, rewrite.target, rewrite.message];
		void tick().then(place);
	});
	$effect(() => {
		if (!bar) return;
		const resized = new ResizeObserver(schedulePlace);
		resized.observe(bar);
		addEventListener('scroll', schedulePlace, { capture: true, passive: true });
		addEventListener('resize', schedulePlace);
		return () => {
			if (placeFrame !== null) {
				cancelAnimationFrame(placeFrame);
				placeFrame = null;
			}
			resized.disconnect();
			removeEventListener('scroll', schedulePlace, true);
			removeEventListener('resize', schedulePlace);
		};
	});
	// A bar without a place is hidden, and nothing hidden takes the focus.
	const placed = $derived(phone || position !== null);
	$effect(() => {
		if (placed && rewrite.byKeyboard && (rewrite.phase === 'menu' || rewrite.phase === 'message'))
			bar?.querySelector('button')?.focus();
	});
	$effect(() => {
		if (rewrite.phase !== 'ask') return;
		instruction = '';
		field?.focus();
	});

	function moveFocus(event: KeyboardEvent) {
		const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
		if (!step || !(event.target instanceof HTMLButtonElement) || !bar) return;
		const buttons = [...bar.querySelectorAll('button')];
		const towards = getComputedStyle(bar).direction === 'rtl' ? -step : step;
		const next = buttons.indexOf(event.target) + towards;
		buttons[(next + buttons.length) % buttons.length]?.focus();
		event.preventDefault();
	}

	const control =
		'flex h-7 shrink-0 items-center justify-center gap-1.5 rounded-md text-sm whitespace-nowrap transition-[color,background-color,transform] hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none active:scale-[0.97] disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:h-11';
	const button = `${control} px-2.5 max-[360px]:px-1.5 max-[360px]:text-xs`;
	const icon = `${control} w-7 text-muted-foreground hover:text-foreground [@media(pointer:coarse)]:w-11`;
</script>

{#if rewrite.phase !== 'closed'}
	<!-- Pressing the bar must not take the focus, or the selection, out of the text. -->
	<div
		bind:this={bar}
		role="toolbar"
		tabindex="-1"
		aria-label={m.compose_rewrite_label()}
		data-testid="composer-rewrite"
		data-phase={rewrite.phase}
		class={[
			'rewrite-bar fixed z-50 flex items-center gap-0.5 border bg-popover p-0.5 text-popover-foreground shadow-lg',
			phone
				? 'inset-x-0 justify-start overflow-x-auto rounded-none border-x-0 px-2 pb-[max(0.25rem,env(safe-area-inset-bottom))]'
				: 'max-w-[calc(100vw-1rem)] rounded-lg',
			!placed && 'invisible'
		]}
		style:left={phone ? undefined : `${position?.x ?? 0}px`}
		style:top={phone ? undefined : `${position?.y ?? 0}px`}
		style:bottom={phone ? `${keyboard.inset}px` : undefined}
		onpointerdown={(event) => {
			if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
		}}
		onkeydown={moveFocus}
	>
		{#if rewrite.phase === 'menu'}
			{#each actions as { intent, label } (intent)}
				<button type="button" class={button} onclick={() => void rewrite.run(intent)}
					>{label()}</button
				>
			{/each}
			<button type="button" class={button} onclick={rewrite.ask}>{m.compose_rewrite_tell()}</button>
		{:else if rewrite.phase === 'ask'}
			<form
				class="flex min-w-0 flex-1 items-center gap-0.5"
				onsubmit={(event) => {
					event.preventDefault();
					if (instruction.trim()) void rewrite.run('instruction', instruction.trim());
				}}
			>
				<Input
					bind:ref={field}
					bind:value={instruction}
					type="text"
					dir="auto"
					maxlength={300}
					enterkeyhint="go"
					autocomplete="off"
					aria-label={m.compose_rewrite_tell_label()}
					placeholder={m.compose_rewrite_tell_placeholder()}
					class="h-7 w-72 flex-1 border-0 bg-transparent px-2.5 py-0 hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0"
				/>
				<button
					type="submit"
					class={icon}
					disabled={!instruction.trim()}
					aria-label={m.compose_rewrite_label()}
				>
					<ThemeIcon role="send" class="size-4" />
				</button>
			</form>
		{:else if rewrite.phase === 'writing'}
			<span class="px-2.5 text-sm text-muted-foreground">{m.compose_rewrite_writing()}</span>
			<!-- Cancel lands where an action was: the second half of a double click is not meant for it. -->
			<button
				type="button"
				class={icon}
				onclick={(event) => event.detail < 2 && rewrite.dismiss()}
				aria-label={m.common_cancel()}
			>
				<ThemeIcon role="close" class="size-4" />
			</button>
		{:else if rewrite.phase === 'review'}
			{#if rewrite.versions.length > 1}
				<button
					type="button"
					class={icon}
					onclick={() => rewrite.step(-1)}
					aria-label={m.common_previous()}
				>
					<ThemeIcon role="chevron-left" class="size-4" />
				</button>
				<span class="flex items-center gap-1.5 px-0.5" aria-hidden="true">
					{#each rewrite.versions as version, index (version)}
						<span
							class={[
								'size-1.5 rounded-full transition-colors',
								index === rewrite.index ? 'bg-foreground' : 'bg-foreground/25'
							]}
						></span>
					{/each}
				</span>
				<button
					type="button"
					class={icon}
					onclick={() => rewrite.step(1)}
					aria-label={m.common_next()}
				>
					<ThemeIcon role="chevron-right" class="size-4" />
				</button>
			{/if}
			{#if rewrite.version?.over}
				<span class="px-2 text-sm text-destructive"
					>{m.compose_rewrite_too_long(rewrite.version.over)}</span
				>
			{/if}
			<button type="button" class={[button, 'max-md:ms-auto']} onclick={rewrite.dismiss}>
				{m.compose_rewrite_put_back()}
			</button>
			<button
				type="button"
				class={[button, 'font-medium text-primary']}
				onclick={rewrite.keep}
				aria-keyshortcuts="Tab"
			>
				<ThemeIcon role="check" class="size-4" />{m.compose_rewrite_keep()}
			</button>
		{:else}
			<span
				dir="auto"
				class="min-w-0 px-2.5 text-ui-start text-sm leading-tight"
				role={rewrite.canRetry ? 'alert' : undefined}>{rewrite.message}</span
			>
			{#if rewrite.canRetry}
				<button type="button" class={[button, 'font-medium']} onclick={rewrite.retry}
					>{m.common_retry()}</button
				>
			{/if}
			<button type="button" class={icon} onclick={rewrite.dismiss} aria-label={m.common_dismiss()}>
				<ThemeIcon role="close" class="size-4" />
			</button>
		{/if}
	</div>
{/if}
<p class="sr-only" role="status">
	{#if rewrite.phase === 'writing'}
		{m.compose_rewrite_writing()}
	{:else if rewrite.phase === 'review' && rewrite.version}
		{m.compose_rewrite_announce({
			current: rewrite.index + 1,
			total: rewrite.versions.length,
			text: rewrite.version.text
		})}
	{:else if rewrite.phase === 'message' && !rewrite.canRetry}
		{rewrite.message}
	{/if}
</p>

<style>
	.rewrite-bar {
		transition: opacity 140ms ease-out;
		scrollbar-width: none;
	}
	@starting-style {
		.rewrite-bar {
			opacity: 0;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.rewrite-bar {
			transition: none;
		}
	}
</style>
