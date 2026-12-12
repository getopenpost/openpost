<!--
	Saves one writer edit to one voice, after they choose "Remember this edit".
	It renders inline in the editor column: review the before and after, add an
	optional lesson, then save. The save is revision guarded; if the voice
	changed elsewhere, it reloads the latest version and asks to save again.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import {
		voiceProfileQueryKeys,
		voiceProfilesQueryOptions,
		type VoiceProfile
	} from '@openpost/query-catalog';
	import { client } from '#lib/api/client.ts';
	import {
		captureQueryMutationSession,
		settleQueryMutationSession
	} from '#lib/query/authorization-boundary.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import { showToast } from '#lib/toast.ts';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';

	const MAX_CORRECTIONS = 20;
	const MAX_TEXT = 3000;
	const MAX_LESSON = 600;

	let {
		workspaceId,
		profile,
		original,
		preferred,
		onDone
	}: {
		workspaceId: string;
		profile: VoiceProfile;
		original: string;
		preferred: string;
		onDone: (saved: boolean) => void;
	} = $props();

	/** The voice version this edit is added to. Replaced by the latest one after a conflict. */
	let base = $state(untrack(() => profile));
	let before = $state(untrack(() => original.trim()));
	let after = $state(untrack(() => preferred.trim()));
	let lesson = $state('');
	let busy = $state(false);
	let error = $state('');
	let conflict = $state(false);

	const count = (value: string) => Array.from(value.trim()).length;
	const tooLong = $derived(count(before) > MAX_TEXT || count(after) > MAX_TEXT);
	const unchanged = $derived(before.trim() === after.trim());
	const full = $derived((base.definition.corrections?.length ?? 0) >= MAX_CORRECTIONS);
	const canSave = $derived(
		!busy && before.trim() !== '' && after.trim() !== '' && !tooLong && !unchanged
	);

	async function reloadLatest(workspace: string) {
		const latest = await queryClient.fetchQuery({
			...voiceProfilesQueryOptions(voiceProfileQueryAPI, workspace),
			staleTime: 0
		});
		return latest.find((candidate) => candidate.id === base.id);
	}

	async function save() {
		if (!canSave) return;
		const workspace = workspaceId;
		const session = captureQueryMutationSession();
		const current = base;
		busy = true;
		error = '';
		const correction = { original: before.trim(), preferred: after.trim(), lesson: lesson.trim() };
		// Newest edits teach the most; past the limit, the oldest one makes room.
		const corrections = [...(current.definition.corrections ?? []), correction].slice(
			-MAX_CORRECTIONS
		);
		try {
			const result = await client.PUT('/voice-profiles/{id}', {
				params: { path: { id: current.id } },
				body: {
					workspace_id: workspace,
					expected_revision: current.revision,
					name: current.name,
					definition: { ...current.definition, corrections }
				}
			});
			if (
				!settleQueryMutationSession(session, result.response) ||
				workspace !== workspaceCtx.currentWorkspace?.id
			)
				return;
			if (result.response.status === 409) {
				const latest = await reloadLatest(workspace);
				if (workspace !== workspaceId) return;
				if (!latest) throw { status: 404 };
				base = latest;
				conflict = true;
				return;
			}
			if (result.error || !result.data) {
				throw { detail: result.error?.detail, status: result.response.status };
			}
			const saved = result.data;
			queryClient.setQueryData<VoiceProfile[]>(voiceProfileQueryKeys.list(workspace), (list) =>
				list?.map((candidate) => (candidate.id === saved.id ? saved : candidate))
			);
			await queryClient.invalidateQueries({ queryKey: voiceProfileQueryKeys.list(workspace) });
			if (workspace !== workspaceId) return;
			showToast(m.create_voice_edit_saved({ voice: saved.name }), 'success');
			onDone(true);
		} catch (cause) {
			if (workspace === workspaceId) error = toUserMessage(cause, m.ideate_voice_save_failed());
		} finally {
			if (workspace === workspaceId) busy = false;
		}
	}
	let container: HTMLFormElement;
</script>

<svelte:window
	onkeydown={(event) => {
		if (
			event.target instanceof Node &&
			container.contains(event.target) &&
			event.key === 'Escape' &&
			!busy
		) {
			event.preventDefault();
			onDone(false);
		}
	}}
/>

<form
	class="grid min-w-0 gap-3 rounded-xl border bg-card p-3 text-card-foreground shadow-xs sm:p-4"
	aria-labelledby="remember-edit-heading"
	data-testid="remember-edit"
	onsubmit={(event) => {
		event.preventDefault();
		void save();
	}}
	bind:this={container}
>
	<header class="flex min-w-0 items-start gap-2">
		<ThemeIcon role="user" class="mt-0.5 size-4 shrink-0 text-muted-foreground" />
		<div class="grid min-w-0 gap-0.5">
			<h3 id="remember-edit-heading" class="text-sm font-medium">
				{m.create_voice_remember_heading()}
			</h3>
			<p class="text-xs text-muted-foreground">
				{m.create_voice_remember_scope()}
				<bdi class="font-medium text-foreground">{base.name}</bdi>
			</p>
		</div>
	</header>

	<div class="@container grid min-w-0 gap-2">
		<div class="grid min-w-0 gap-2 @md:grid-cols-2">
			<label class="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground"
				>{m.voice_original()}
				<Textarea
					bind:value={before}
					rows={3}
					dir="auto"
					required
					disabled={busy}
					class="min-h-0 text-sm text-muted-foreground line-through decoration-muted-foreground/40"
				/>
			</label>
			<label class="grid min-w-0 gap-1 text-xs font-medium text-muted-foreground"
				>{m.voice_preferred()}
				<Textarea
					bind:value={after}
					rows={3}
					dir="auto"
					required
					disabled={busy}
					class="min-h-0 text-sm"
				/>
			</label>
		</div>
		<Input
			bind:value={lesson}
			maxlength={MAX_LESSON}
			aria-label={m.voice_lesson()}
			placeholder={m.create_voice_lesson_placeholder()}
			disabled={busy}
		/>
	</div>

	{#if tooLong}
		<InlineNotice tone="error" message={m.create_voice_edit_too_long()} />
	{:else if unchanged}
		<p class="text-xs text-muted-foreground">{m.create_voice_edit_unchanged()}</p>
	{/if}
	{#if conflict}
		<InlineNotice tone="warning" message={m.create_voice_edit_conflict()} />
	{/if}
	{#if full}
		<p class="text-xs text-muted-foreground">{m.create_voice_edit_full()}</p>
	{/if}
	{#if error}<InlineNotice tone="error" message={error} />{/if}

	<div class="flex flex-wrap items-center justify-end gap-2">
		<Button type="button" variant="ghost" size="sm" disabled={busy} onclick={() => onDone(false)}>
			{m.common_cancel()}
		</Button>
		<Button type="submit" size="sm" disabled={!canSave} aria-busy={busy}>
			{m.create_voice_remember_save()}
		</Button>
	</div>
</form>
