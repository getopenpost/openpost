<script lang="ts" module>
	export interface ThreadAttachment {
		type?: string;
		url?: string;
		name?: string;
		thumbnail?: string;
	}
</script>

<script lang="ts">
	import type { Snippet } from 'svelte';
	import { externalHref } from '#lib/leave-app.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatFullTimestamp } from '#lib/relative-time.ts';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { compactTime } from './inbox-shared.svelte.ts';

	let {
		ours = false,
		author,
		body,
		placeholder,
		quiet = false,
		attachments = [],
		time,
		now,
		status,
		failed = false,
		unconfirmed = false,
		children
	}: {
		/** What this workspace said sits at the end, like in any chat. */
		ours?: boolean;
		/** Only when more than one person speaks. */
		author?: string;
		body?: string;
		/** Stands in for words that were never there, or are gone. */
		placeholder?: string;
		/** Earlier context, read before the message that waits. */
		quiet?: boolean;
		attachments?: ThreadAttachment[];
		time?: string;
		now: number;
		status?: string;
		failed?: boolean;
		/** On its way, or never confirmed: an outline instead of a solid bubble. */
		unconfirmed?: boolean;
		/** Labels and actions that belong to these words. */
		children?: Snippet;
	} = $props();

	let broken = $state<string[]>([]);
	const link = (attachment: ThreadAttachment) => attachment.url || attachment.thumbnail || '';
	function picture(attachment: ThreadAttachment) {
		const source =
			attachment.thumbnail || (/^image/i.test(attachment.type ?? '') ? attachment.url : '');
		return source && !broken.includes(source) ? source : '';
	}
</script>

<div class={['flex min-w-0 flex-col gap-1', ours ? 'items-end' : 'items-start']}>
	{#if author}
		<bdi class="max-w-full truncate px-1 text-xs font-medium text-muted-foreground">{author}</bdi>
	{/if}
	{#each attachments as attachment, index (`${link(attachment)}:${index}`)}
		{@const source = picture(attachment)}
		{@const href = externalHref(link(attachment))}
		<!-- eslint-disable svelte/no-navigation-without-resolve -- a file on the social network -->
		{#if source && href}
			<a
				{href}
				target="_blank"
				rel="noreferrer"
				class="block max-w-[min(18rem,85%)] overflow-hidden rounded-xl border focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
				aria-label={attachment.name || m.engagement_open_attachment()}
			>
				<img
					src={source}
					alt=""
					loading="lazy"
					referrerpolicy="no-referrer"
					class="max-h-72 w-full object-cover"
					onerror={() => (broken = [...broken, source])}
				/>
			</a>
		{:else if !href}
			<bdi
				class="flex min-h-11 max-w-[85%] min-w-0 items-center rounded-xl border px-3 py-2 text-sm text-muted-foreground"
			>
				<span class="truncate">{attachment.name || m.people_attachment()}</span>
			</bdi>
		{:else}
			<a
				{href}
				target="_blank"
				rel="noreferrer"
				class="flex min-h-11 max-w-[85%] items-center gap-2 rounded-xl border px-3 py-2 text-sm hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
			>
				<ThemeIcon role="external-link" class="size-4 shrink-0" />
				<bdi class="min-w-0 truncate">{attachment.name || m.engagement_open_attachment()}</bdi>
			</a>
		{/if}
		<!-- eslint-enable svelte/no-navigation-without-resolve -->
	{/each}
	{#if body?.trim()}
		<p
			dir="auto"
			class={[
				'max-w-[min(38rem,88%)] rounded-2xl px-3.5 py-2 text-sm leading-6 wrap-anywhere whitespace-pre-wrap',
				ours ? 'rounded-ee-md' : 'rounded-es-md',
				unconfirmed
					? 'border border-dashed border-muted-foreground/60'
					: ours
						? 'bg-primary/10'
						: 'bg-muted',
				quiet && 'text-muted-foreground'
			]}
		>
			{body}
		</p>
	{:else if placeholder && attachments.length === 0}
		<p class="px-1 text-sm text-muted-foreground italic">{placeholder}</p>
	{/if}
	{#if time || status || children}
		<div class={['flex max-w-full flex-wrap items-center gap-x-1.5', ours && 'justify-end']}>
			{#if time || status}
				<p
					class={[
						'flex max-w-full flex-wrap items-center gap-x-1.5 px-1 text-xs',
						ours && 'justify-end text-end',
						failed ? 'text-destructive' : 'text-muted-foreground'
					]}
				>
					{#if time}
						<Tip label={formatFullTimestamp(time)}>
							{#snippet trigger(props)}
								<time {...props} datetime={time}>{compactTime(time, now)}</time>
							{/snippet}
						</Tip>
					{/if}
					{#if time && status}<span aria-hidden="true">·</span>{/if}
					{#if status}<span role="status">{status}</span>{/if}
				</p>
			{/if}
			{@render children?.()}
		</div>
	{/if}
</div>
