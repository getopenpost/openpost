<script lang="ts" module>
	import type { EffectTemplate } from '#lib/video-editor/timeline/effect-drop.ts';

	export interface EffectPickerOption {
		value: string;
		label: string;
		group: string;
		gpuEffectId?: string;
		previewEffects?: readonly EffectTemplate[];
		removable?: boolean;
		/** One sentence on what the option does, shown in its tooltip. */
		hint?: string;
	}
</script>

<script lang="ts">
	import { mergeProps } from 'bits-ui';
	import * as Command from '#lib/components/ui/command/index.ts';
	import { Tip } from '#lib/components/ui/tooltip/index.ts';
	import * as Popover from '#lib/components/ui/popover/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import EffectThumbnail from './effect-thumbnail.svelte';

	let {
		value = $bindable(''),
		options,
		ariaLabel,
		triggerLabel,
		searchPlaceholder,
		emptyLabel,
		disabled = false,
		draggable = false,
		dragTitle,
		onValueChange,
		onSelect,
		onDragStart,
		onDragEnd,
		onRemoveOption,
		removeOptionLabel
	}: {
		value?: string;
		options: EffectPickerOption[];
		ariaLabel: string;
		triggerLabel?: string;
		searchPlaceholder: string;
		emptyLabel: string;
		disabled?: boolean;
		draggable?: boolean;
		dragTitle?: string;
		onValueChange?: (value: string) => void;
		onSelect?: (value: string) => void;
		onDragStart?: (event: DragEvent) => void;
		onDragEnd?: (event: DragEvent) => void;
		onRemoveOption?: (value: string) => void;
		removeOptionLabel?: (label: string) => string;
	} = $props();

	let open = $state(false);
	let hoveredValue = $state<string | null>(null);
	const selectedLabel = $derived(options.find((option) => option.value === value)?.label ?? value);
	const groups = $derived(
		[...new Set(options.map((option) => option.group))].map((label) => ({
			label,
			options: options.filter((option) => option.group === label)
		}))
	);

	function selectOption(next: string): void {
		value = next;
		onValueChange?.(next);
		onSelect?.(next);
		open = false;
		hoveredValue = null;
	}

	function removeOption(event: MouseEvent, option: EffectPickerOption): void {
		event.preventDefault();
		event.stopPropagation();
		onRemoveOption?.(option.value);
	}
</script>

<Popover.Root bind:open>
	<Popover.Trigger>
		{#snippet child({ props })}
			<Tip label={dragTitle ?? ''}>
				{#snippet trigger(tipProps)}
					<button
						{...mergeProps(props, tipProps)}
						type="button"
						class="flex h-8 min-w-0 flex-1 items-center justify-between gap-1 rounded border border-[var(--video-editor-border)] bg-[var(--video-editor-control)] px-2 text-xs text-[var(--video-editor-text)] hover:bg-[var(--video-editor-control-hover)] focus-visible:outline-2 focus-visible:outline-[var(--video-editor-focus)] disabled:cursor-not-allowed disabled:opacity-50"
						aria-label={ariaLabel}
						aria-expanded={open}
						{draggable}
						data-effect-drag-handle
						ondragstart={onDragStart}
						ondragend={onDragEnd}
						{disabled}
					>
						{#if triggerLabel}<ThemeIcon role="add" class="size-3 shrink-0" />{/if}
						<span class="truncate">{triggerLabel ?? selectedLabel}</span>
						<ThemeIcon role="chevron-down" class="size-3 shrink-0 opacity-60" />
					</button>
				{/snippet}
			</Tip>
		{/snippet}
	</Popover.Trigger>
	<Popover.Content align="start" class="w-80 max-w-[calc(100vw-1rem)] p-0">
		<Command.Root>
			<Command.Input placeholder={searchPlaceholder} aria-label={searchPlaceholder} />
			<Command.List class="max-h-[min(26rem,60vh)]">
				<Command.Empty>{emptyLabel}</Command.Empty>
				{#each groups as group (group.label)}
					<Command.Group heading={group.label}>
						{#each group.options as option (option.value)}
							<Command.Item
								value={`${option.label} ${option.group}`}
								data-effect-option={option.value}
								data-checked={option.value === value}
								class="min-h-8 gap-2 [@media(pointer:coarse)]:min-h-11"
								onSelect={() => selectOption(option.value)}
								onpointerenter={() => (hoveredValue = option.value)}
								onpointerleave={() => {
									if (hoveredValue === option.value) hoveredValue = null;
								}}
								onfocus={() => (hoveredValue = option.value)}
								onblur={() => {
									if (hoveredValue === option.value) hoveredValue = null;
								}}
							>
								<EffectThumbnail
									effectId={option.gpuEffectId}
									effects={option.previewEffects}
									active={hoveredValue === option.value}
									class="h-[27px] w-12 shrink-0 rounded"
								/>
								<Tip label={option.label} hint={option.hint} side="right">
									{#snippet trigger(props)}
										<span {...props} class="min-w-0 truncate">{option.label}</span>
									{/snippet}
								</Tip>
								{#if option.removable && onRemoveOption}
									<button
										type="button"
										class="ms-auto rounded p-1 text-muted-foreground hover:bg-destructive/10 hover:text-destructive focus-visible:outline-2 focus-visible:outline-primary"
										aria-label={removeOptionLabel?.(option.label) ?? option.label}
										data-effect-preset-remove={option.value}
										onpointerdown={(event) => event.preventDefault()}
										onclick={(event) => removeOption(event, option)}
									>
										<ThemeIcon role="delete" class="size-3" />
									</button>
								{/if}
							</Command.Item>
						{/each}
					</Command.Group>
				{/each}
			</Command.List>
		</Command.Root>
	</Popover.Content>
</Popover.Root>
