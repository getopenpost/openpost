<script lang="ts">
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { moveThemeChoiceFocus, themeChoiceTryOn, type ThemeChoice } from './theme-library-model';

	/** One small choice inside the selected built-in style: its accent colour or its background. */
	interface Props {
		id: string;
		title: string;
		options: (ThemeChoice & { id: string; swatch: string; ink?: string })[];
		/** Saved for the workspace. */
		chosen: string | undefined;
		/** On the page right now, chosen or only tried. */
		worn: string | undefined;
		disabled?: boolean;
		onApply: (choice: ThemeChoice, event: MouseEvent) => void;
		onTry: (choice: ThemeChoice | null) => void;
	}

	let { id, title, options, chosen, worn, disabled = false, onApply, onTry }: Props = $props();
</script>

<div class="space-y-3">
	<h2 id={`theme-library-${id}-heading`} class="text-sm font-medium">{title}</h2>
	<div
		class="flex flex-wrap gap-2"
		role="radiogroup"
		aria-labelledby={`theme-library-${id}-heading`}
	>
		{#each options as option (option.id)}
			{@const current = option.id === worn}
			<button
				type="button"
				role="radio"
				aria-checked={option.id === chosen}
				tabindex={option.id === chosen ? 0 : -1}
				data-theme-choice={option.id}
				{disabled}
				onclick={(event) => onApply(option, event)}
				onkeydown={moveThemeChoiceFocus}
				{...themeChoiceTryOn(option, onTry)}
				class={[
					'flex h-11 items-center gap-2 rounded-full border bg-card ps-1.5 pe-3.5 text-sm transition-[border-color,box-shadow] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-50',
					current && 'border-foreground/70 ring-1 ring-foreground/70',
					!current && (option.id === chosen ? 'border-foreground/40' : 'border-border')
				]}
			>
				<span
					class={[
						'grid size-7 shrink-0 place-items-center rounded-full',
						!option.ink && 'border border-foreground/15 text-foreground'
					]}
					style:background={option.swatch}
					style:color={option.ink}
					aria-hidden="true"
				>
					{#if current}
						<ThemeIcon role="check" class="size-3.5" />
					{/if}
				</span>
				{option.label}
			</button>
		{/each}
	</div>
</div>
