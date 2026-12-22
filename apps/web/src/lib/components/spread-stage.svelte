<script lang="ts">
	import * as Dialog from '@openpost/ui/components/dialog';
	import { getLocaleTag } from '#lib/i18n.ts';

	/**
	 * The chosen range as a strip of days. Each post is one block that slides to its new day when the
	 * interval changes. Saved posting times are only known after the preview, so those ranges stay
	 * empty.
	 */
	let { start, end, every, count }: { start: string; end: string; every?: number; count: number } =
		$props();

	const DAY = 86_400_000;
	const COLUMNS = 14;
	const from = $derived(Date.parse(`${start}T00:00:00Z`));
	const to = $derived(Date.parse(`${end}T00:00:00Z`));
	const length = $derived(to >= from ? Math.round((to - from) / DAY) + 1 : 0);
	const weekday = $derived(
		new Intl.DateTimeFormat(getLocaleTag(), { weekday: 'narrow', timeZone: 'UTC' })
	);
	const days = $derived(
		Number.isFinite(from)
			? Array.from({ length: COLUMNS }, (_, index) => {
					const date = new Date(from + index * DAY);
					return {
						key: date.getTime(),
						number: date.getUTCDate(),
						letter: weekday.format(date),
						inside: index < length
					};
				})
			: []
	);
	const posts = $derived(
		every && every > 0 && days.length
			? Array.from({ length: Math.min(count, COLUMNS) }, (_, index) => ({
					day: Math.min(index * every, COLUMNS - 1),
					reached: index * every < Math.min(length, COLUMNS)
				}))
			: []
	);
</script>

<Dialog.Stage>
	<div class="strip" class:more={length > COLUMNS}>
		{#each days as day (day.key)}
			<div class="day" class:inside={day.inside}>
				<span class="letter">{day.letter}</span>
				<span class="number">{day.number}</span>
			</div>
		{/each}
		{#each posts as post, index (index)}
			<span
				class="post"
				class:reached={post.reached}
				style:--day={post.day}
				style:transition-delay={`${Math.min(index, 8) * 24}ms`}
			></span>
		{/each}
	</div>
</Dialog.Stage>

<style>
	.strip {
		position: relative;
		display: grid;
		grid-template-columns: repeat(14, minmax(0, 1fr));
		gap: 3px;
		width: 100%;
		padding: 1rem 1rem 0;
	}
	.more {
		mask-image: linear-gradient(90deg, black 80%, transparent);
	}
	:global([dir='rtl']) .more {
		mask-image: linear-gradient(-90deg, black 80%, transparent);
	}
	.day {
		display: grid;
		grid-template-columns: minmax(0, 1fr);
		justify-items: center;
		gap: 0.125rem;
		padding: 0.375rem 0 1.5625rem;
		border: 1px solid transparent;
		border-radius: 0.5rem;
		color: var(--muted-foreground);
		font-size: 0.6875rem;
		line-height: 1rem;
		opacity: 0.45;
		transition:
			background-color 200ms,
			border-color 200ms,
			opacity 200ms;
	}
	.inside {
		border-color: var(--border);
		background: var(--card);
		opacity: 1;
	}
	.inside .number {
		color: var(--foreground);
		font-weight: 600;
	}
	/* As wide as a day, so moving by its own width and the gap lands on the next one. */
	.post {
		--step: calc(var(--day) * (100% + 3px));
		position: absolute;
		inset-inline-start: 1rem;
		bottom: 0.25rem;
		width: calc((100% - 2rem - 13 * 3px) / 14);
		height: 1.25rem;
		padding-inline: 0.25rem;
		opacity: 0;
		translate: var(--step) 0;
		transition:
			opacity 160ms,
			translate 280ms cubic-bezier(0.22, 1, 0.36, 1);
		@starting-style {
			opacity: 0;
			translate: var(--step) -0.625rem;
		}
	}
	.post::before {
		display: block;
		height: 100%;
		border-radius: 0.25rem;
		background: var(--action-focal);
		content: '';
	}
	.reached {
		opacity: 1;
	}
	:global([dir='rtl']) .post {
		--step: calc(var(--day) * (-100% - 3px));
	}
	@media (width < 24rem) {
		.day {
			font-size: 0.5625rem;
		}
	}
	@media (prefers-reduced-motion: reduce) {
		.post {
			transition-property: opacity;
		}
	}
</style>
