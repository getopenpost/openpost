<script lang="ts" generics="T extends string">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { formatUnreadBadge } from '#lib/query/inbox.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { glide, segments } from '@openpost/ui/motion';

	interface PageTab {
		id: T;
		href: string;
		label: string;
		/** Unread or pending items, shown as a badge when above zero. */
		count?: number;
		/** Says what the count is, when it is not unread items. */
		countLabel?: string;
	}

	interface Props {
		tabs: PageTab[];
		active: T;
		label: string;
		testId?: string;
	}

	let { tabs, active, label, testId }: Props = $props();

	function navigate(event: MouseEvent, href: string) {
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
			return;
		event.preventDefault();
		void goto(resolveAppPath(href));
	}
</script>

<!-- Route-backed peers of the shared Tabs primitive. Both follow the same theme recipe. -->
<nav
	aria-label={label}
	data-testid={testId}
	data-slot="tabs-list"
	data-segments={label}
	class="segments flex w-fit max-w-full min-w-0 gap-1 overflow-x-auto rounded-lg bg-navigation-hover p-[3px]"
	{@attach glide({ within: '[data-theme-tabs="underline"]', name: label })}
	{@attach segments}
>
	{#each tabs as tab (tab.id)}
		<a
			href={resolveAppPath(tab.href)}
			data-slot="tabs-trigger"
			data-state={active === tab.id ? 'active' : 'inactive'}
			data-cuelume-toggle="toggle"
			onclick={(event) => navigate(event, tab.href)}
			class="relative inline-flex min-h-8 min-w-11 shrink-0 items-center justify-center rounded-md px-3 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground data-[state=active]:bg-card data-[state=active]:font-semibold data-[state=active]:text-foreground data-[state=active]:shadow-sm max-sm:px-1.5! [@media(pointer:coarse)]:min-h-11"
			aria-current={active === tab.id ? 'page' : undefined}
			aria-label={tab.count
				? (tab.countLabel ?? m.nav_unread_label({ label: tab.label, count: tab.count }))
				: undefined}
		>
			{tab.label}
			{#if tab.count}
				<span
					class="ms-1.5 min-w-5 rounded-full bg-primary px-1.5 py-0.5 text-center text-[10px] leading-none font-semibold text-primary-foreground tabular-nums"
					aria-hidden="true">{formatUnreadBadge(tab.count)}</span
				>
			{/if}
		</a>
	{/each}
</nav>
