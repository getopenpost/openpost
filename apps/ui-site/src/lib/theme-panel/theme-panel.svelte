<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import SegmentedControl from '@openpost/ui/components/segmented-control';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole, ThemeManifest } from '@openpost/ui/themes/contracts';
	import RenameDialog from '@openpost/web/lib/components/rename-dialog.svelte';
	import { toast } from 'svelte-sonner';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import Basics from './basics.svelte';
	import { themeCss } from './css.ts';
	import Details from './details.svelte';
	import ImportTheme from './import-theme.svelte';
	import { panel } from './panel.svelte.ts';
	import UseTheme from './use-theme.svelte';
	import { worn } from '#lib/theme/worn.svelte.ts';

	let using = $state(false);
	let importing = $state(false);

	let renaming = $state(false);
	let resets = $state(0);

	function startOver() {
		draft.startOver();
		// Reset unfinished edits too, even if the saved color hasn't changed.
		resets++;
	}

	function remove() {
		const { name } = draft.theme;
		const back = draft.remove();
		toast(`${name} deleted`, { action: { label: 'Undo', onClick: back } });
	}

	async function copyCss() {
		try {
			await navigator.clipboard.writeText(themeCss());
			toast.success('CSS copied');
		} catch {
			toast.error('Your browser did not allow copying.');
		}
	}
</script>

{#snippet dot(theme: ThemeManifest)}
	<span
		class="size-3 shrink-0 rounded-full border border-foreground/15"
		style:background={(theme.schemes[worn.scheme] ?? theme.schemes.light ?? theme.schemes.dark)
			?.colors.actionFocal}
	></span>
{/snippet}

{#snippet action(role: ThemeIconRole, label: string, run: () => void, disabled = false)}
	<Tip {label}>
		{#snippet trigger(props)}
			<Button
				{...props}
				variant="ghost"
				size="icon-sm"
				class="max-w-[44px]"
				aria-label={label}
				{disabled}
				onclick={run}
			>
				<ThemeIcon {role} />
			</Button>
		{/snippet}
	</Tip>
{/snippet}

<div class="flex shrink-0 flex-col gap-3 border-b border-border px-[min(1rem,5%)] pt-2.5 pb-3">
	<div class="flex items-center gap-0.5">
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="ghost" class="-ms-2 min-w-0 shrink justify-start gap-1 px-2">
						{@render dot(draft.theme)}
						<span class="truncate" dir="auto">{draft.theme.name}</span>
						<ThemeIcon role="chevron-down" class="text-muted-foreground" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="start" class="max-w-[calc(100vw-1rem)] min-w-56">
				<DropdownMenu.Label>Your themes</DropdownMenu.Label>
				<DropdownMenu.RadioGroup value={draft.key} onValueChange={(key) => draft.choose(key)}>
					{#each draft.all as { key, theme } (key)}
						<DropdownMenu.RadioItem value={key}>
							{@render dot(theme)}
							<span class="truncate" dir="auto">{theme.name}</span>
						</DropdownMenu.RadioItem>
					{/each}
				</DropdownMenu.RadioGroup>
				<DropdownMenu.Separator />
				<DropdownMenu.Item onSelect={() => draft.create()}>
					<ThemeIcon role="add" />New theme
				</DropdownMenu.Item>
				<DropdownMenu.Item onSelect={() => (importing = true)}>
					<ThemeIcon role="upload" />Import a theme
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
		<span class="flex-1"></span>
		{@render action('undo', 'Undo', () => draft.undo(), !draft.canUndo)}
		{@render action('redo', 'Redo', () => draft.redo(), !draft.canRedo)}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="ghost" size="icon-sm" class="max-w-[44px]" aria-label="More">
						<ThemeIcon role="more-horizontal" />
					</Button>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end">
				<DropdownMenu.Item onSelect={() => (renaming = true)}>
					<ThemeIcon role="edit" />Rename
				</DropdownMenu.Item>
				<DropdownMenu.Item onSelect={() => draft.duplicate()}>
					<ThemeIcon role="copy" />Duplicate
				</DropdownMenu.Item>
				<DropdownMenu.Item onSelect={copyCss}>
					<ThemeIcon role="code" />Copy CSS variables
				</DropdownMenu.Item>
				<DropdownMenu.Separator />
				<DropdownMenu.Item
					disabled={!draft.changed}
					reason="Nothing has changed yet"
					onSelect={startOver}
				>
					<ThemeIcon role="history" />Start over
				</DropdownMenu.Item>
				<DropdownMenu.Item
					variant="destructive"
					disabled={draft.all.length < 2}
					reason="This is your only theme"
					onSelect={remove}
				>
					<ThemeIcon role="delete" />Delete
				</DropdownMenu.Item>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>
	<SegmentedControl
		fill
		label="Settings"
		value={panel.tab}
		options={[
			{ value: 'basics', label: 'Basics' },
			{ value: 'details', label: 'Details' }
		]}
		onchange={(tab) => (panel.tab = tab)}
	/>
</div>

<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
	{#key `${draft.key}:${resets}`}
		{#if panel.tab === 'basics'}<Basics />{:else}<Details />{/if}
	{/key}
</div>

<div class="shrink-0 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
	<Button class="w-full" multiline onclick={() => (using = true)}>
		{draft.home ? 'Save to OpenPost' : 'Use in OpenPost'}
	</Button>
</div>

<UseTheme bind:open={using} />
<ImportTheme bind:open={importing} />
<RenameDialog
	bind:open={renaming}
	title="Rename theme"
	description="People see this name when they choose a theme."
	label="Theme name"
	initialValue={draft.theme.name}
	maxLength={80}
	onConfirm={(name) => void draft.change({ ...draft.theme, name })}
/>
