<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { tick } from 'svelte';
	import SocialAccountAvatar from '#lib/components/social-account-avatar.svelte';
	import SocialAccountIdentity from '#lib/components/social-account-identity.svelte';
	import { composerPreferences } from '#lib/stores/composer-preferences.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Tabs, TabsList, TabsTrigger } from '@openpost/ui/components/tabs';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { destinationPlatformName } from './account-presentation';
	import type { SocialAccount } from '#lib/api/client.ts';

	interface Props {
		accounts: SocialAccount[];
		activeAccountId: string | null;
		onActivate: (accountId: string | null) => void;
		accountLabel: (account: SocialAccount) => string;
		issuesFor: (account: SocialAccount) => string[];
		isCustomFor: (account: SocialAccount) => boolean;
	}

	let { accounts, activeAccountId, onActivate, accountLabel, issuesFor, isCustomFor }: Props =
		$props();
	// `bind:ref` must never start as `undefined`: the TabsList wrapper declares a
	// `null` fallback for `ref`, and Svelte rejects binding `undefined` to a prop
	// with a fallback (props_invalid_value), which unmounts this whole section.
	let tabsElement: HTMLElement | null = $state(null);
	let overflowStart = $state(false);
	let overflowEnd = $state(false);
	let rightToLeft = $state(false);

	const activeTabIsCustom = $derived.by(() => {
		const account = accounts.find((account) => account.id === activeAccountId);
		return account ? isCustomFor(account) : false;
	});
	// Names show while every account fits. Otherwise only the open account keeps its name, so the
	// whole audience stays in view instead of running off the edge.
	let namesFit = $state(true);
	let namedWidth = 0;
	/** Below this the open account's own name would push another account out of view. */
	const SMALLEST_NAME = 88;
	let openNameFits = $state(true);
	const picturesOnly = $derived(composerPreferences.compactDestinationTabs);
	const fadeMask = $derived.by(() => {
		if (!overflowStart && !overflowEnd) return undefined;
		const [left, right] = rightToLeft ? [overflowEnd, overflowStart] : [overflowStart, overflowEnd];
		return `linear-gradient(to right, ${left ? 'transparent, black 2.5rem' : 'black'}, ${
			right ? 'black calc(100% - 2.5rem), transparent' : 'black'
		})`;
	});

	function activate(value: string) {
		onActivate(value === 'all' ? null : value);
	}

	function measureNames() {
		const tabs = tabsElement;
		if (!tabs || picturesOnly) return;
		if (namesFit) {
			namedWidth = tabs.scrollWidth;
			if (tabs.scrollWidth > tabs.clientWidth + 1) namesFit = false;
		} else if (tabs.clientWidth >= namedWidth) namesFit = true;
		const picture = 48;
		openNameFits = tabs.clientWidth - (accounts.length + 1) * picture >= SMALLEST_NAME - picture;
	}

	function measureOverflow() {
		const tabs = tabsElement;
		if (!tabs) return;
		const scrolled = Math.abs(tabs.scrollLeft);
		const maximum = tabs.scrollWidth - tabs.clientWidth;
		rightToLeft = getComputedStyle(tabs).direction === 'rtl';
		overflowStart = scrolled > 1;
		overflowEnd = scrolled < maximum - 1;
	}

	function scrollTabs(direction: 'start' | 'end') {
		const tabs = tabsElement;
		if (!tabs) return;
		const distance = tabs.clientWidth * 0.7 * (direction === 'end' ? 1 : -1);
		tabs.scrollBy({ left: rightToLeft ? -distance : distance, behavior: 'smooth' });
	}

	function observeTabs(node: HTMLElement) {
		const observer = new ResizeObserver(() => {
			measureNames();
			void tick().then(measureOverflow);
		});
		observer.observe(node);
		return () => observer.disconnect();
	}

	// Marks and names change the width, so each new set of tabs is measured with its names showing.
	const measuredTabs = $derived(
		accounts
			.map((account) =>
				[
					account.id,
					accountLabel(account),
					isCustomFor(account),
					issuesFor(account).length > 0
				].join()
			)
			.join('|')
	);
	$effect(() => {
		void measuredTabs;
		namesFit = true;
		void tick().then(() => {
			measureNames();
			void tick().then(measureOverflow);
		});
	});

	$effect(() => {
		const accountId = activeAccountId;
		const custom = activeTabIsCustom;
		void accounts.length;
		if (!tabsElement) return;
		void tick().then(() => {
			if (activeAccountId !== accountId || activeTabIsCustom !== custom) return;
			const tabs = tabsElement;
			// bits-ui exposes the selected tab through `data-state`, not `data-active`.
			const selected = tabs?.querySelector<HTMLElement>('[data-state="active"]');
			if (!tabs || !selected) return;
			// Keep the selected tab clear of the faded edges and their scroll buttons.
			const edge = 40;
			const tabBounds = selected.getBoundingClientRect();
			const viewport = tabs.getBoundingClientRect();
			if (tabBounds.left < viewport.left + edge)
				tabs.scrollLeft += tabBounds.left - viewport.left - edge;
			else if (tabBounds.right > viewport.right - edge)
				tabs.scrollLeft += tabBounds.right - viewport.right + edge;
			measureOverflow();
		});
	});
