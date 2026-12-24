<script lang="ts" module>
	export interface DeletionSummaryRow {
		label: string;
		/** One fact per line. A row with no lines is left out. */
		lines?: string[];
		/** Amounts that go with it, shown as numbers. Zeros are left out. */
		counts?: { label: string; value: number }[];
	}
</script>

<script lang="ts">
	import { formatCount } from '#lib/format-number.ts';

	/** What a deletion takes, passes on and keeps, one row for each. */
	let { rows }: { rows: DeletionSummaryRow[] } = $props();

	const shown = $derived(
		rows
			.map((row) => ({
				label: row.label,
				lines: [...new Set(row.lines ?? [])],
				counts: (row.counts ?? []).filter((count) => count.value > 0)
			}))
			.filter((row) => row.lines.length > 0 || row.counts.length > 0)
	);
</script>

<dl class="divide-y border-y text-sm">
	{#each shown as row (row.label)}
		<div class="grid gap-x-4 gap-y-1 py-2.5 sm:grid-cols-[7rem_minmax(0,1fr)]">
			<dt class="font-medium">{row.label}</dt>
			<dd class="min-w-0 space-y-1 text-muted-foreground">
				{#each row.lines as line (line)}<p class="wrap-anywhere">{line}</p>{/each}
				{#if row.counts.length > 0}
					<ul class="grid grid-cols-2 gap-x-4 gap-y-1">
						{#each row.counts as count (count.label)}
							<li>
								<span class="font-medium text-foreground tabular-nums"
									>{formatCount(count.value)}</span
								>
								{count.label}
							</li>
						{/each}
					</ul>
				{/if}
			</dd>
		</div>
	{/each}
</dl>
