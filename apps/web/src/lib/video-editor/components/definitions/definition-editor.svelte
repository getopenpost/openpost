<!--
	Create or edit one transition or effect. The preview compiles what is
	written after a short pause; Save stores a new version, and clips keep the
	one they use until they are updated.
-->
<script lang="ts">
	import { untrack } from 'svelte';
	import { m } from '#lib/paraglide/messages.js';
	import { toUserMessage } from '#lib/errors.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Input } from '@openpost/ui/components/input';
	import { Textarea } from '@openpost/ui/components/textarea';
	import {
		NumberControl,
		SegmentedRow,
		SelectRow,
		SwitchRow
	} from '#lib/components/editor-density/index.ts';
	import {
		BULLET,
		CIRCLE_LOGO,
		EFFECT_START,
		FILM_BURN
	} from '#lib/video-editor/definitions/examples.ts';
	import { readsOnlyItsPixel } from '#lib/video-editor/definitions/glsl-check.ts';
	import {
		admitDefinition,
		definitionFromDraft,
		draftWithSettings,
		saveDefinition,
		type DefinitionDraft
	} from '#lib/video-editor/definitions/store.svelte.ts';
	import type {
		CustomDefinition,
		DefinitionParameter,
		DefinitionProblem
	} from '#lib/video-editor/definitions/types.ts';
	import { mediaPool } from '#lib/video-editor/media/pool.svelte.ts';
	import DefinitionPreview from './definition-preview.svelte';
	import ParameterFields from './parameter-fields.svelte';
	import ShapeFields from './shape-fields.svelte';

	let {
		open = $bindable(false),
		kind,
		start,
		editing,
		onclosed,
		onsaved
	}: {
		open?: boolean;
		kind: 'transition' | 'effect';
		/** What to begin with: the version being edited, a copy, or unfinished work. */
		start?: DefinitionDraft;
		/** Family that gets a new version; a new one is made without it. */
		editing?: string;
		/** Hands back unfinished work, so closing by accident loses nothing. */
		onclosed: (unfinished: DefinitionDraft) => void;
		onsaved: (definition: CustomDefinition) => void;
	} = $props();

	const EXAMPLES = {
		circle: { label: m.video_editor_definition_example_circle, draft: CIRCLE_LOGO },
		bullet: { label: m.video_editor_definition_example_bullet, draft: BULLET },
		burn: { label: m.video_editor_definition_example_burn, draft: FILM_BURN }
	};
	const PREVIEW_ID = 'create-preview';

	let draft = $state.raw<DefinitionDraft>(
		untrack(() => start ?? { ...(kind === 'effect' ? EFFECT_START : CIRCLE_LOGO), name: '' })
	);
	let example = $state<string | null>(untrack(() => (start ? null : 'circle')));
	let problems = $state.raw<DefinitionProblem[]>([]);
	let reference = $state<string | null>(null);
	let revision = $state(0);
	let saving = $state(false);
	let saved = false;

	const ready = $derived.by((): DefinitionDraft => {
		const next = draftWithSettings(draft);
		return next.kind === 'shader-effect'
			? { ...next, perPixel: readsOnlyItsPixel(next.source) }
			: next;
	});
	const sounds = $derived(mediaPool.mediaList.filter((media) => media.tags.includes('audio')));

	$effect(() => {
		const wanted = { ...ready, name: ready.name.trim() || m.compose_preview() };
		let stale = false;
		const timer = setTimeout(async () => {
			const result = await admitDefinition({
				...definitionFromDraft(wanted, PREVIEW_ID),
				createdAt: 0
			});
			if (stale) return;
			problems = result.ok ? [] : result.problems;
			if (!result.ok) return;
			reference = result.reference;
			revision += 1;
		}, 250);
		return () => {
			stale = true;
			clearTimeout(timer);
		};
	});

	function begin(id: string): void {
		// SAFETY: the picker and the kind switch only offer keys of EXAMPLES.
		const found = EXAMPLES[id as keyof typeof EXAMPLES];
		example = id;
		draft = { ...found.draft, name: draft.name };
	}

	function changeParameter(changed: DefinitionParameter): void {
		if (ready.kind === 'shape-transition') return;
		draft = {
			...ready,
			parameters: ready.parameters.map((entry) => (entry.name === changed.name ? changed : entry))
		};
	}

	function fail(cause: unknown): void {
		problems = [{ message: toUserMessage(cause, m.video_editor_definition_error_picture()) }];
	}

	async function chooseSound(id: string): Promise<void> {
		if (!id) {
			draft = { ...draft, sound: undefined };
			return;
		}
		const { definitionSound } = await import('#lib/video-editor/definitions/media.ts');
		draft = { ...draft, sound: definitionSound(id) };
	}

	async function save(event: SubmitEvent): Promise<void> {
		event.preventDefault();
		if (saving || !draft.name.trim()) return;
		saving = true;
		try {
			const result = await saveDefinition({ ...ready, name: ready.name.trim() }, editing);
			problems = result.ok ? [] : result.problems;
			if (!result.ok) return;
			saved = true;
			open = false;
			onsaved(result.definition);
		} catch (cause) {
			fail(cause);
		} finally {
			saving = false;
		}
	}