</script>

<div class="relative flex min-w-0 flex-1 items-center" {@attach observeTabs}>
	{#if overflowStart}
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="absolute start-0 z-10 hidden bg-background/90 text-muted-foreground md:inline-flex"
			aria-label={m.compose_destination_tabs_previous()}
			tabindex={-1}
			onclick={() => scrollTabs('start')}
		>
			<ThemeIcon role="chevron-left" class="size-4" />
		</Button>
	{/if}
	<Tabs value={activeAccountId ?? 'all'} onValueChange={activate} class="flex min-w-0 flex-1">
		<TabsList
			bind:ref={tabsElement}
			class="destination-tabs-scrollbar w-full min-w-0 justify-start gap-1 overflow-x-auto"
			style={fadeMask ? `mask-image:${fadeMask};-webkit-mask-image:${fadeMask}` : undefined}
			onscroll={measureOverflow}
			aria-label={m.common_destinations()}
		>
			<TabsTrigger id="composer-destination-all" value="all" class="max-w-full flex-none px-3">
				{m.compose_all_channels()}
			</TabsTrigger>
			{#each accounts as account (account.id)}
				{@const issues = issuesFor(account)}
				{@const custom = isCustomFor(account)}
				{@const compact =
					picturesOnly || (!namesFit && (account.id !== activeAccountId || !openNameFits))}
				<!-- Only what the tab cannot show: the account behind a compact avatar, problems to fix, and what the customized dot means. -->
				<Tip
					label={compact
						? `${accountLabel(account)} · ${destinationPlatformName(account)}`
						: issues.length === 1
							? m.compose_destination_issue_count_one()
							: issues.length > 1
								? m.common_issues({ count: issues.length })
								: custom
									? m.tip_custom_destination()
									: ''}
					hint={issues.length > 0
						? issues.join(' ')
						: custom
							? compact
								? `${m.tip_custom_destination()}. ${m.tip_custom_destination_hint()}`
								: m.tip_custom_destination_hint()
							: ''}
				>
					{#snippet trigger(tipProps)}
						<TabsTrigger
							{...tipProps}
							id="composer-destination-{account.id}"
							value={account.id}
							class={[
								'gap-1.5 [@media(pointer:coarse)]:min-w-11',
								compact ? 'flex-none px-2' : 'px-3',
								!compact && (namesFit ? 'max-w-full flex-none' : 'min-w-24 flex-initial')
							]}
							aria-label={[
								// The network follows as its own part, so the visible disambiguation is not repeated.
								accountLabel(account),
								destinationPlatformName(account),
								custom ? m.compose_custom_state() : '',
								issues.length === 1
									? m.compose_destination_issue_count_one()
									: issues.length > 1
										? m.common_issues({ count: issues.length })
										: ''
							]
								.filter(Boolean)
								.join(', ')}
						>
							{#if compact}
								<SocialAccountAvatar
									name={accountLabel(account)}
									platform={account.platform}
									avatarUrl={account.account_avatar_url}
									size="sm"
								/>
							{:else}
								<SocialAccountIdentity
									class="max-w-52"
									name={accountLabel(account)}
									platform={account.platform}
									platformLabel={destinationPlatformName(account)}
									avatarUrl={account.account_avatar_url}
									size="sm"
									showPlatform={false}
								/>
							{/if}
							{#if custom}
								<span
									class="size-1.5 shrink-0 rounded-full bg-primary"
									aria-hidden="true"
									data-testid="composer-destination-custom"
								></span>
							{/if}
							{#if issues.length > 0}
								<ProtectedIcon icon="warning" class="size-3.5 shrink-0 text-warning-foreground" />
							{/if}
						</TabsTrigger>
					{/snippet}
				</Tip>
			{/each}
		</TabsList>
	</Tabs>
	{#if overflowEnd}
		<Button
			type="button"
			variant="ghost"
			size="icon-sm"
			class="absolute end-0 z-10 hidden bg-background/90 text-muted-foreground md:inline-flex"
			aria-label={m.compose_destination_tabs_next()}
			tabindex={-1}
			onclick={() => scrollTabs('end')}
		>
			<ThemeIcon role="chevron-right" class="size-4" />
		</Button>
	{/if}
</div>
