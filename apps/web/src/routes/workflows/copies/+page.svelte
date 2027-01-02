<script lang="ts">
	import { workspaceAccountsQueryOptions, type CrosspostRule } from '@openpost/query-catalog';
	import { Button } from '@openpost/ui/components/button';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { createQuery } from '@tanstack/svelte-query';
	import { untrack } from 'svelte';
	import { page } from '$app/state';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { replaceAddress } from '#lib/back-to-close.svelte.ts';
	import AppToast from '#lib/components/app-toast.svelte';
	import EmptyPicture from '#lib/components/empty-picture.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import ItemList from '#lib/components/item-list.svelte';
	import PageContainer from '#lib/components/page-container.svelte';
	import CopiedPosts from '#lib/copies/copied-posts.svelte';
	import CopyRuleEditor from '#lib/copies/copy-rule-editor.svelte';
	import CopyRuleRows from '#lib/copies/copy-rule-rows.svelte';
	import { toUserMessage } from '#lib/errors.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { queryAPI } from '#lib/query/api.ts';
	import { crosspostSettingsQuery } from '#lib/query/crossposts.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';

	const workspaceID = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const canManage = $derived(workspaceCtx.currentWorkspace?.role === 'admin');
	const canEdit = $derived(workspaceCtx.currentWorkspace?.can_edit ?? false);

	/** After Check now the answer is usually a few seconds away. */
	let hurryUntil = $state(0);
	const hurry = () => Date.now() < hurryUntil;

	const settings = createQuery(() => ({
		...crosspostSettingsQuery(workspaceID),
		refetchInterval: ({ state }) =>
			hurry() ? 5_000 : state.data?.rules.some((rule) => rule.enabled) ? 60_000 : false
	}));
	const accountsQuery = createQuery(() => ({
		...workspaceAccountsQueryOptions(queryAPI, workspaceID),
		enabled: Boolean(workspaceID)
	}));
	const queries = $derived([settings, accountsQuery]);
	// A query reports only what was read from it, so read both before deciding.
	const failed = $derived(queries.filter((query) => query.error).at(0));
	const ready = $derived([settings.data, accountsQuery.data].every(Boolean));
	const rules = $derived(settings.data?.rules ?? []);
	const accounts = $derived(accountsQuery.data ?? []);

	let editing = $state.raw<{ rule?: CrosspostRule; from?: string }>({});
	let editorOpen = $state(false);
	function edit(next: typeof editing) {
		editing = next;
		editorOpen = true;
	}

	// A link may name an account to start from or a rule to change. It only opens the form, and the
	// address drops it, so a reload or Back does not open it again.
	$effect(() => {
		// `page.url` stays at the loaded address after a shallow replacement.
		const { searchParams } = page.shallow?.url ?? page.url;
		const from = searchParams.get('from') ?? '';
		const id = searchParams.get('rule') ?? '';
		if (!ready || (!from && !id)) return;
		untrack(() => {
			const rule = rules.find((item) => item.id === id);
			if (canManage && (rule || (from && accounts.length > 1))) edit(rule ? { rule } : { from });
			void replaceAddress(resolveAppPath('/workflows/copies'));
		});
	});
	// Another workspace has other accounts.
	$effect(() => {
		void workspaceID;
		untrack(() => {
			editorOpen = false;
			hurryUntil = 0;
		});
	});
</script>

<svelte:head>
	<title
		>{m.copies_title()} · {m.nav_automations()} · {appBranding.title(m.common_openpost())}</title
	>
</svelte:head>

<PageContainer title={m.copies_title()} headerActionLayout="inline" loading={!ready && !failed}>
	{#snippet actions()}
		<Button
			href={resolveAppPath('/workflows')}
			variant="ghost"
			size="sm"
			aria-label={m.workflows_back()}
		>
			<ThemeIcon role="arrow-left" class="size-4" />
			<span class="max-sm:sr-only">{m.workflows_back()}</span>
		</Button>
		{#if canManage && ready && rules.length}
			<Button variant="outline" size="sm" onclick={() => edit({})}>
				<ThemeIcon role="add" class="size-4" />
				<span class="max-sm:sr-only">{m.copies_add()}</span>
			</Button>
		{/if}
	{/snippet}

	<div class="space-y-10">
		{#if failed && !ready}
			<InlineNotice tone="error" message={toUserMessage(failed.error, m.copies_load_failed())}>
				{#snippet actions()}
					<Button
						variant="outline"
						size="sm"
						onclick={() => queries.forEach((query) => query.error && void query.refetch())}
					>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{:else if ready}
			{#if failed}
				<AppToast
					message={toUserMessage(failed.error, m.copies_load_failed())}
					tone="error"
					actionLabel={m.common_retry()}
					onAction={() => void failed.refetch()}
				/>
			{/if}
			{#if rules.length}
				<ItemList aria-label={m.copies_title()}>
					<CopyRuleRows
						{workspaceID}
						{rules}
						{accounts}
						{canManage}
						canCheck={canEdit}
						onedit={(rule) => edit({ rule })}
						onchecked={() => (hurryUntil = Date.now() + 60_000)}
					/>
				</ItemList>
			{:else}
				{@const enough = accounts.length > 1}
				<EmptyState
					themeIconRole="copy"
					title={m.copies_empty_title()}
					description={enough ? m.copies_intro() : m.copies_need_two()}
					actionLabel={!enough
						? m.common_connect_an_account()
						: canManage
							? m.social_set_select()
							: undefined}
					actionHref={enough ? undefined : resolveAppPath('/accounts')}
					onAction={enough ? () => edit({}) : undefined}
				>
					{#snippet picture()}<EmptyPicture of="automations" />{/snippet}
				</EmptyState>
			{/if}
			<CopiedPosts
				{workspaceID}
				{accounts}
				{canEdit}
				expecting={rules.some((rule) => rule.enabled)}
				quiet={!rules.length}
				{hurry}
			/>
		{/if}
	</div>
</PageContainer>

{#if ready && canManage}
	<CopyRuleEditor
		bind:open={editorOpen}
		{workspaceID}
		rule={editing.rule}
		from={editing.from}
		{accounts}
		origins={settings.data?.origins ?? []}
	/>
{/if}
