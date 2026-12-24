<script lang="ts" module>
	import type { ProjectStorage } from '#lib/video-editor/project/project-list.ts';

	/**
	 * Which project the dialog edits:
	 * - `stored`: a saved project by id, from the start page (any storage).
	 * - `open`: the project open in the editor. Changes go to the live project:
	 *   the name through `editorSession.renameProject`, the canvas and background
	 *   of the active sequence through `updateActiveCanvas` (the inspector's
	 *   code path, one undoable command). The frame rate of an open project
	 *   stays as it is.
	 */
	export type ProjectSettingsTarget =
		| { kind: 'stored'; projectId: string; storage: ProjectStorage; workspaceId: string }
		| { kind: 'open' };
</script>

<script lang="ts">
	import ColorPicker from '@openpost/ui/components/color-picker';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import { Input } from '@openpost/ui/components/input';
	import { m } from '#lib/paraglide/messages.js';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { editorSession } from '#lib/video-editor/editor.svelte.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import {
		activeCanvas,
		DEFAULT_CANVAS_BACKGROUND,
		updateActiveCanvas
	} from '#lib/video-editor/project/active-canvas.ts';
	import { MAX_PROJECT_NAME_LENGTH } from '#lib/video-editor/project/project-details.ts';
	import {
		readStoredProject,
		saveStoredProjectSettings
	} from '#lib/video-editor/project/project-operations.ts';
	import type { ProjectCreationSettings } from '#lib/video-editor/project/project-presets.ts';
	import { onMount, untrack } from 'svelte';
	import ProjectFormatPicker from './project-format-picker.svelte';

	let {
		target,
		oncancel,
		onsaved
	}: {
		target: ProjectSettingsTarget;
		oncancel: () => void;
		onsaved: () => Promise<void>;
	} = $props();

	interface Settings {
		name: string;
		format: ProjectCreationSettings;
		backgroundColor: string;
	}

	const id = $props.id();
	const live = untrack(() => target.kind === 'open');
	let initial = $state.raw<Settings | null>(null);
	let name = $state('');
	let format = $state<ProjectCreationSettings>({ width: 1920, height: 1080, fps: 30 });
	let backgroundColor = $state(DEFAULT_CANVAS_BACKGROUND);
	let minimum = $state({ width: 320, height: 240 });
	let loadError = $state('');
	let saveError = $state('');
	let saving = $state(false);

	const changed = $derived(
		initial !== null &&
			(name.trim() !== initial.name ||
				format.width !== initial.format.width ||
				format.height !== initial.format.height ||
				format.fps !== initial.format.fps ||
				backgroundColor.toLowerCase() !== initial.backgroundColor.toLowerCase())
	);

	function fill(settings: Settings): void {
		initial = settings;
		name = settings.name;
		format = { ...settings.format };
		backgroundColor = settings.backgroundColor;
	}

	onMount(() => {
		if (target.kind === 'open') {
			const canvas = activeCanvas();
			minimum = { width: canvas.minimumWidth, height: canvas.minimumHeight };
			fill({
				name: editorSession.project?.name ?? '',
				format: { width: canvas.width, height: canvas.height, fps: canvas.fps },
				backgroundColor: canvas.backgroundColor ?? DEFAULT_CANVAS_BACKGROUND
			});
			return;
		}
		let cancelled = false;
		readStoredProject(target).then(
			(project) => {
				if (cancelled) return;
				fill({
					name: project.name,
					format: {
						width: project.metadata.width,
						height: project.metadata.height,
						fps: project.metadata.fps
					},
					backgroundColor: project.metadata.backgroundColor ?? DEFAULT_CANVAS_BACKGROUND
				});
			},
			(error) => {
				if (!cancelled) loadError = toUserMessage(error, m.video_editor_project_update_failed());
			}
		);
		return () => {
			cancelled = true;
		};
	});

	function applyLive(): boolean {
		if (!initial) return false;
		let applied = false;
		const trimmed = name.trim();
		if (trimmed !== initial.name) {
			editorSession.renameProject(trimmed);
			applied = true;
		}
		const canvasChanged =
			format.width !== initial.format.width || format.height !== initial.format.height;
		const backgroundChanged =
			backgroundColor.toLowerCase() !== initial.backgroundColor.toLowerCase();
		if (canvasChanged || backgroundChanged) {
			const ok = updateActiveCanvas({
				...(canvasChanged && { width: format.width, height: format.height }),
				...(backgroundChanged && { backgroundColor })
			});
			applied ||= ok;
		}
		return applied;
	}

	async function save(): Promise<void> {
		if (!changed || saving || !initial || !name.trim()) return;
		saveError = '';
		if (target.kind === 'open') {
			if (applyLive()) await onsaved();
			else oncancel();
			return;
		}
		saving = true;
		try {
			await saveStoredProjectSettings(target, {
				name,
				...format,
				backgroundColor
			});
			await onsaved();
		} catch (error) {
			saveError = toUserMessage(error, m.video_editor_project_update_failed());
		} finally {
			saving = false;
		}
	}
</script>

{#if loadError}
	<InlineNotice tone="error">{loadError}</InlineNotice>
{:else if !initial}
	<PageLoading label={m.editors_loading()} />
{:else}
	<form
		class="grid gap-5"
		onsubmit={(event) => {
			event.preventDefault();
			void save();
		}}
	>
		<div class="grid gap-1.5">
			<label for={`${id}-name`} class="text-sm font-medium">{m.video_editor_project_name()}</label>
			<Input
				id={`${id}-name`}
				bind:value={name}
				maxlength={MAX_PROJECT_NAME_LENGTH}
				required
				dir="auto"
			/>
		</div>

		<fieldset class="grid gap-2">
			<legend class="mb-2 text-sm font-medium">{m.video_editor_format()}</legend>
			<ProjectFormatPicker
				bind:value={format}
				showFps={!live}
				minimumWidth={minimum.width}
				minimumHeight={minimum.height}
			/>
			{#if !live && format.fps !== initial.format.fps}
				<p class="text-xs text-[var(--video-editor-muted)]">
					{m.video_editor_project_edit_timing_hint()}
				</p>
			{/if}
		</fieldset>

		<div class="flex items-center justify-between gap-3">
			<span class="text-sm font-medium">{m.common_background()}</span>
			<ColorPicker
				label={m.common_background_color()}
				value={backgroundColor}
				variant="swatch"
				live={false}
				onChange={(value: string) => (backgroundColor = value)}
			/>
		</div>

		{#if saveError}<InlineNotice tone="error">{saveError}</InlineNotice>{/if}

		<Dialog.Footer>
			<Button type="button" variant="outline" disabled={saving} onclick={oncancel}>
				{m.common_cancel()}
			</Button>
			<Button type="submit" disabled={!changed || saving || !name.trim()} aria-busy={saving}>
				{#if saving}<ProtectedIcon
						icon="loading"
						class="size-4 animate-spin motion-reduce:animate-none"
					/>{/if}
				{m.common_save_changes()}
			</Button>
		</Dialog.Footer>
	</form>
{/if}
