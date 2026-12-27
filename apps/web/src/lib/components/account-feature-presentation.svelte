<script lang="ts">
	import { Switch } from '@openpost/ui/components/switch';
	import { Label } from '@openpost/ui/components/label';
	import { m } from '#lib/paraglide/messages.js';
	import type { components } from '#lib/api/types.js';

	type Feature = components['schemas']['FeatureStateResponse'];
	type ExternalCommentSetting = components['schemas']['ExternalCommentSettingResponse'];

	let {
		accountId,
		features,
		selections,
		mode = 'setup',
		busy = false,
		onToggle,
		externalComments = null,
		externalCommentsChecked = false,
		externalCommentsBusy = false,
		externalCommentsDisabled = false,
		onToggleExternalComments
	}: {
		accountId: string;
		features: Feature[];
		selections: Record<string, boolean>;
		mode?: 'setup' | 'details';
		busy?: boolean;
		onToggle: (feature: string, checked: boolean) => void;
		externalComments?: ExternalCommentSetting | null;
		externalCommentsChecked?: boolean;
		externalCommentsBusy?: boolean;
		externalCommentsDisabled?: boolean;
		onToggleExternalComments?: (checked: boolean) => void;
	} = $props();

	type FeatureKey = 'messaging' | 'engagement' | 'analytics' | 'grow';

	const idPrefix = $props.id();

	const inboxKeys: FeatureKey[] = ['messaging', 'engagement'];
	const soloKeys: FeatureKey[] = ['analytics', 'grow'];

	function featureFor(key: FeatureKey): Feature | undefined {
		return features.find((f) => f.feature === key);
	}

	function isOffered(f: Feature | undefined): boolean {
		if (!f) return false;
		return f.availability !== 'unsupported';
	}

	function labelFor(key: FeatureKey): string {
		switch (key) {
			case 'messaging':
				return m.account_setup_feature_messaging_label();
			case 'engagement':
				return m.account_setup_feature_engagement_label();
			case 'analytics':
				return m.common_analytics();
			case 'grow':
				return m.account_setup_feature_grow_label();
		}
	}

	function descriptionFor(key: FeatureKey): string {
		switch (key) {
			case 'messaging':
				return m.account_setup_feature_messaging_description();
			case 'engagement':
				return m.account_setup_feature_engagement_description();
			case 'analytics':
				return m.account_setup_feature_analytics_description();
			case 'grow':
				return m.account_setup_feature_grow_description();
		}
	}

	function availabilityNote(f: Feature): string {
		if (f.availability === 'missing_scope') {
			return m.account_setup_reconnect_for_permissions();
		}
		if (f.availability === 'plan_restricted') {
			return m.account_setup_availability_plan_restricted();
		}
		return '';
	}

	function isDisabled(f: Feature): boolean {
		return f.availability === 'missing_scope' || f.availability === 'plan_restricted';
	}

	function checkedFor(key: FeatureKey): boolean {
		return Boolean(selections[key]);
	}

	const showExternalComments = $derived.by(() => {
		const engagement = featureFor('engagement');
		if (!engagement || !isOffered(engagement) || isDisabled(engagement)) return false;
		if (!checkedFor('engagement')) return false;
		return Boolean(externalComments?.supported);
	});
</script>

{#snippet featureRow(key: FeatureKey)}
	{@const f = featureFor(key)}
	{#if f && isOffered(f)}
		{@const disabled = isDisabled(f) || busy}
		{@const note = availabilityNote(f)}
		<div
			class={[
				'flex min-h-11 items-start gap-3 px-3 py-3 transition-colors',
				disabled ? 'cursor-not-allowed opacity-85' : 'hover:bg-muted/30',
				checkedFor(key) && !disabled ? 'bg-primary/5' : ''
			]}
		>
			<Label
				for={`${idPrefix}-feature-${accountId}-${key}`}
				class={['min-w-0 flex-1 cursor-pointer items-start', disabled ? 'cursor-not-allowed' : '']}
			>
				<span class="min-w-0 flex-1 space-y-1">
					<span class="block text-sm leading-5 font-medium text-foreground">{labelFor(key)}</span>
					<span class="block text-xs leading-5 font-normal text-muted-foreground">
						{descriptionFor(key)}
					</span>
					{#if note}
						<span
							class="block text-xs leading-5 font-normal [overflow-wrap:anywhere] text-muted-foreground"
							>{note}</span
						>
					{/if}
				</span>
			</Label>
			<Switch
				id={`${idPrefix}-feature-${accountId}-${key}`}
				class="mt-0.5 shrink-0"
				checked={checkedFor(key)}
				{disabled}
				onCheckedChange={(v) => onToggle(key, v)}
			/>
		</div>
		{#if key === 'engagement' && showExternalComments && onToggleExternalComments}
			{@const subDisabled = disabled || externalCommentsDisabled || externalCommentsBusy}
			<div
				data-testid={`feature-${accountId}-external-comments`}
				class={[
					'flex min-h-11 items-start gap-3 py-3 ps-6 pe-3 transition-colors',
					subDisabled ? 'cursor-not-allowed opacity-85' : 'hover:bg-muted/30',
					externalCommentsChecked && !subDisabled ? 'bg-primary/5' : 'bg-muted/15'
				]}
			>
				<Label
					for={`${idPrefix}-feature-${accountId}-external-comments`}
					class={[
						'min-w-0 flex-1 cursor-pointer items-start border-s-2 border-border ps-3',
						subDisabled ? 'cursor-not-allowed' : ''
					]}
				>
					<span class="min-w-0 flex-1 space-y-1">
						<span class="block text-sm leading-5 font-medium text-foreground">
							{m.account_setup_feature_external_comments_label()}
						</span>
						<span class="block text-xs leading-5 font-normal text-muted-foreground">
							{m.account_setup_feature_external_comments_description()}
						</span>
					</span>
				</Label>
				<Switch
					id={`${idPrefix}-feature-${accountId}-external-comments`}
					class="mt-0.5 shrink-0"
					checked={externalCommentsChecked}
					disabled={subDisabled}
					aria-busy={externalCommentsBusy || undefined}
					onCheckedChange={(v) => onToggleExternalComments(v)}
				/>
			</div>
		{/if}
	{/if}
{/snippet}

{#if mode === 'details'}
	<div class="divide-y overflow-hidden rounded-lg border bg-card">
		{#each [...inboxKeys, ...soloKeys] as key (key)}
			{@render featureRow(key)}
		{/each}
	</div>
{:else}
	<div class="space-y-4">
		{#if inboxKeys.some((k) => isOffered(featureFor(k)))}
			<div class="space-y-3">
				<div class="space-y-1">
					<h3 class="text-sm font-semibold tracking-tight">
						{m.common_inbox()}
					</h3>
				</div>
				<div class="divide-y overflow-hidden rounded-lg border bg-card">
					{#each inboxKeys as key (key)}
						{@render featureRow(key)}
					{/each}
				</div>
			</div>
		{/if}

		{#if soloKeys.some((key) => isOffered(featureFor(key)))}
			<div class="divide-y overflow-hidden rounded-lg border bg-card">
				{#each soloKeys as key (key)}
					{@render featureRow(key)}
				{/each}
			</div>
		{/if}
	</div>
{/if}
