<script lang="ts">
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { releases } from '#lib/stores/releases.svelte.ts';
	import DitherGradient from './dither/dither-gradient.svelte';

	let index = $state(0);
	const release = $derived(releases.history[index]);
	const shown = $derived(release.groups.reduce((sum, group) => sum + group.items.length, 0));
	const headings = $derived<Record<string, string>>({
		New: m.sidebar_new(),
		Fixed: m.release_fixed(),
		Improved: m.release_improved(),
		Security: m.settings_security(),
		Removed: m.release_removed(),
		Breaking: m.release_breaking()
	});
</script>

<Dialog.Root
	bind:open={releases.open}
	onOpenChangeComplete={(open) => {
		if (!open) index = 0;
	}}
>
	<Dialog.Content class="flex flex-col gap-0 overflow-hidden p-0 sm:max-w-lg">
		<div class="relative shrink-0 overflow-hidden border-b px-5 pt-5 pb-4 sm:px-6 sm:pt-6">
			<div
				class="absolute inset-y-0 end-0 w-2/5 max-w-[calc(100%-12rem)] overflow-hidden mask-l-from-75% max-[360px]:hidden rtl:-scale-x-100"
				aria-hidden="true"
			>
				<div class="absolute end-12 -bottom-9 size-24 overflow-hidden rounded-full">
					<DitherGradient direction="down" opacity={0.85} />
				</div>
				<div class="absolute inset-x-0 bottom-0 h-12 translate-y-4 skew-y-[-9deg]">
					<DitherGradient direction="up" opacity={0.48} />
				</div>
			</div>
			<Dialog.Title class="relative text-xl font-semibold tracking-tight"
				>{m.release_whats_new()}</Dialog.Title
			>
			<Dialog.Description
				class="relative mt-1 flex flex-wrap items-center gap-x-2 text-sm"
				aria-live="polite"
			>
				<span dir="ltr" class="font-medium text-foreground">v{release.version}</span>
				{#if release.date}
					<span aria-hidden="true">·</span>
					<time datetime={release.date}
						>{new Date(release.date).toLocaleDateString(getLocaleTag(), {
							dateStyle: 'medium',
							timeZone: 'UTC'
						})}</time
					>
				{/if}
			</Dialog.Description>
		</div>
		{#key release.version}
			<div class="min-h-0 space-y-5 overflow-y-auto overscroll-contain px-5 py-5 sm:px-6">
				{#each release.groups as group (group.kind)}
					<section>
						<h3 class="mb-2 flex items-center gap-2 text-sm font-semibold">
							{#if group.kind === 'Fixed'}
								<ThemeIcon role="check" class="size-4 text-success-foreground" />
							{:else}
								<ThemeIcon
									role={group.kind === 'New' ? 'sparkles' : 'history'}
									class="size-4 text-action-focal"
								/>
							{/if}
							{headings[group.kind] ?? group.kind}
						</h3>
						<ul class="space-y-2.5 ps-6 text-sm leading-relaxed text-foreground/85">
							{#each group.items as item, i (i)}
								<li dir="auto" class="wrap-anywhere">{item}</li>
							{/each}
						</ul>
					</section>
				{:else}
					<p class="text-sm">{m.release_maintenance()}</p>
				{/each}
			</div>
		{/key}
		<div
			class="flex shrink-0 items-center justify-between gap-2 border-t px-3 py-2 sm:px-4 sm:py-3"
		>
			<Button
				variant="ghost"
				size="sm"
				href={`https://openpo.st/changelog#v${release.version}`}
				target="_blank"
				rel="noopener noreferrer"
			>
				{release.total > 1 && release.total > shown
					? m.release_view_all({ count: release.total })
					: m.release_full()}
				<ThemeIcon role="external-link" class="size-3.5 text-muted-foreground" />
			</Button>
			<div class="flex gap-1">
				<Button
					size="icon-sm"
					variant="outline"
					aria-label={m.release_older()}
					disabled={index === releases.history.length - 1}
					onclick={() => index++}
				>
					<ThemeIcon role="chevron-left" />
				</Button>
				<Button
					size="icon-sm"
					variant="outline"
					aria-label={m.release_newer()}
					disabled={index === 0}
					onclick={() => index--}
				>
					<ThemeIcon role="chevron-right" />
				</Button>
			</div>
		</div>
	</Dialog.Content>
</Dialog.Root>
