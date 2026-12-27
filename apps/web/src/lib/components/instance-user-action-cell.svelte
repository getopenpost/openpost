<script lang="ts">
	import { resolveAppPath } from '#lib/app-path.ts';
	import type { components } from '#lib/api/types.js';
	import { ProtectedIcon, ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';

	type InstanceUser = components['schemas']['InstanceUserResponse'];

	interface Props {
		user: InstanceUser;
		busy: boolean;
		disabled?: boolean;
		onImpersonate: (user: InstanceUser) => void;
		canChangePlan: boolean;
	}

	let { user, busy, disabled = false, onImpersonate, canChangePlan }: Props = $props();
</script>

<div class="flex flex-col items-start gap-1.5 md:flex-row md:items-center">
	{#if canChangePlan}
		<Button
			variant="outline"
			size="sm"
			href={resolveAppPath(
				`/settings?tab=owner&section=customers&user=${encodeURIComponent(user.id)}`
			)}
			disabled={busy || disabled}
			aria-label={m.settings_instance_change_plan_user({
				user: user.display_name.trim() || user.email
			})}
		>
			<ThemeIcon role="billing" class="size-3.5" />
			{m.settings_instance_change_plan()}
		</Button>
	{/if}
	{#if user.is_admin}
		<span class="text-xs text-muted-foreground">{m.common_not_available()}</span>
	{:else}
		<Button
			variant="outline"
			size="sm"
			onclick={() => onImpersonate(user)}
			disabled={busy || disabled}
			aria-label={m.settings_instance_impersonate_user({
				user: user.display_name.trim() || user.email
			})}
		>
			{#if busy}
				<ProtectedIcon icon="loading" class="size-3.5 animate-spin motion-reduce:animate-none" />
			{:else}
				<ThemeIcon role="user" class="size-3.5" />
			{/if}
			{m.settings_instance_impersonate()}
		</Button>
	{/if}
</div>
