<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '$lib/app-path';
	import InlineNotice from '$lib/components/inline-notice.svelte';
	import { Button } from '$lib/components/ui/button';
	import { Input } from '$lib/components/ui/input';
	import { getLocaleTag } from '$lib/i18n';
	import { m } from '$lib/paraglide/messages';
	import { workspaceCtx } from '$lib/stores/workspace.svelte';
	import { ProtectedIcon } from '$lib/themes/icons';
	import { toUserMessage } from '$lib/video-editor/errors';
	import {
		createWorkspaceGate,
		type WorkspaceGate
	} from '$lib/video-editor/gate/workspace-gate.svelte';
	import { MAX_PROJECT_NAME_LENGTH } from '$lib/video-editor/project/project-details';
	import { formatShortDate, type ProjectStorage } from '$lib/video-editor/project/project-list';
	import { createVideoProject } from '$lib/video-editor/project/project-operations';
	import {
		DEFAULT_PROJECT_CREATION_SETTINGS,
		isValidProjectCreationSettings,
		type ProjectCreationSettings
	} from '$lib/video-editor/project/project-presets';
	import { onMount, untrack } from 'svelte';
	import ProjectFormatPicker from './project-format-picker.svelte';
	import WorkspaceGatePanel from './workspace-gate-panel.svelte';

	let {
		initialFormat,
		gate,
		navigate,
		oncancel,
		oncreated
	}: {
		initialFormat: ProjectCreationSettings | 'custom' | null;
		gate?: WorkspaceGate;
		navigate: boolean;
		oncancel: () => void;
		oncreated: (projectId: string, storage: ProjectStorage) => Promise<void>;
	} = $props();

	const STORAGE_KEY = 'openpost:video-editor:new-video-storage';
	const id = $props.id();
	const localGate = untrack(() => gate) ?? createWorkspaceGate();
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	function rememberedStorage(): ProjectStorage {
		try {
			return localStorage.getItem(STORAGE_KEY) === 'local' ? 'local' : 'cloud';
		} catch {
			return 'cloud';
		}
	}

	let name = $state(
		m.video_editor_new_video_default_name({ date: formatShortDate(new Date(), getLocaleTag()) })
	);
	const startFormat = untrack(() => initialFormat);
	let format = $state<ProjectCreationSettings>({
		...(startFormat && startFormat !== 'custom' ? startFormat : DEFAULT_PROJECT_CREATION_SETTINGS)
	});
	let chosenStorage = $state<ProjectStorage>(rememberedStorage());
	let creating = $state(false);
	let error = $state('');
	let nameInput = $state<HTMLInputElement | null>(null);

	const storage = $derived<ProjectStorage>(workspaceId ? chosenStorage : 'local');
	const folderReady = $derived(storage === 'cloud' || localGate.state === 'ready');
	const canCreate = $derived(
		!creating && folderReady && name.trim().length > 0 && isValidProjectCreationSettings(format)
	);

	function chooseStorage(next: ProjectStorage): void {
		chosenStorage = next;
		error = '';
		try {
			localStorage.setItem(STORAGE_KEY, next);
		} catch {
			// Remembering the choice is a convenience; private windows may block storage.
		}
	}

	async function create(): Promise<void> {
		if (!canCreate) return;
		creating = true;
		error = '';
		try {
			const projectId = await createVideoProject({
				name,
				settings: format,
				storage,
				workspaceId
			});
			if (navigate) {
				await goto(
					resolveAppPath(
						storage === 'cloud'
							? `/video-editor/${projectId}?storage=cloud`
							: `/video-editor/${projectId}`
					)
				);
			}
			await oncreated(projectId, storage);
		} catch (cause) {
			error = toUserMessage(
				cause,
				storage === 'cloud' ? m.video_editor_cloud_create_failed() : m.video_editor_create_failed()
			);
		} finally {
			creating = false;
		}
	}

	onMount(() => {
		nameInput?.select();
	});
</script>

<form
	class="grid gap-5"
	onsubmit={(event) => {
		event.preventDefault();
		void create();
	}}
>
	<div class="grid gap-1.5">
		<label for={`${id}-name`} class="text-sm font-medium">{m.video_editor_project_name()}</label>
		<Input
			id={`${id}-name`}
			bind:ref={nameInput}
			bind:value={name}
			maxlength={MAX_PROJECT_NAME_LENGTH}
			required
			dir="auto"
		/>
	</div>

	<fieldset class="grid gap-2">
		<legend class="mb-2 text-sm font-medium">{m.video_editor_format()}</legend>
		<ProjectFormatPicker bind:value={format} initialCustom={startFormat === 'custom'} />
	</fieldset>

	{#if workspaceId}
		<fieldset class="grid gap-2">
			<legend class="mb-2 text-sm font-medium">{m.video_editor_new_video_save_to()}</legend>
			<div class="grid grid-cols-2 gap-2">
				{#each [{ value: 'cloud', label: m.video_editor_storage_cloud() }, { value: 'local', label: m.video_editor_storage_device() }] as option (option.value)}
					<label
						class="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm has-[:checked]:border-[var(--video-editor-focus)] has-[:checked]:bg-[var(--video-editor-control-hover)] has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-[var(--video-editor-focus)] [@media(pointer:coarse)]:min-h-11"
					>
						<input
							type="radio"
							name={`${id}-storage`}
							value={option.value}
							checked={storage === option.value}
							class="accent-primary"
							onchange={() => chooseStorage(option.value === 'local' ? 'local' : 'cloud')}
						/>
						{option.label}
					</label>
				{/each}
			</div>
		</fieldset>
	{/if}

	{#if storage === 'local' && localGate.state !== 'ready'}
		<WorkspaceGatePanel gate={localGate} variant="inline" />
	{/if}

	{#if error}<InlineNotice tone="error">{error}</InlineNotice>{/if}

	<div class="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
		<Button type="button" variant="ghost" disabled={creating} onclick={oncancel}>
			{m.common_cancel()}
		</Button>
		<Button type="submit" disabled={!canCreate} aria-busy={creating}>
			{#if creating}<ProtectedIcon
					icon="loading"
					class="size-4 animate-spin motion-reduce:animate-none"
				/>{/if}
			{m.video_editor_project_create()}
		</Button>
	</div>
</form>
