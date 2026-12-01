<script lang="ts">
	import { client } from '#lib/api/client.ts';
	import { loadWorkspaceSocialSets } from '#lib/api/performance-cache.ts';
	import type { components } from '#lib/api/types.js';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';

	type SocialSet = components['schemas']['SocialSetResponse'];

	interface Props {
		workspaceId: string;
		/** The Social Set applied to this post. Nothing renders without one. */
		socialSetId: string;
		accountId: string;
		/** The format currently chosen for this destination. */
		outputProfile: string;
	}

	let { workspaceId, socialSetId, accountId, outputProfile }: Props = $props();

	let sets = $state<SocialSet[]>([]);
	let saving = $state(false);
	let savedFor = $state('');
	let failed = $state(false);

	$effect(() => {
		const id = workspaceId;
		if (!id || !socialSetId) return;
		let current = true;
		loadWorkspaceSocialSets(id)
			.then((loaded) => {
				if (current) sets = loaded;
			})
			.catch(() => {});
		return () => {
			current = false;
		};
	});

	const set = $derived(socialSetId ? (sets.find((item) => item.id === socialSetId) ?? null) : null);
	const membership = $derived(
		set?.accounts?.find((item) => item.social_account_id === accountId) ?? null
	);
	const savedKey = $derived(`${socialSetId}:${accountId}:${outputProfile}`);
	const differs = $derived(
		Boolean(
			set && membership && outputProfile && membership.default_output_profile !== outputProfile
		)
	);

	async function makeDefault() {
		if (!set || !membership || saving) return;
		const target = set;
		const key = savedKey;
		const locale = getLocaleTag();
		const [, region = 'US'] = locale.split('-');
		saving = true;
		failed = false;
		try {
			const { error } = await client.PUT('/social-sets/{id}', {
				params: { path: { id: target.id } },
				body: {
					name: target.name,
					is_default: target.is_default,
					locale,
					region,
					accounts: (target.accounts ?? []).map((item) =>
						item.social_account_id === accountId
							? {
									social_account_id: item.social_account_id,
									default_output_profile: outputProfile,
									// Settings belong to a format, so they reset like they do in the set editor.
									default_settings: {},
									default_segment_settings: {}
								}
							: {
									social_account_id: item.social_account_id,
									default_output_profile: item.default_output_profile || undefined,
									default_settings: item.default_settings ?? {},
									default_segment_settings: item.default_segment_settings ?? {}
								}
					)
				}
			});
			if (error) throw new Error(error.detail);
			sets = await loadWorkspaceSocialSets(workspaceId, true);
			savedFor = key;
		} catch {
			failed = true;
		} finally {
			saving = false;
		}
	}
</script>

{#if savedFor === savedKey && set}
	<p class="text-xs text-muted-foreground" role="status">
		{m.social_set_default_format_saved({ set: set.name })}
	</p>
{:else if differs && set}
	<div class="flex flex-wrap items-center gap-2">
		<Button
			type="button"
			variant="link"
			size="sm"
			class="h-auto p-0 text-xs"
			disabled={saving}
			onclick={makeDefault}
		>
			{m.social_set_make_default_format({ set: set.name })}
		</Button>
		{#if failed}
			<span class="text-xs text-destructive" role="alert"
				>{m.social_set_default_format_failed()}</span
			>
		{/if}
	</div>
{/if}
