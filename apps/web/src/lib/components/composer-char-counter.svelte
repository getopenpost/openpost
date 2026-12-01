<script lang="ts">
	import { Button } from '#lib/components/ui/button/index.ts';
	import * as Tooltip from '#lib/components/ui/tooltip/index.ts';
	import { ThemeIcon } from '#lib/themes/icons/index.ts';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		mostConstrainedCharacterUsage,
		platformTextLength,
		type PlatformLimit
	} from '#lib/platform-limits.ts';

	interface Props {
		content: string;
		limits: PlatformLimit[];
		shortening?: boolean;
		onShorten?: (limit: PlatformLimit) => void;
	}

	let { content, limits, shortening = false, onShorten }: Props = $props();

	const exceededLimit = $derived(
		limits
			.filter((limit) => platformTextLength(limit.key, content) > limit.limit)
			.sort((a, b) => a.limit - b.limit)[0]
	);

	function editorCharacterUsage(value: string): { count: number; limit: number } {
		const usage = mostConstrainedCharacterUsage(value, limits);
		if (usage.limit === null) {
			throw new Error('Editor character usage requires at least one destination limit');
		}
		return usage;
	}

	function getCharCounterColor(count: number, max: number): string {
		const pct = count / max;
		if (pct >= 1) return 'text-red-500';
		if (pct >= 0.8) return 'text-amber-500';
		return 'text-muted-foreground';
	}

	function getCharCounterStrokeColor(count: number, max: number): string {
		const pct = count / max;
		if (pct >= 1) return '#ef4444';
		if (pct >= 0.8) return '#f59e0b';
		return 'currentColor';
	}
</script>

{#if limits.length > 0}
	<Tooltip.Root>
		<Tooltip.Trigger>
			{#snippet child({ props })}
				{@const editorUsage = editorCharacterUsage(content)}
				<button
					{...props}
					type="button"
					class="flex cursor-default items-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-ring"
					aria-label={`${m.compose_character_limits()}: ${editorUsage.count}/${editorUsage.limit}`}
				>
					<svg
						class="h-4 w-4 {getCharCounterColor(editorUsage.count, editorUsage.limit)}"
						viewBox="0 0 20 20"
						aria-hidden="true"
					>
						<circle
							cx="10"
							cy="10"
							r="8"
							fill="none"
							stroke="currentColor"
							stroke-width="2.5"
							opacity="0.15"
						/>
						<circle
							cx="10"
							cy="10"
							r="8"
							fill="none"
							stroke={getCharCounterStrokeColor(editorUsage.count, editorUsage.limit)}
							stroke-width="2.5"
							stroke-linecap="round"
							stroke-dasharray={50.27}
							stroke-dashoffset={50.27 * Math.max(0, 1 - editorUsage.count / editorUsage.limit)}
							transform="rotate(-90 10 10)"
						/>
					</svg>
					<span class="text-xs text-muted-foreground tabular-nums"
						>{editorUsage.count}/{editorUsage.limit}</span
					>
				</button>
			{/snippet}
		</Tooltip.Trigger>
		<Tooltip.Content>
			<div class="space-y-1">
				<p class="text-xs font-medium text-background/70">
					{m.compose_character_limits()}
				</p>
				{#each limits as pl (pl.key)}
					{@const platformCount = platformTextLength(pl.key, content)}
					<div class="flex items-center justify-between gap-2 text-xs">
						<div class="flex items-center gap-1.5">
							<PlatformIcon platform={pl.key} class="h-3 w-3" /><span>{pl.platform}</span>
						</div>
						<span
							class="tabular-nums {platformCount > pl.limit
								? 'text-red-500'
								: 'text-background/70'}">{platformCount}/{pl.limit}</span
						>
					</div>
				{/each}
				{#if exceededLimit && onShorten}
					<Button
						type="button"
						variant="secondary"
						size="sm"
						class="mt-1 w-full"
						disabled={shortening}
						aria-busy={shortening}
						onclick={() => onShorten(exceededLimit)}
					>
						<ThemeIcon role="sparkles" class="size-3.5" />
						{shortening ? m.compose_shortening() : m.compose_shorten_with_ai()}
					</Button>
				{/if}
			</div>
		</Tooltip.Content>
	</Tooltip.Root>
{/if}
