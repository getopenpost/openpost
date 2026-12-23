<!--
	How full the post is. A quiet ring until the tightest network gets close, then the number that
	is left, then the networks that would refuse it. Press it for every limit and ways to fit.
-->
<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Popover from '@openpost/ui/components/popover';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import PlatformIcon from '#lib/components/platform-icon.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import {
		mostConstrainedCharacterUsage,
		platformTextLength,
		type PlatformLimit
	} from '#lib/platform-limits.ts';

	interface Props {
		/** The text that is sent, with shortened links in place. */
		content: string;
		limits: PlatformLimit[];
		/** Shortens the text where it stands until every network takes it. */
		onShorten?: () => void;
		/** Moves the text that does not fit into a new post below. */
		onContinue?: () => void;
	}

	let { content, limits, onShorten, onContinue }: Props = $props();
	const CLOSE = 0.8;
	const CIRCUMFERENCE = 50.27;

	let open = $state(false);
	/** The text takes the focus next, so the counter must not take it back. */
	let leaving = false;
	const rows = $derived(
		limits.map((limit) => {
			const count = platformTextLength(limit.key, content);
			return { ...limit, count, over: count > limit.limit };
		})
	);
	const exceeded = $derived(rows.filter((row) => row.over).sort((a, b) => a.limit - b.limit));
	const usage = $derived.by(() => {
		const { count, limit } = mostConstrainedCharacterUsage(content, limits);
		return { count, limit: limit ?? 1 };
	});
	const left = $derived(usage.limit - usage.count);
	const fill = $derived(Math.min(1, usage.count / usage.limit));
	const tone = $derived(
		left < 0
			? 'text-destructive'
			: fill >= CLOSE
				? 'text-warning-foreground'
				: 'text-muted-foreground'
	);
</script>

{#if limits.length > 0}
	<Popover.Root bind:open>
		<Popover.Trigger>
			{#snippet child({ props })}
				<button
					{...props}
					type="button"
					class={[
						'flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-md px-2 text-xs font-medium tabular-nums transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-8 md:min-w-8 [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11',
						tone
					]}
					aria-label={[
						`${m.compose_character_limits()}: ${usage.count}/${usage.limit}`,
						exceeded.length
							? m.compose_limit_too_long_for({
									networks: exceeded.map((row) => row.platform).join(', ')
								})
							: ''
					]
						.filter(Boolean)
						.join('. ')}
					data-testid="composer-counter"
				>
					{#each exceeded.slice(0, 4) as row (`${row.key}:${row.limit}`)}
						<PlatformIcon platform={row.key} class="size-3.5" />
					{/each}
					{#if left < 0 || fill >= CLOSE}<span>{left}</span>{/if}
					<svg class="size-4.5 -rotate-90" viewBox="0 0 20 20" fill="none" aria-hidden="true">
						<circle cx="10" cy="10" r="8" stroke="currentColor" stroke-width="2.5" opacity="0.2" />
						{#if fill > 0}
							<circle
								cx="10"
								cy="10"
								r="8"
								stroke="currentColor"
								stroke-width="2.5"
								stroke-linecap="round"
								stroke-dasharray={CIRCUMFERENCE}
								stroke-dashoffset={CIRCUMFERENCE * (1 - fill)}
							/>
						{/if}
					</svg>
				</button>
			{/snippet}
		</Popover.Trigger>
		<Popover.Content
			align="end"
			class="w-64 p-3"
			aria-label={m.compose_character_limits()}
			data-testid="composer-limits"
			onCloseAutoFocus={(event) => {
				if (leaving) event.preventDefault();
				leaving = false;
			}}
		>
			<ul class="space-y-2 text-sm">
				{#each rows as row (`${row.key}:${row.limit}`)}
					<li class="flex items-center justify-between gap-3">
						<span class="flex min-w-0 items-center gap-2">
							<PlatformIcon platform={row.key} class="size-3.5 shrink-0" />
							<span class="min-w-0">
								<span class="block truncate">{row.platform}</span>
								{#if row.contentWarning}
									<span class="block text-xs text-muted-foreground"
										>{m.compose_limit_content_warning({ count: row.contentWarning })}</span
									>
								{/if}
							</span>
						</span>
						<span
							class={[
								'tabular-nums',
								row.over ? 'font-medium text-destructive' : 'text-muted-foreground'
							]}>{row.count}/{row.limit}</span
						>
					</li>
				{/each}
			</ul>
			{#if exceeded.length && (onContinue || onShorten)}
				<div class="mt-3 grid gap-1.5 border-t pt-3">
					{#if onContinue}
						<Button
							type="button"
							variant="outline"
							size="sm"
							class="w-full"
							onclick={() => {
								open = false;
								onContinue();
							}}
						>
							<ThemeIcon role="add" class="size-3.5" />
							{m.compose_continue_in_new_post()}
						</Button>
					{/if}
					{#if onShorten}
						<Button
							type="button"
							variant="ghost"
							size="sm"
							class="w-full"
							onclick={() => {
								leaving = true;
								open = false;
								onShorten();
							}}
						>
							<ThemeIcon role="sparkles" class="size-3.5" />
							{m.compose_shorten_with_ai()}
						</Button>
					{/if}
				</div>
			{/if}
		</Popover.Content>
	</Popover.Root>
{/if}