</script>

<Dialog.Root
	bind:open
	onOpenChange={(next: boolean) => {
		if (!next && !saved) onclosed(draft);
	}}
>
	<Dialog.Content class="max-h-[92dvh] overflow-y-auto pb-0 sm:max-w-3xl">
		<Dialog.Header>
			<Dialog.Title>
				{editing
					? draft.name
					: kind === 'effect'
						? m.video_editor_definition_create_effect()
						: m.video_editor_definition_create_transition()}
			</Dialog.Title>
		</Dialog.Header>
		<form class="grid min-w-0 gap-4 bg-inherit md:grid-cols-2" onsubmit={save}>
			<div class="flex min-w-0 flex-col gap-3 md:sticky md:top-0 md:self-start">
				<DefinitionPreview {reference} {revision} isEffect={kind === 'effect'} />
				{#if problems.length > 0}
					<ul class="flex flex-col gap-1 text-xs text-destructive" role="alert">
						{#each problems as { line, message }, index (index)}
							<li>{line ? m.video_editor_definition_line({ line, message }) : message}</li>
						{/each}
					</ul>
				{/if}
			</div>
			<div class="flex min-w-0 flex-col gap-3">
				<Input
					value={draft.name}
					maxlength={120}
					placeholder={m.media_sort_name()}
					aria-label={m.media_sort_name()}
					oninput={(event) => (draft = { ...draft, name: event.currentTarget.value })}
				/>
				{#if kind === 'transition' && !editing}
					<div class="flex flex-col gap-1">
						<SegmentedRow
							label={m.video_editor_definition_made_with()}
							value={draft.kind}
							options={[
								{ value: 'shape-transition', label: m.image_editor_shape_kind() },
								{ value: 'shader-transition', label: m.accounts_code() }
							]}
							onchange={(next) => begin(next === 'shape-transition' ? 'circle' : 'burn')}
						/>
						<SelectRow
							label={m.video_editor_definition_start_from()}
							value={example}
							options={Object.entries(EXAMPLES).map(([value, { label }]) => ({
								value,
								label: label()
							}))}
							onchange={begin}
						/>
					</div>
				{/if}
				{#if draft.kind === 'shape-transition'}
					<ShapeFields {draft} onchange={(next) => (draft = next)} onfailure={fail} />
				{:else}
					{@const code = draft}
					<Textarea
						class="field-sizing-fixed h-56 resize-y font-mono text-xs whitespace-pre md:text-xs"
						dir="ltr"
						spellcheck={false}
						autocapitalize="off"
						autocomplete="off"
						aria-label={m.accounts_code()}
						aria-invalid={problems.length > 0 ? true : undefined}
						value={code.source}
						oninput={(event) => (draft = { ...code, source: event.currentTarget.value })}
					/>
					{#if ready.kind !== 'shape-transition' && ready.parameters.length > 0}
						<div class="flex flex-col gap-1">
							<ParameterFields parameters={ready.parameters} onchange={changeParameter} />
						</div>
					{/if}
				{/if}
				{#if kind === 'transition' && (sounds.length > 0 || draft.sound)}
					<div class="flex flex-col gap-1 border-t border-border pt-2">
						<SelectRow
							label={m.video_editor_definition_sound()}
							value={draft.sound?.mediaId ?? ''}
							options={[
								{ value: '', label: m.common_none() },
								...sounds.map((media) => ({ value: media.id, label: media.fileName }))
							]}
							onchange={(id) => void chooseSound(id).catch(fail)}
						/>
						{#if draft.sound}
							{@const sound = draft.sound}
							<NumberControl
								label={m.video_editor_definition_sound_lead()}
								value={sound.leadSeconds}
								defaultValue={0}
								min={0}
								max={10}
								step={0.05}
								unit="s"
								oncommit={(leadSeconds) => (draft = { ...draft, sound: { ...sound, leadSeconds } })}
							/>
							<NumberControl
								label={m.video_editor_clip_volume()}
								value={sound.volume * 100}
								defaultValue={100}
								min={0}
								max={200}
								step={1}
								unit="%"
								oncommit={(value) =>
									(draft = { ...draft, sound: { ...sound, volume: value / 100 } })}
							/>
						{/if}
					</div>
				{/if}
			</div>
			<Dialog.Footer class="sticky bottom-0 z-10 bg-inherit py-4 md:col-span-2">
				<Button type="button" variant="outline" onclick={() => (open = false)}>
					{m.common_cancel()}
				</Button>
				<Button type="submit" disabled={saving || problems.length > 0 || !draft.name.trim()}>
					{m.common_save()}
				</Button>
			</Dialog.Footer>
		</form>
	</Dialog.Content>
</Dialog.Root>
