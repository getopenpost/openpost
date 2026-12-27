<script lang="ts">
	import type { FieldSize } from '@openpost/ui/components/field-styles';
	import { Input } from '@openpost/ui/components/input';
	import * as InputGroup from '@openpost/ui/components/input-group';

	import AppSelect from '#lib/components/app-select.svelte';

	let { size }: { size: FieldSize } = $props();
	const options = [{ value: 'one', label: 'One' }];
</script>

<Input {size} aria-label="Input" value="One" />
<AppSelect {size} ariaLabel="Select" value="one" {options} />
<AppSelect {size} ariaLabel="Searchable select" value="one" {options} searchable />
<InputGroup.Root {size}>
	<InputGroup.Addon>@</InputGroup.Addon>
	<InputGroup.Input aria-label="Grouped" value="One" />
</InputGroup.Root>
