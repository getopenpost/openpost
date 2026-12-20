<script lang="ts">
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { locales } from '#lib/paraglide/runtime.js';
	import { getCurrentLocale, localeLabels, switchLocale } from '#lib/i18n.ts';

	interface Props {
		compact?: boolean;
		variant?: 'button' | 'menu';
		touchSize?: boolean;
		inline?: boolean;
	}

	let { compact = false, variant = 'button', touchSize = false, inline = false }: Props = $props();

	let currentLocale = $derived(getCurrentLocale());
	let expanded = $state(false);
</script>

{#snippet languageOptions()}
	<DropdownMenu.RadioGroup
		value={currentLocale}
		aria-label={m.common_language()}
		class={inline && variant === 'menu' ? 'grid gap-0.5 border-s border-border/60 ps-8' : ''}
	>
		{#each locales as locale (locale)}
			<DropdownMenu.RadioItem
				value={locale}
				lang={locale}
				class={touchSize ? 'min-h-11' : ''}
				onSelect={() => switchLocale(locale)}
			>
				<span dir="auto">{localeLabels[locale]}</span>
			</DropdownMenu.RadioItem>
		{/each}
	</DropdownMenu.RadioGroup>
{/snippet}

{#if variant === 'menu' && inline}
	<DropdownMenu.Item
		class={touchSize ? 'min-h-11' : ''}
		aria-expanded={expanded}
		onSelect={(event) => {
			event.preventDefault();
			expanded = !expanded;
		}}
	>
		<ThemeIcon role="language" class="me-2 size-4 text-muted-foreground" />
		<span>{m.common_language()}</span>
		<span class="ms-auto text-muted-foreground">{localeLabels[currentLocale]}</span>
		<ThemeIcon
			role="chevron-down"
			class={`size-4 text-muted-foreground transition-transform ${expanded ? 'rotate-180' : ''}`}
		/>
	</DropdownMenu.Item>
	{#if expanded}
		{@render languageOptions()}
	{/if}
{:else if variant === 'menu'}
	<DropdownMenu.Sub>
		<DropdownMenu.SubTrigger class={touchSize ? 'min-h-11' : ''}>
			<ThemeIcon role="language" class="me-2 size-4 text-muted-foreground" />
			<span>{m.common_language()}</span>
			<span class="text-muted-foreground">{localeLabels[currentLocale]}</span>
		</DropdownMenu.SubTrigger>
		<DropdownMenu.SubContent class="w-44">
			{@render languageOptions()}
		</DropdownMenu.SubContent>
	</DropdownMenu.Sub>
{:else}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<button
					{...props}
					type="button"
					class="inline-flex items-center gap-2 rounded-full border border-border bg-background px-3 py-1.5 text-sm text-foreground transition-colors hover:border-foreground/30"
					aria-label={m.common_language()}
				>
					<ThemeIcon role="language" class="h-4 w-4" />
					{#if !compact}
						<span>{localeLabels[currentLocale]}</span>
					{/if}
				</button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content class="w-44 max-w-[calc(100vw-1rem)]" align="end">
			<DropdownMenu.Label>{m.common_language()}</DropdownMenu.Label>
			<DropdownMenu.Separator />
			{@render languageOptions()}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/if}
