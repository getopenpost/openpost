<script lang="ts">
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { locales, type Locale } from '#lib/paraglide/runtime.js';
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

	function selectLocale(locale: Locale) {
		switchLocale(locale);
	}
</script>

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
		<div
			class="grid gap-0.5 border-s border-border/60 ps-8"
			role="group"
			aria-label={m.common_language()}
		>
			{#each locales as locale (locale)}
				<DropdownMenu.Item class={touchSize ? 'min-h-11' : ''} onclick={() => selectLocale(locale)}>
					<div class="flex w-full items-center justify-between gap-3">
						<span>{localeLabels[locale]}</span>
						{#if locale === currentLocale}
							<ThemeIcon role="check" class="h-4 w-4 text-primary" />
						{/if}
					</div>
				</DropdownMenu.Item>
			{/each}
		</div>
	{/if}
{:else if variant === 'menu'}
	<DropdownMenu.Sub>
		<DropdownMenu.SubTrigger class={touchSize ? 'min-h-11' : ''}>
			<ThemeIcon role="language" class="me-2 size-4 text-muted-foreground" />
			<span>{m.common_language()}</span>
			<span class="text-muted-foreground">{localeLabels[currentLocale]}</span>
		</DropdownMenu.SubTrigger>
		<DropdownMenu.SubContent class="w-44">
			{#each locales as locale (locale)}
				<DropdownMenu.Item class={touchSize ? 'min-h-11' : ''} onclick={() => selectLocale(locale)}>
					<div class="flex w-full items-center justify-between gap-3">
						<span>{localeLabels[locale]}</span>
						{#if locale === currentLocale}
							<ThemeIcon role="check" class="h-4 w-4 text-primary" />
						{/if}
					</div>
				</DropdownMenu.Item>
			{/each}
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
		<DropdownMenu.Content class="w-44" align="end">
			<DropdownMenu.Label>{m.common_language()}</DropdownMenu.Label>
			<DropdownMenu.Separator />
			{#each locales as locale (locale)}
				<DropdownMenu.Item onclick={() => selectLocale(locale)}>
					<div class="flex w-full items-center justify-between gap-3">
						<span>{localeLabels[locale]}</span>
						{#if locale === currentLocale}
							<ThemeIcon role="check" class="h-4 w-4 text-primary" />
						{/if}
					</div>
				</DropdownMenu.Item>
			{/each}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/if}
