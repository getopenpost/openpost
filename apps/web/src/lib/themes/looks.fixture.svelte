<script lang="ts">
	import { Badge } from '@openpost/ui/components/badge';
	import { Button } from '@openpost/ui/components/button';
	import { Card } from '@openpost/ui/components/card';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import * as InputGroup from '@openpost/ui/components/input-group';
	import * as Pagination from '@openpost/ui/components/pagination';
	import * as Popover from '@openpost/ui/components/popover';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import { Switch } from '@openpost/ui/components/switch';
	import { Textarea } from '@openpost/ui/components/textarea';
	import AppSelect from '#lib/components/app-select.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import ItemRow from '#lib/components/item-row.svelte';

	let { open }: { open?: 'dialog' | 'popover' } = $props();
</script>

<Button variant="focal">Schedule</Button>
<Button>Save</Button>
<Button variant="outline">Preview</Button>
<Button href="/" variant="link">Read more</Button>
<Input aria-label="Name" />
<Textarea aria-label="Notes" />
<InputGroup.Root><InputGroup.Input aria-label="Handle" /></InputGroup.Root>
<AppSelect ariaLabel="Zone" value="one" options={[{ value: 'one', label: 'One' }]} />
<Card>Card</Card>
{#each ['neutral', 'info', 'success', 'warning', 'destructive'] as const as tone (tone)}
	<Badge {tone}>{tone}</Badge>
{/each}
<Checkbox checked aria-label="Checked" />
<Switch checked aria-label="On" />
<RadioGroup.Root value="one"><RadioGroup.Item value="one" aria-label="One" /></RadioGroup.Root>
<Pagination.Root count={20} perPage={10}>
	{#snippet children({ pages, currentPage })}
		{#each pages as entry (entry.key)}
			{#if entry.type === 'page'}
				<Pagination.Link page={entry} isActive={entry.value === currentPage} />
			{/if}
		{/each}
	{/snippet}
</Pagination.Root>
<ItemList>
	{#each ['One', 'Two'] as name (name)}
		<ItemRow>{#snippet title()}{name}{/snippet}</ItemRow>
	{/each}
</ItemList>
<Dialog.Root open={open === 'dialog'}>
	<Dialog.Content><Dialog.Title>Dialog</Dialog.Title></Dialog.Content>
</Dialog.Root>
<Popover.Root open={open === 'popover'}>
	<Popover.Trigger>More</Popover.Trigger>
	<Popover.Content>Popover</Popover.Content>
</Popover.Root>
