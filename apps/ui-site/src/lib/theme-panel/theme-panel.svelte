<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import type { ThemeIconRole } from '@openpost/ui/themes/contracts';
	import { toast } from 'svelte-sonner';
	import { draft } from '#lib/theme/draft.svelte.ts';
	import Basics from './basics.svelte';
	import Choices from './choices.svelte';
	import { themeCss } from './css.ts';
	import Details from './details.svelte';
	import ImportTheme from './import-theme.svelte';
	import { panel } from './panel.svelte.ts';
	import UseTheme from './use-theme.svelte';

	let using = $state(false);
	let importing = $state(false);

	function rename(event: Event & { currentTarget: HTMLInputElement }) {
		const name = event.currentTarget.value.trim();
		if (name) draft.change({ ...draft.theme, name });
		event.currentTarget.value = draft.theme.name;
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

{#snippet action(role: ThemeIconRole, label: string, run: () => void, disabled = false)}
	<Tip {label}>
		{#snippet trigger(props)}
			<Button {...props} variant="ghost" size="icon-sm" aria-label={label} {disabled} onclick={run}
				><ThemeIcon {role} /></Button
			>
		{/snippet}
	</Tip>
{/snippet}

<div class="flex shrink-0 flex-col gap-3 border-b border-border px-4 pt-2.5 pb-3">
	<div class="flex items-center gap-0.5">
		<input
			class="-ms-2 h-8 min-w-0 flex-1 truncate rounded-md border border-transparent bg-transparent px-2 text-sm font-medium outline-none hover:border-border focus-visible:border-ring focus-visible:ring-2 focus-visible:ring-ring/30 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:text-base"
			value={draft.theme.name}
			maxlength={80}
			aria-label="Theme name"
			onchange={rename}
			onkeydown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
		/>
		{@render action('undo', 'Undo', () => draft.undo(), !draft.canUndo)}
		{@render action('redo', 'Redo', () => draft.redo(), !draft.canRedo)}
		<DropdownMenu.Root>
			<DropdownMenu.Trigger>
				{#snippet child({ props })}
					<Button {...props} variant="ghost" size="icon-sm" aria-label="More"
						><ThemeIcon role="more-horizontal" /></Button
					>
				{/snippet}
			</DropdownMenu.Trigger>
			<DropdownMenu.Content align="end">
				<DropdownMenu.Item onSelect={() => (importing = true)}
					><ThemeIcon role="upload" />Import a theme</DropdownMenu.Item
				>
				<DropdownMenu.Item onSelect={copyCss}
					><ThemeIcon role="code" />Copy CSS variables</DropdownMenu.Item
				>
				<DropdownMenu.Separator />
				<DropdownMenu.Item
					disabled={!draft.changed}
					reason="Nothing has changed yet"
					onSelect={() => draft.startOver()}
					><ThemeIcon role="history" />Start over</DropdownMenu.Item
				>
			</DropdownMenu.Content>
		</DropdownMenu.Root>
	</div>
	<Choices
		label="Settings"
		value={panel.tab}
		options={[
			{ id: 'basics', name: 'Basics' },
			{ id: 'details', name: 'Details' }
		]}
		onchoose={(tab) => (panel.tab = tab)}
	/>
</div>

<div class="min-h-0 flex-1 overflow-y-auto overscroll-contain">
	{#if panel.tab === 'basics'}<Basics />{:else}<Details />{/if}
</div>

<div class="shrink-0 border-t border-border p-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]">
	<Button class="w-full" onclick={() => (using = true)}
		>{draft.home ? 'Save to OpenPost' : 'Use in OpenPost'}</Button
	>
</div>

<UseTheme bind:open={using} />
<ImportTheme bind:open={importing} />
