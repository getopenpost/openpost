<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let { disabled, label, onclick }: { disabled: boolean; label: string; onclick: () => void } =
		$props();
</script>

<Button
	type="button"
	variant="secondary"
	size="sm"
	class="min-h-11 md:min-h-8 [@media(pointer:coarse)]:min-h-11"
	{disabled}
	{onclick}
>
	<ThemeIcon role="sparkles" class="size-3.5" />
	{label}
</Button>
