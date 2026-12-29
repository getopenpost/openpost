<script lang="ts">
	import type { Regular } from '@openpost/query-catalog';
	import { Tip } from '@openpost/ui/components/tooltip';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { formatFullTimestamp } from '#lib/relative-time.ts';
	import { getPlatformName } from '#lib/utils.ts';
	import { compactTime } from '../inbox-shared.svelte.ts';
	import { personName, regularFacts } from '../people/person-text.ts';

	let {
		regular,
		selected,
		now,
		onopen
	}: { regular: Regular; selected: boolean; now: number; onopen: (keyboard: boolean) => void } =
		$props();
</script>

<li>
	<button
		type="button"
		data-inbox-row={regular.id}
		aria-current={selected ? 'true' : undefined}
		class={[
			'flex min-h-[4rem] w-full items-start gap-3 bg-background px-3 py-3 text-start outline-none',
			'focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:rounded-md',
			selected ? 'md:bg-secondary' : 'hover:bg-foreground/4 active:bg-foreground/8'
		]}
		onclick={(event) => onopen(event.detail === 0)}
	>
		<SocialAccountAvatar
			name={personName(regular)}
			platform={regular.platform}
			avatarUrl={regular.avatar_url}
			class="mt-0.5 shrink-0"
		/>
		<span class="min-w-0 flex-1">
			<span class="flex items-baseline gap-2">
				<span class="min-w-0 flex-1 truncate text-ui-start text-sm font-medium" dir="auto"
					>{personName(regular)}</span
				>
				<span class="sr-only">{getPlatformName(regular.platform)}</span>
				{#if regular.last_at}
					{@const time = regular.last_at}
					<Tip label={formatFullTimestamp(time)}>
						{#snippet trigger(props)}
							<time
								{...props}
								tabindex="-1"
								datetime={time}
								class="shrink-0 text-xs text-muted-foreground tabular-nums"
								>{compactTime(time, now)}</time
							>
						{/snippet}
					</Tip>
				{/if}
			</span>
			<span class="mt-0.5 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
				<span class="min-w-0 flex-1">{regularFacts(regular, now)}</span>
				{#if regular.waiting}
					<span class="shrink-0 font-medium text-foreground">{m.common_waiting()}</span>
				{/if}
			</span>
		</span>
	</button>
</li>
