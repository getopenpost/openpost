<!--
	The voice the composer's AI writes in, as a quiet chip beside Ideas. It
	switches voice in place and links to Voice profiles.
-->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { voiceProfilesQueryOptions } from '@openpost/query-catalog';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		workspaceId,
		voiceProfileId,
		accounts,
		voiceName = $bindable(''),
		onChange
	}: {
		workspaceId: string;
		/** The chosen voice, or '' to inherit each account's voice. */
		voiceProfileId: string;
		accounts: { id: string; label: string }[];
		voiceName?: string;
		onChange: (id: string) => void;
	} = $props();

	let open = $state(false);
	const profiles = createQuery(() => ({
		...voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId),
		enabled: Boolean(workspaceId)
	}));
	const voices = $derived(profiles.data ?? []);
	const defaultVoice = $derived(voices.find((profile) => profile.is_default));
	const accountVoices = $derived(
		accounts.map(({ id, label }) => ({
			id,
			label,
			voice: voices.find((profile) => profile.assigned_account_ids?.includes(id)) ?? defaultVoice
		}))
	);
	const shownName = $derived.by(() => {
		if (voiceProfileId)
			return (
				voices.find((profile) => profile.id === voiceProfileId)?.name ??
				m.ideate_voice_load_failed()
			);
		if (profiles.error) return m.ideate_voice_load_failed();
		const first = accountVoices[0]?.voice ?? defaultVoice;
		if (accountVoices.some((entry) => entry.voice?.id !== first?.id))
			return m.compose_voice_mixed();
		return first?.name ?? m.ideate_voice_account_defaults();
	});
	$effect(() => {
		voiceName = shownName;
	});
</script>

<DropdownMenu.Root bind:open>
	<DropdownMenu.Trigger
		class="flex min-h-8 max-w-48 min-w-8 items-center justify-center gap-1.5 rounded-md px-2 text-sm whitespace-nowrap text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none [@media(pointer:coarse)]:min-h-11 [@media(pointer:coarse)]:min-w-11"
		aria-label={m.compose_voice_chip_label({ voice: shownName })}
		data-testid="composer-voice-chip"
	>
		<ThemeIcon role="user" class="size-4 shrink-0" />
		{#if !profiles.isPending}
			<span class="truncate max-sm:hidden" dir="auto">{shownName}</span>
		{/if}
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="start" class="w-64">
		<DropdownMenu.Group>
			<DropdownMenu.GroupHeading>{m.compose_voice_heading()}</DropdownMenu.GroupHeading>
			<DropdownMenu.RadioGroup value={voiceProfileId} onValueChange={onChange}>
				<DropdownMenu.RadioItem value="">
					<span class="grid min-w-0 flex-1 gap-1">
						<span>{m.ideate_voice_account_defaults()}</span>
						{#each accountVoices as entry (entry.id)}
							{#if entry.voice}
								<span class="text-xs [overflow-wrap:anywhere] text-muted-foreground"
									><bdi>{entry.label}</bdi> · <bdi>{entry.voice.name}</bdi></span
								>
							{/if}
						{/each}
					</span>
				</DropdownMenu.RadioItem>
				{#each voices as profile (profile.id)}
					<DropdownMenu.RadioItem value={profile.id}>
						<span class="min-w-0 flex-1 truncate" dir="auto"
							>{profile.is_default
								? m.compose_voice_default_option({ voice: profile.name })
								: profile.name}</span
						>
					</DropdownMenu.RadioItem>
				{/each}
			</DropdownMenu.RadioGroup>
			<p class="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">{m.create_voice_chip_scope()}</p>
		</DropdownMenu.Group>
		<DropdownMenu.Separator />
		<DropdownMenu.Item>
			{#snippet child({ props })}
				<a {...props} href={resolveAppPath('/voice-profiles')}>
					<ThemeIcon role="settings" class="size-4" />
					{m.compose_voice_manage()}
				</a>
			{/snippet}
		</DropdownMenu.Item>
	</DropdownMenu.Content>
</DropdownMenu.Root>
