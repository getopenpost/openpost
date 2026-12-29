<script module lang="ts">
	export type StepPane = 'input' | 'settings' | 'output';
</script>

<script lang="ts">
	import { tick, untrack, type Snippet } from 'svelte';
	import { MediaQuery } from 'svelte/reactivity';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Input } from '@openpost/ui/components/input';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/index';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import OverflowMenu from '#lib/components/overflow-menu.svelte';
	import PanelResizeHandle from '#lib/components/panel-resize-handle.svelte';
	import { formatShortcut, isApplePlatform } from '#lib/shortcuts.ts';
	import { m } from '#lib/paraglide/messages.js';
	import type { NodeCategory } from './catalog';
	import type { Neighbour, Port } from './graph';
	import NodeIcon from './node-icon.svelte';
	import { DEFAULT_PANES, readStepPanes, writeStepPanes } from './view-storage';

	/** Everything about one step at once: what it receives, how it is set up and what it gives. */
	let {
		open,
		pane = $bindable('settings'),
		element = $bindable(null),
		stepID,
		origin,
		title,
		icon,
		kind = '',
		status = '',
		previous,
		next,
		run,
		outputLabel = m.workflows_output(),
		flush = false,
		onmove,
		onadd,
		onrename,
		onclose,
		onstart,
		onclosed,
		menu,
		notice,
		input,
		settings,
		output
	}: {
		open: boolean;
		/** The pane in front when the window has no room for all three. */
		pane?: StepPane;
		element?: HTMLElement | null;
		stepID: string;
		/** The node on the canvas that the workspace grows from and returns to. */
		origin: () => HTMLElement | null;
		title: string;
		icon?: { role: ThemeIconRole; category: NodeCategory };
		/** What the step does, when its own name does not say it. */
		kind?: string;
		status?: string;
		previous: Neighbour[];
		next: Neighbour[];
		/** The main action. Left out for run history, which only shows what happened. */
		run?: { label: string; reason: string; busy: boolean; start: () => void };
		outputLabel?: string;
		/** The settings bring their own header and spacing, as recorded values do. */
		flush?: boolean;
		onmove: (id: string) => void;
		onadd?: (port: Port) => void;
		onrename?: (name: string) => void;
		onclose: () => void;
		/** Places the focus once the workspace is there. */
		onstart: () => void;
		/** Runs when the workspace hands focus back. */
		onclosed: () => void;
		menu?: Snippet;
		notice?: Snippet;
		/** Left out for a trigger, which receives nothing. Each side takes the switch that replaces its title. */
		input?: Snippet<[Snippet | undefined]>;
		settings: Snippet;
		output: Snippet<[Snippet | undefined]>;
	} = $props();

	const three = new MediaQuery('(min-width: 1100px)');
	const roomy = new MediaQuery('(min-width: 900px)');
	const phone = new MediaQuery('(max-width: 639px)');
	const MIN_SIDE = 240;
	const MIN_SETTINGS = 360;

	let panes = $state(readStepPanes());
	let width = $state(0);
	let side = $state<'input' | 'output'>('input');
	$effect(() => {
		if (pane !== 'settings') side = pane;
	});
	const shownSide = $derived(input ? side : 'output');
	const front = $derived(pane === 'input' && !input ? 'settings' : pane);

	const fit = (size: number, most: number) =>
		Math.round(Math.max(MIN_SIDE, Math.min(size * width, most)));
	const end = $derived(input ? ('output' as const) : ('trigger' as const));
	const outputWidth = $derived(fit(panes[end], width - MIN_SETTINGS - (input ? MIN_SIDE : 0)));
	const inputWidth = $derived(input ? fit(panes.input, width - MIN_SETTINGS - outputWidth) : 0);
	const columns = $derived.by(() => {
		if (phone.current) return 'minmax(0,1fr)';
		if (three.current) return `${input ? `${inputWidth}px ` : ''}minmax(0,1fr) ${outputWidth}px`;
		return input ? 'minmax(0,5fr) minmax(0,6fr)' : 'minmax(0,6fr) minmax(0,5fr)';
	});
	const shows = (name: StepPane) =>
		phone.current ? front === name : three.current || name === 'settings' || name === shownSide;

	/** A small version of the workspace that sits on its node. Phones raise a sheet instead. */
	const small = $derived.by(() => {
		void open;
		return untrack(() => {
			if (phone.current) return undefined;
			const node = origin()?.getBoundingClientRect();
			if (!node?.width || node.right < 0 || node.left > innerWidth) return undefined;
			const x = node.left + node.width / 2 - innerWidth / 2;
			const y = node.top + node.height / 2 - innerHeight / 2;
			const scale = Math.max(0.1, node.width / Math.min(1600, innerWidth - 48));
			return `--dialog-transform: translate(${x}px, ${y}px) scale(${scale})`;
		});
	});

	let visited = '';
	function go(id: string) {
		visited = stepID;
		onmove(id);
		void tick().then(onstart);
	}
	/** Going back and forth over a branch keeps to the side you came from. */
	function step(list: Neighbour[]) {
		const known = list.filter((item) => item.id);
		const target = known.find((item) => item.id === visited) ?? known[0];
		if (target?.id) go(target.id);
	}
	function keys(event: KeyboardEvent) {
		const target = event.target;
		if (!open || event.isComposing || !(target instanceof HTMLElement)) return;
		if (!element?.contains(target)) return;
		if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.altKey) {
			if (!run) return;
			event.preventDefault();
			event.stopPropagation();
			if (!event.repeat && !run.busy && !run.reason) run.start();
		} else if (
			event.altKey &&
			!(event.metaKey || event.ctrlKey || event.shiftKey) &&
			(event.key === 'ArrowLeft' || event.key === 'ArrowRight')
		) {
			// On a Mac these keys move the caret by a word.
			const typing = target.isContentEditable || target.matches('input, textarea');
			if (typing && isApplePlatform()) return;
			event.preventDefault();
			event.stopPropagation();
			const rtl = getComputedStyle(element).direction === 'rtl';
			step((event.key === 'ArrowRight') === rtl ? previous : next);
		}
	}
	/** The second click of a double click on a node lands here. It belongs to the node. */
	let pressed = false;
	function ownClick(event: MouseEvent) {
		if (event.detail < 2) pressed = true;
		else if (!pressed) {
			event.preventDefault();
			event.stopPropagation();
		}
	}
	const name = (item: Neighbour) =>
		[item.choice, item.label || m.workflows_add_step()].filter(Boolean).join(': ');
	const press = (item: Neighbour) => (item.id ? go(item.id) : onadd?.(item.port));
	const following = $derived(onadd ? next : next.filter((item) => item.id));
	const grip =
		'[&>span]:bg-foreground/15 hover:[&>span]:bg-foreground/35 focus-visible:[&>span]:bg-foreground/50';
