<script lang="ts" module>
	export type { FieldOption as AppSelectOption } from '@openpost/ui/components/select';
</script>

<script lang="ts">
	import type { ComponentProps } from 'svelte';
	import { Field } from '@openpost/ui/components/select';

	let { value = $bindable(''), ...props }: ComponentProps<typeof Field> = $props();
</script>

<Field bind:value {...props} />
