<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { onDestroy } from 'svelte';
	import { ProtectedIcon, ThemeIcon } from '#lib/themes/icons/index.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import * as Dialog from '#lib/components/ui/dialog/index.ts';
	import * as Select from '#lib/components/ui/select/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Label } from '#lib/components/ui/label/index.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { client } from '#lib/api/client.ts';
	import { writeClipboardText } from '#lib/clipboard.ts';
	import { adminQueryKeys } from '@openpost/query-catalog';
	import { queryClient } from '#lib/query/client.ts';

	interface Props {
		open: boolean;
		onOpenChange: (open: boolean) => void;
	}

	const planOptions = [
		{ value: '', label: m.settings_instance_create_account_no_plan() },
		{ value: 'founder', label: m.settings_plan_founder() },
		{ value: 'team', label: m.settings_plan_team() },
		{ value: 'agency', label: m.settings_plan_agency() }
	];

	let { open, onOpenChange }: Props = $props();

	let email = $state('');
	let displayName = $state('');
	let password = $state('');
	let planID = $state('');
	let workspaceName = $state('');
	let saving = $state(false);
	let error = $state('');
	let created = $state<{ email: string; password: string } | null>(null);
	let copied = $state(false);
	let requestSequence = 0;

	const planLabel = $derived(planOptions.find((plan) => plan.value === planID)?.label ?? '');
	const canSubmit = $derived(email.trim() !== '' && password.length >= 12 && !saving);

	function generatePassword() {
		const alphabet = 'abcdefghijkmnopqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
		const bytes = crypto.getRandomValues(new Uint32Array(20));
		password = Array.from(bytes, (value) => alphabet[value % alphabet.length]).join('');
	}

	function reset() {
		requestSequence += 1;
		email = '';
		displayName = '';
		password = '';
		planID = '';
		workspaceName = '';
		saving = false;
		error = '';
		created = null;
		copied = false;
	}

	function handleOpenChange(isOpen: boolean) {
		if (!isOpen) reset();
		onOpenChange(isOpen);
	}

	async function submit(event: SubmitEvent) {
		event.preventDefault();
		if (!canSubmit) return;
		const sequence = ++requestSequence;
		saving = true;
		error = '';
		try {
			const { data, error: apiError } = await client.POST('/admin/users', {
				body: {
					email: email.trim(),
					password,
					display_name: displayName.trim() || undefined,
					plan_id: planID || undefined,
					workspace_name: workspaceName.trim() || undefined
				}
			});
			if (apiError || !data) {
				throw new Error(apiError?.detail?.trim() || m.settings_instance_create_account_failed());
			}
			await queryClient.invalidateQueries({ queryKey: adminQueryKeys.usersRoot() });
			if (sequence !== requestSequence) return;
			created = { email: data.email, password };
		} catch (cause) {
			if (sequence === requestSequence) {
				error = toUserMessage(cause, m.settings_instance_create_account_failed());
			}
		} finally {
			if (sequence === requestSequence) saving = false;
		}
	}

	async function copyCredentials() {
		if (!created) return;
		try {
			await writeClipboardText(`${created.email}\n${created.password}`);
			copied = true;
			error = '';
		} catch {
			error = m.settings_instance_create_account_copy_failed();
		}
	}

	onDestroy(() => {
		requestSequence += 1;
	});
</script>

<Dialog.Root {open} onOpenChange={handleOpenChange}>
	<Dialog.Content class="sm:max-w-lg">
		<Dialog.Header>
			<Dialog.Title>
				{created ? m.settings_instance_create_account_created() : m.common_create_account()}
			</Dialog.Title>
			<Dialog.Description>
				{created
					? m.settings_instance_create_account_share()
					: m.settings_instance_create_account_body()}
			</Dialog.Description>
		</Dialog.Header>

		{#if created}
			<div class="space-y-4">
				<div class="space-y-2">
					<Label for="created-account-email">{m.common_email()}</Label>
					<Input id="created-account-email" value={created.email} readonly />
				</div>
				<div class="space-y-2">
					<Label for="created-account-password">{m.common_password()}</Label>
					<Input
						id="created-account-password"
						value={created.password}
						readonly
						class="font-mono text-sm"
					/>
				</div>
				{#if error}
					<InlineNotice tone="error" message={error} />
				{/if}
			</div>
			<Dialog.Footer class="gap-2 sm:gap-0">
				<Button variant="outline" onclick={copyCredentials}>
					{#if copied}
						<ThemeIcon role="check" class="text-emerald-600 dark:text-emerald-400" />
						{m.common_copied()}
					{:else}
						<ThemeIcon role="copy" />
						{m.common_copy()}
					{/if}
				</Button>
				<Button onclick={() => handleOpenChange(false)}>{m.common_done()}</Button>
			</Dialog.Footer>
		{:else}
			<form class="space-y-4" onsubmit={submit}>
				<div class="space-y-2">
					<Label for="create-account-email">{m.common_email()}</Label>
					<Input
						id="create-account-email"
						type="email"
						autocomplete="off"
						maxlength={320}
						bind:value={email}
					/>
				</div>
				<div class="space-y-2">
					<Label for="create-account-name">{m.settings_display_name()}</Label>
					<Input
						id="create-account-name"
						autocomplete="off"
						maxlength={200}
						placeholder={m.common_optional()}
						bind:value={displayName}
					/>
				</div>
				<div class="space-y-2">
					<Label for="create-account-password">{m.common_password()}</Label>
					<div class="flex gap-2">
						<Input
							id="create-account-password"
							autocomplete="new-password"
							maxlength={1024}
							class="font-mono text-sm"
							bind:value={password}
						/>
						<Button type="button" variant="outline" onclick={generatePassword}>
							{m.common_generate()}
						</Button>
					</div>
					<p class="text-xs text-muted-foreground">
						{m.settings_instance_create_account_password_hint()}
					</p>
				</div>
				<div class="space-y-2">
					<Label for="create-account-plan">{m.common_plan()}</Label>
					<Select.Root type="single" bind:value={planID}>
						<Select.Trigger id="create-account-plan" class="w-full">
							{planLabel}
						</Select.Trigger>
						<Select.Content>
							{#each planOptions as plan (plan.value)}
								<Select.Item value={plan.value} label={plan.label}>{plan.label}</Select.Item>
							{/each}
						</Select.Content>
					</Select.Root>
				</div>
				{#if planID}
					<div class="space-y-2">
						<Label for="create-account-workspace">{m.common_workspace_name()}</Label>
						<Input
							id="create-account-workspace"
							autocomplete="off"
							maxlength={100}
							placeholder={m.common_optional()}
							bind:value={workspaceName}
						/>
					</div>
				{/if}

				{#if error}
					<InlineNotice tone="error" message={error} />
				{/if}

				<Dialog.Footer class="gap-2 sm:gap-0">
					<Button
						type="button"
						variant="outline"
						onclick={() => handleOpenChange(false)}
						disabled={saving}
					>
						{m.common_cancel()}
					</Button>
					<Button type="submit" disabled={!canSubmit}>
						{#if saving}
							<ProtectedIcon
								icon="loading"
								class="size-4 animate-spin motion-reduce:animate-none"
							/>
						{/if}
						{m.common_create_account()}
					</Button>
				</Dialog.Footer>
			</form>
		{/if}
	</Dialog.Content>
</Dialog.Root>