</script>

<svelte:window onkeydowncapture={keys} />

{#snippet sideSwitch()}
	<SegmentedControl
		label={m.workflows_details()}
		options={[
			{ value: 'input', label: m.workflows_input() },
			{ value: 'output', label: outputLabel }
		]}
		value={side}
		onchange={(next) => (pane = next)}
	/>
{/snippet}
{#snippet untitled()}{/snippet}

{#snippet neighbour(item: Neighbour, label: string, shortcut: string)}
	<Tip {label} {shortcut}>
		{#snippet trigger(tipProps)}
			<Button
				{...tipProps}
				variant="ghost"
				size="sm"
				class="max-w-44 min-w-0 shrink gap-1.5 px-1.5 text-xs font-normal text-muted-foreground hover:text-foreground"
				aria-label={label}
				onclick={() => press(item)}
			>
				{#if item.choice}<span class="shrink-0 font-medium">{item.choice}</span>{/if}
				{#if item.icon && item.category}
					<NodeIcon icon={item.icon} category={item.category} size="xs" />
				{:else}
					<ThemeIcon role="add" class="size-3.5 shrink-0" />
				{/if}
				<span class="truncate" dir="auto">{item.label || m.workflows_add_step()}</span>
			</Button>
		{/snippet}
	</Tip>
{/snippet}

{#snippet arrow()}
	<ThemeIcon role="arrow-right" class="size-3.5 shrink-0 text-muted-foreground/60" />
{/snippet}

{#snippet choices(list: Neighbour[], label: string, forward: boolean, more = 0)}
	<DropdownMenu.Root>
		<DropdownMenu.Trigger>
			{#snippet child({ props })}
				<Button
					{...props}
					variant="ghost"
					size={more ? 'sm' : 'icon'}
					class="shrink-0 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
					aria-label={label}
				>
					{#if more}
						+{more}
					{:else}
						<ThemeIcon role={forward ? 'arrow-right' : 'arrow-left'} class="size-4" />
					{/if}
				</Button>
			{/snippet}
		</DropdownMenu.Trigger>
		<DropdownMenu.Content align={forward ? 'end' : 'start'} class="max-w-72">
			{#each list as item (`${item.id}:${item.port}`)}
				<DropdownMenu.Item onSelect={() => press(item)}>
					<ThemeIcon role={item.icon ?? 'add'} class="size-4" /><span class="truncate" dir="auto">
						{name(item)}
					</span>
				</DropdownMenu.Item>
			{/each}
		</DropdownMenu.Content>
	</DropdownMenu.Root>
{/snippet}

<!-- Without room for the names, one arrow each way. -->
{#snippet jump(list: Neighbour[], forward: boolean)}
	{#if list.length > 1}
		{@render choices(
			list,
			forward ? m.workflows_next_steps() : m.workflows_previous_steps(),
			forward
		)}
	{:else}
		{@const item = list[0]}
		<Button
			variant="ghost"
			size="icon"
			class="shrink-0 max-sm:max-w-[44px] [@media(pointer:coarse)]:size-11"
			disabled={!item}
			aria-label={item && !item.id
				? m.workflows_add_step()
				: forward
					? m.workflows_next_step({ step: item?.label ?? '' })
					: m.workflows_previous_step({ step: item?.label ?? '' })}
			onclick={() => item && press(item)}
		>
			<ThemeIcon
				role={item && !item.id ? 'add' : forward ? 'arrow-right' : 'arrow-left'}
				class="size-4"
			/>
		</Button>
	{/if}
{/snippet}

{#snippet main()}
	{#if run}
		<Tip label={run.reason}>
			{#snippet trigger(tipProps)}
				<!-- Disabled buttons get no pointer events, so the wrapper carries the tooltip. -->
				<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
				<span
					{...tipProps}
					tabindex={run.reason ? 0 : undefined}
					class="inline-flex min-w-0 shrink-0 max-sm:flex-1"
				>
					<Button
						size="sm"
						multiline={phone.current}
						class="max-sm:min-h-11 max-sm:w-full max-sm:px-1 [@media(pointer:coarse)]:min-h-11"
						disabled={!!run.reason || run.busy}
						aria-keyshortcuts="Control+Enter Meta+Enter"
						onclick={run.start}
					>
						{run.label}<span
							class="text-xs opacity-70 max-sm:hidden [@media(pointer:coarse)]:hidden"
							aria-hidden="true"
						>
							{formatShortcut('mod+enter')}
						</span>
					</Button>
				</span>
			{/snippet}
		</Tip>
	{/if}
{/snippet}

<Dialog.Root {open} onOpenChange={(value) => !value && onclose()}>
	<Dialog.Content
		bind:ref={element}
		data-workflow-inspector
		showCloseButton={false}
		mobileLayout="sheet"
		style={small}
		class="flex h-[calc(100dvh-0.75rem)] max-h-none flex-col gap-0 overflow-hidden bg-card p-0 text-sm sm:h-[min(60rem,calc(100dvh-3rem))] sm:max-h-none sm:w-[calc(100vw-3rem)] sm:max-w-[1600px] data-closed:duration-200"
		onclickcapture={ownClick}
		onOpenAutoFocus={(event) => {
			// A delayed initial focus can interrupt typing in a field the user already chose.
			event.preventDefault();
			pressed = false;
			visited = '';
			if (!element?.contains(document.activeElement)) onstart();
		}}
		onCloseAutoFocus={(event) => {
			event.preventDefault();
			onclosed();
		}}
	>
		<Dialog.Title class="sr-only">{title}</Dialog.Title>
		<Dialog.Description class="sr-only">{m.workflows_details()}</Dialog.Description>
		<header
			class="@container flex shrink-0 items-center gap-2 border-b px-3 py-2 max-sm:gap-1 max-sm:px-2"
		>
			{#if roomy.current}
				{#each previous.slice(0, 2) as item (item.id)}
					{@render neighbour(
						item,
						m.workflows_previous_step({ step: item.label }),
						formatShortcut('alt+left')
					)}
				{/each}
				{#if previous.length}{@render arrow()}{/if}
			{:else if !phone.current}
				{@render jump(previous, false)}
			{/if}
			<div class="flex min-w-0 items-center gap-1.5 {roomy.current ? '' : 'flex-1'}">
				{#if icon}
					<span class="shrink-0 @max-[18rem]:hidden">
						<NodeIcon icon={icon.role} category={icon.category} size="sm" />
					</span>
				{/if}
				<div class="min-w-0 {roomy.current ? '' : 'flex-1'}">
					{#if onrename}
						<Input
							aria-label={m.workflows_step_name()}
							value={title}
							maxlength={100}
							dir="auto"
							class="h-6 max-w-full min-w-0 border-transparent bg-transparent px-1.5 text-ui-start text-sm font-medium text-ellipsis shadow-none hover:border-input focus-visible:border-input [@media(pointer:coarse)]:h-9 {roomy.current
								? 'field-sizing-content w-auto max-w-72'
								: ''}"
							oninput={(event) => onrename(event.currentTarget.value)}
						/>
					{:else}
						<h2 class="truncate px-1.5 text-ui-start text-sm font-medium" dir="auto">
							{title}
						</h2>
					{/if}
					{#if kind}
						<p class="ms-px truncate px-1.5 text-xs leading-4 text-muted-foreground">
							{kind}
						</p>
					{/if}
				</div>
			</div>
			{#if roomy.current}
				{#if following.length}{@render arrow()}{/if}
				{#each following.slice(0, 2) as item (item.port)}
					{@render neighbour(
						item,
						item.id
							? [item.choice, m.workflows_next_step({ step: item.label })]
									.filter(Boolean)
									.join(': ')
							: name(item),
						item.id ? formatShortcut('alt+right') : ''
					)}
				{/each}
				{#if following.length > 2}
					{@render choices(
						following.slice(2),
						m.workflows_next_steps(),
						true,
						following.length - 2
					)}
				{/if}
			{:else if !phone.current}
				{@render jump(following, true)}
			{/if}
			<div class="ms-auto flex shrink-0 items-center gap-1 max-sm:[&_button]:max-w-[44px]">
				{#if !phone.current}
					<span class="px-1 text-xs text-muted-foreground" aria-live="polite">{status}</span>
				{/if}
				{#if !phone.current}{@render main()}{/if}
				{#if menu}<OverflowMenu label={m.common_more_actions()} items={menu} />{/if}
				<Button
					variant="ghost"
					size="icon"
					class="[@media(pointer:coarse)]:size-11"
					aria-label={m.workflows_close_node()}
					onclick={onclose}
				>
					<ThemeIcon role="close" class="size-4" />
				</Button>
			</div>
		</header>
		{#if phone.current && status}
			<span class="shrink-0 px-3 pt-1 text-xs text-muted-foreground" aria-live="polite">
				{status}
			</span>
		{/if}
		{@render notice?.()}
		{#if phone.current}
			<div class="shrink-0 border-b px-3 py-2">
				<SegmentedControl
					label={m.workflows_details()}
					options={[
						...(input ? [{ value: 'input' as const, label: m.workflows_input() }] : []),
						{ value: 'settings' as const, label: m.common_settings() },
						{ value: 'output' as const, label: outputLabel }
					]}
					value={front}
					onchange={(next) => (pane = next)}
				/>
			</div>
		{/if}
		<div
			bind:clientWidth={width}
			class="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)]"
			style:grid-template-columns={columns}
		>
			{#if input}
				<div
					class="relative min-h-0 min-w-0 bg-muted/20 sm:border-e"
					class:hidden={!shows('input')}
				>
					{@render input(phone.current ? untitled : three.current ? undefined : sideSwitch)}
					{#if three.current}
						<PanelResizeHandle
							edge="right"
							label={m.workflows_resize_input()}
							value={inputWidth}
							minimum={MIN_SIDE}
							maximum={Math.max(MIN_SIDE, width - MIN_SETTINGS - outputWidth)}
							defaultValue={DEFAULT_PANES.input * width}
							class={grip}
							onresize={(size) => (panes = { ...panes, input: size / width })}
							oncommit={() => writeStepPanes(panes)}
						/>
					{/if}
				</div>
			{/if}
			{#key stepID}
				<div
					role="region"
					aria-label={m.common_settings()}
					tabindex="-1"
					data-step-settings
					class="min-h-0 min-w-0 overflow-y-auto overscroll-contain outline-none {flush
						? ''
						: 'p-4 sm:p-5'}"
					class:hidden={!shows('settings')}
				>
					<div class={flush ? 'h-full' : 'mx-auto max-w-2xl'}>{@render settings()}</div>
				</div>
			{/key}
			<div
				class="relative min-h-0 min-w-0 bg-muted/20 {three.current || !input
					? 'sm:border-s'
					: '-order-1 sm:border-e'}"
				class:hidden={!shows('output')}
			>
				{@render output(
					phone.current ? untitled : three.current || !input ? undefined : sideSwitch
				)}
				{#if three.current}
					<PanelResizeHandle
						edge="left"
						label={m.workflows_resize_output()}
						value={outputWidth}
						minimum={MIN_SIDE}
						maximum={Math.max(MIN_SIDE, width - MIN_SETTINGS - inputWidth)}
						defaultValue={DEFAULT_PANES[end] * width}
						class={grip}
						onresize={(size) => (panes = { ...panes, [end]: size / width })}
						oncommit={() => writeStepPanes(panes)}
					/>
				{/if}
			</div>
		</div>
		{#if phone.current}
			<footer
				class="flex shrink-0 items-center gap-2 border-t px-2 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
			>
				{@render jump(previous, false)}
				{#if run}{@render main()}{:else}<span class="flex-1"></span>{/if}
				{@render jump(following, true)}
			</footer>
		{/if}
	</Dialog.Content>
</Dialog.Root>
