<script lang="ts">
	import type { FieldSize } from '@openpost/ui/components/field-styles';
	import { Input } from '@openpost/ui/components/input';
	import * as InputGroup from '@openpost/ui/components/input-group';
	import { NativeSelect } from '@openpost/ui/components/native-select';
	import AppSelect from '#lib/components/app-select.svelte';

	let { size }: { size: FieldSize } = $props();
	const options = [{ value: 'one', label: 'One' }];
</script>

<Input {size} aria-label="Input" value="One" />
<AppSelect {size} ariaLabel="Select" value="one" {options} />
<NativeSelect {size} aria-label="Native select" value="one"
	><option value="one">One</option></NativeSelect
>
<InputGroup.Root {size}>
	<InputGroup.Addon>@</InputGroup.Addon>
	<InputGroup.Input aria-label="Grouped" value="One" />
</InputGroup.Root>
