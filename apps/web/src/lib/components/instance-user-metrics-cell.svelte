<script lang="ts">
	import { formatCount } from '#lib/format-number.ts';

	interface Props {
		primaryLabel: string;
		primaryValue: number;
		secondaryLabel: string;
		secondaryValue: number;
	}

	let { primaryLabel, primaryValue, secondaryLabel, secondaryValue }: Props = $props();
</script>

<dl class="grid min-w-32 grid-cols-2 gap-3">
	<div>
		<dt class="text-xs text-muted-foreground">{primaryLabel}</dt>
		<dd class="mt-0.5 text-sm font-medium tabular-nums">{formatCount(primaryValue)}</dd>
	</div>
	<div>
		<dt class="text-xs text-muted-foreground">{secondaryLabel}</dt>
		<dd class="mt-0.5 text-sm font-medium tabular-nums">{formatCount(secondaryValue)}</dd>
	</div>
</dl>
