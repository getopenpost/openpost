<script lang="ts">
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeToneId } from '@openpost/ui/themes/index';
	import type { ThemeReference } from './theme-library-model';

	/** The background tone for a built-in style whose background is tinted. */
	interface Props {
		options: { id: ThemeToneId; name: string; swatch: string; reference: ThemeReference }[];
		selected: ThemeToneId | undefined;
		disabled?: boolean;
		onApply: (reference: ThemeReference) => void;
	}

	let { options, selected, disabled = false, onApply }: Props = $props();

	function moveFocus(event: KeyboardEvent & { currentTarget: HTMLElement }, index: number) {
		const rtl = document.documentElement.dir === 'rtl';
		const step =
			event.key === 'ArrowDown' || event.key === (rtl ? 'ArrowLeft' : 'ArrowRight')
				? 1
				: event.key === 'ArrowUp' || event.key === (rtl ? 'ArrowRight' : 'ArrowLeft')
					? -1
					: 0;
		if (!step) return;
		event.preventDefault();
		const next = options[(index + step + options.length) % options.length];
		if (!next) return;
		event.currentTarget.parentElement
			?.querySelector<HTMLElement>(`[data-theme-tone="${next.id}"]`)
			?.focus();
	}
</script>

<div class="space-y-3">
	<h3 id="theme-library-tone-heading" class="text-sm font-medium">{m.common_background()}</h3>
	<div class="flex flex-wrap gap-2" role="radiogroup" aria-labelledby="theme-library-tone-heading">
		{#each options as { id, name, swatch, reference }, index (id)}
			{@const current = id === selected}
			<button
				type="button"
				role="radio"
				aria-checked={current}
				tabindex={current ? 0 : -1}
				data-theme-tone={id}
				{disabled}
				onclick={() => {
					if (!current) onApply(reference);
				}}
				onkeydown={(event) => moveFocus(event, index)}
				class={[
					'flex min-h-11 items-center gap-2 rounded-full border bg-card ps-1.5 pe-3.5 text-sm transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
					current
						? 'border-foreground/70 ring-1 ring-foreground/70'
						: 'border-border enabled:hover:border-foreground/30'
				]}
			>
				<span
					class="grid size-7 shrink-0 place-items-center rounded-full border border-foreground/15 text-foreground"
					style:background={swatch}
					aria-hidden="true"
				>
					{#if current}
						<ThemeIcon role="check" class="size-3.5" />
					{/if}
				</span>
				{name}
			</button>
		{/each}
	</div>
</div>
