<!--
	The voice the composer's AI writes in, as a quiet chip beside Ideas. It
	switches voice in place and links to Voice profiles.
-->
<script lang="ts">
	import { createQuery } from '@tanstack/svelte-query';
	import { voiceProfilesQueryOptions, type VoiceProfile } from '@openpost/query-catalog';
	import { resolveAppPath } from '#lib/app-path.ts';
	import * as DropdownMenu from '@openpost/ui/components/dropdown-menu';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';

	let {
		workspaceId,
		voiceProfileId,
		voiceName,
		onChange
	}: {
		workspaceId: string;
		/** The chosen voice, or '' for the workspace default. */
		voiceProfileId: string;
		voiceName: string;
		onChange: (profile: VoiceProfile | null, defaultName: string) => void;
	} = $props();

	let open = $state(false);
	const profiles = createQuery(() => ({
		...voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId),
		enabled: Boolean(workspaceId)
	}));
	const voices = $derived(profiles.data ?? []);
	const defaultVoice = $derived(voices.find((profile) => profile.is_default) ?? voices[0]);
	const defaultName = $derived(defaultVoice?.name ?? m.compose_ai_default_voice());
	const shownName = $derived(voiceProfileId ? voiceName : defaultName);

	function choose(id: string): void {
		const profile = voices.find((candidate) => candidate.id === id) ?? null;
		onChange(profile, defaultName);
	}
</script>

<DropdownMenu.Root bind:open>
	<DropdownMenu.Trigger
		class="-mx-2 flex min-h-11 max-w-48 items-center gap-1.5 rounded-md px-2 text-xs whitespace-nowrap text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:mx-0 md:min-h-7 md:px-1.5"
		aria-label={m.compose_voice_chip_label({ voice: shownName })}
		data-testid="composer-voice-chip"
	>
		<ThemeIcon role="user" class="size-3 shrink-0" />
		<span class="truncate" dir="auto">{shownName}</span>
	</DropdownMenu.Trigger>
	<DropdownMenu.Content align="start" class="w-64">
		<DropdownMenu.Group>
			<DropdownMenu.GroupHeading>{m.compose_voice_heading()}</DropdownMenu.GroupHeading>
			<DropdownMenu.RadioGroup value={voiceProfileId} onValueChange={choose}>
				<DropdownMenu.RadioItem value="">
					<span class="min-w-0 flex-1 truncate" dir="auto">
						{m.compose_voice_default_option({ voice: defaultName })}
					</span>
				</DropdownMenu.RadioItem>
				{#each voices.filter((profile) => profile.id !== defaultVoice?.id) as profile (profile.id)}
					<DropdownMenu.RadioItem value={profile.id}>
						<span class="min-w-0 flex-1 truncate" dir="auto">{profile.name}</span>
					</DropdownMenu.RadioItem>
				{/each}
			</DropdownMenu.RadioGroup>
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
