<!--
	Edits one voice, or creates one when `profile` is undefined. Mount it keyed by
	the profile ID so each voice starts from its own saved values.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { voiceProfileQueryKeys, type VoiceProfile } from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '#lib/components/ui/button/index.ts';
	import { Input } from '#lib/components/ui/input/index.ts';
	import { Textarea } from '#lib/components/ui/textarea/index.ts';
	import { Checkbox } from '#lib/components/ui/checkbox/index.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { m } from '#lib/paraglide/messages.js';

	let {
		workspaceId,
		profile,
		canEdit,
		onSaved
	}: {
		workspaceId: string;
		profile?: VoiceProfile;
		canEdit: boolean;
		onSaved: (profile: VoiceProfile) => void;
	} = $props();

	const initial = untrack(() => profile);
	let name = $state(initial?.name ?? '');
	let identity = $state(initial?.definition.identity_summary ?? '');
	let language = $state(initial?.definition.preferred_language ?? '');
	let guidance = $state(initial?.definition.traits?.join('\n') ?? '');
	let humor = $state(initial?.definition.humor ?? '');
	let formality = $state(initial?.definition.formality ?? '');
	let vocabulary = $state(initial?.definition.vocabulary?.join('\n') ?? '');
	let avoidances = $state(initial?.definition.forbidden_phrases?.join('\n') ?? '');
	let examples = $state<string[]>(
		initial?.definition.examples?.map((example) => example.text) ?? []
	);
	let makeDefault = $state(false);
	let busy = $state(false);
	let error = $state('');

	function lines(value: string) {
		return value
			.split('\n')
			.map((line) => line.trim())
			.filter(Boolean);
	}

	async function save() {
		if (!canEdit || !name.trim() || busy) return;
		const workspace = workspaceId;
		const session = captureQueryMutationSession();
		const current = profile;
		busy = true;
		error = '';
		const definition = {
			...current?.definition,
			identity_summary: identity.trim(),
			preferred_language: language.trim(),
			traits: lines(guidance),
			humor: humor.trim(),
			formality: formality.trim(),
			vocabulary: lines(vocabulary),
			forbidden_phrases: lines(avoidances),
			examples: examples
				.map((text, i) => ({ ...current?.definition.examples?.[i], text: text.trim() }))
				.filter((example) => example.text)
		};
		try {
			const result = current
				? await client.PUT('/voice-profiles/{id}', {
						params: { path: { id: current.id } },
						body: {
							workspace_id: workspace,
							expected_revision: current.revision,
							name: name.trim(),
							definition
						}
					})
				: await client.POST('/voice-profiles', {
						body: {
							workspace_id: workspace,
							name: name.trim(),
							is_default: makeDefault,
							definition
						}
					});
			if (
				!settleQueryMutationSession(session, result.response) ||
				workspace !== workspaceCtx.currentWorkspace?.id
			)
				return;
			if (result.error || !result.data) {
				throw { detail: result.error?.detail, status: result.response.status };
			}
			let saved = result.data;
			if (makeDefault && !saved.is_default) {
				const updated = await client.POST('/voice-profiles/{id}/default', {
					params: { path: { id: saved.id } },
					body: { workspace_id: workspace, expected_revision: saved.revision }
				});
				if (
					!settleQueryMutationSession(session, updated.response) ||
					workspace !== workspaceCtx.currentWorkspace?.id
				)
					return;
				if (updated.error || !updated.data) {
					throw { detail: updated.error?.detail, status: updated.response.status };
				}
				saved = updated.data;
			}
			await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspace) });
			if (workspace !== workspaceId) return;
			showToast(m.ideate_voice_saved(), 'success');
			onSaved(saved);
		} catch (cause) {
			if (workspace === workspaceId) error = toUserMessage(cause, m.ideate_voice_save_failed());
		} finally {
			if (workspace === workspaceId) busy = false;
		}
	}
</script>

{#if error}<InlineNotice tone="error" message={error} />{/if}
<form
	class="grid gap-4 sm:grid-cols-2"
	onsubmit={(event) => {
		event.preventDefault();
		void save();
	}}
>
	<label class="grid gap-1.5 text-sm font-medium"
		>{m.ideate_voice_name()}<Input
			bind:value={name}
			maxlength={80}
			required
			disabled={!canEdit || busy}
		/></label
	>
	<label class="grid gap-1.5 text-sm font-medium"
		>{m.ideate_voice_language()}<Input
			bind:value={language}
			placeholder={m.ideate_voice_language_auto()}
			disabled={!canEdit || busy}
		/></label
	>
	<label class="grid gap-1.5 text-sm font-medium sm:col-span-2"
		>{m.ideate_voice_identity()}<Textarea
			bind:value={identity}
			rows={2}
			disabled={!canEdit || busy}
		/></label
	>
	<label class="grid gap-1.5 text-sm font-medium sm:col-span-2"
		>{m.ideate_voice_guidance()}<Textarea
			bind:value={guidance}
			rows={3}
			placeholder={m.ideate_voice_guidance_placeholder()}
			disabled={!canEdit || busy}
		/></label
	>
	<label class="grid gap-1.5 text-sm font-medium"
		>{m.ideate_voice_humor()}<Input bind:value={humor} disabled={!canEdit || busy} /></label
	>
	<label class="grid gap-1.5 text-sm font-medium"
		>{m.ideate_voice_formality()}<Input bind:value={formality} disabled={!canEdit || busy} /></label
	>
	<label class="grid gap-1.5 text-sm font-medium"
		>{m.ideate_voice_words()}<Textarea
			bind:value={vocabulary}
			rows={3}
			disabled={!canEdit || busy}
		/></label
	>
	<label class="grid gap-1.5 text-sm font-medium"
		>{m.ideate_voice_avoid()}<Textarea
			bind:value={avoidances}
			rows={3}
			disabled={!canEdit || busy}
		/></label
	>
	<div class="grid gap-3 sm:col-span-2">
		<p class="text-sm font-medium">{m.ideate_voice_examples()}</p>
		{#each examples as text, i (i)}<label class="grid gap-1.5 text-xs font-medium"
				>{m.ideate_voice_example_number({ number: i + 1 })}<Textarea
					value={text}
					rows={4}
					oninput={(event) =>
						(examples = examples.map((value, index) =>
							index === i ? event.currentTarget.value : value
						))}
					disabled={!canEdit || busy}
				/></label
			>{/each}<Button
			type="button"
			variant="outline"
			class="w-fit"
			disabled={!canEdit || busy || examples.length >= 12}
			onclick={() => (examples = [...examples, ''])}>{m.ideate_voice_add_example()}</Button
		>
	</div>
	{#if profile?.is_default}
		<p class="text-sm text-muted-foreground sm:col-span-2">{m.ideate_voice_default_note()}</p>
	{:else}
		<label class="flex min-h-11 items-center gap-2 text-sm sm:col-span-2"
			><Checkbox
				checked={makeDefault}
				onCheckedChange={(checked) => (makeDefault = checked === true)}
				disabled={!canEdit || busy}
			/>{m.ideate_voice_default()}</label
		>
	{/if}
	<div class="flex flex-wrap items-center gap-3 sm:col-span-2">
		<Button type="submit" disabled={!canEdit || busy || !name.trim()} aria-busy={busy}
			>{profile ? m.common_save() : m.ideate_voice_create()}</Button
		>
	</div>
</form>
