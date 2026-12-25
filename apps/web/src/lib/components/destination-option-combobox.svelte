<script lang="ts">
	import { tick } from 'svelte';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import * as Command from '@openpost/ui/components/command';
	import * as Popover from '@openpost/ui/components/popover';
	import { cn } from '#lib/utils.ts';

	interface Option {
		value: string;
		label: string;
		/** What tells similar options apart, shown under the label. */
		detail?: string;
		disabled?: boolean;
		/** Why a disabled option cannot be chosen, shown under its label. */
		reason?: string;
	}

	let {
		id,
		value,
		label,
		placeholder,
		searchPlaceholder,
		emptyLabel,
		loadingLabel,
		options,
		loading = false,
		disabled = false,
		class: className,
		onValueChange,
		onOpenChange,
		onSearch,
		searchesElsewhere = false,
		hasMore = false,
		loadMoreLabel = '',
		onLoadMore,
		error = '',
		retryLabel = '',
		onRetry
	}: {
		id: string;
		value: string;
		label: string;
		placeholder: string;
		searchPlaceholder: string;
		emptyLabel: string;
		loadingLabel: string;
		options: Option[];
		loading?: boolean;
		disabled?: boolean;
		class?: string;
		onValueChange: (value: string) => void;
		onOpenChange?: (open: boolean) => void;
		onSearch?: (search: string) => void;
		/** The caller already filters `options`, by more than their labels. */
		searchesElsewhere?: boolean;
		hasMore?: boolean;
		loadMoreLabel?: string;
		onLoadMore?: () => void;
		error?: string;
		retryLabel?: string;
		onRetry?: () => void;
	} = $props();

	let open = $state(false);
	let search = $state('');
	let triggerRef = $state<HTMLButtonElement>(null!);
	let selectedLabel = $derived(options.find((option) => option.value === value)?.label);

	function setOpen(next: boolean): void {
		open = next;
		onOpenChange?.(next);
		if (!next && search) {
			search = '';
			onSearch?.('');
		}
	}

	function updateSearch(next: string): void {
		search = next;
		onSearch?.(next);
	}

	function selectOption(next: string): void {
		onValueChange(next);
		setOpen(false);
		void tick().then(() => triggerRef.focus());
	}
</script>

<Popover.Root {open} onOpenChange={setOpen}>
	<Popover.Trigger bind:ref={triggerRef}>
		{#snippet child({ props })}
			<Button
				{...props}
				{id}
				variant="outline"
				role="combobox"
				aria-label={label}
				aria-expanded={open}
				aria-controls={`${id}-options`}
				{disabled}
				class={cn('h-11 w-full justify-between px-3 font-normal', className)}
			>
				<span class={cn('truncate', !selectedLabel && 'text-muted-foreground')}>
					{selectedLabel || placeholder}
				</span>
				<ThemeIcon role="chevron-down" class="ms-2 size-4 shrink-0 opacity-50" />
			</Button>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content
		align="start"
		class="w-(--bits-popover-anchor-width) min-w-56 p-0"
		aria-busy={loading}
	>
		<Command.Root shouldFilter={!searchesElsewhere}>
			<Command.Input
				value={search}
				placeholder={searchPlaceholder}
				aria-label={searchPlaceholder}
				oninput={(event) => updateSearch(event.currentTarget.value)}
			/>
			<Command.List id={`${id}-options`}>
				{#if loading}
					<div
						class="flex min-h-16 items-center justify-center gap-2 px-3 text-xs text-muted-foreground"
					>
						<ProtectedIcon
							icon="loading"
							class="size-3.5 animate-spin motion-reduce:animate-none"
						/>
						{loadingLabel}
					</div>
				{:else}
					<Command.Empty>{emptyLabel}</Command.Empty>
					<Command.Group>
						{#each options as option (option.value)}
							<Command.Item
								value={`${option.label} ${option.value}`}
								data-checked={option.value === value}
								disabled={option.disabled}
								aria-disabled={option.disabled || undefined}
								onSelect={() => selectOption(option.value)}
							>
								{#if option.reason || option.detail}
									<div class="flex min-w-0 flex-col">
										<span class="truncate" dir="auto">{option.label}</span>
										<span class="text-xs text-muted-foreground">
											{option.reason || option.detail}
										</span>
									</div>
								{:else}
									<span class="truncate">{option.label}</span>
								{/if}
							</Command.Item>
						{/each}
					</Command.Group>
					{#if error}
						<div class="border-t p-2 text-xs text-destructive" role="alert">
							<p class="mb-2">{error}</p>
							{#if onRetry}
								<Button variant="outline" size="sm" class="w-full" onclick={onRetry}>
									{retryLabel}
								</Button>
							{/if}
						</div>
					{:else if hasMore && onLoadMore}
						<div class="border-t p-2">
							<Button variant="ghost" size="sm" class="w-full" onclick={onLoadMore}>
								{loadMoreLabel}
							</Button>
						</div>
					{/if}
				{/if}
			</Command.List>
		</Command.Root>
	</Popover.Content>
</Popover.Root>
