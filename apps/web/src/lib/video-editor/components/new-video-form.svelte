<script lang="ts">
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { Button } from '@openpost/ui/components/button';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import { Input } from '@openpost/ui/components/input';
	import { getLocaleTag } from '#lib/i18n.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { cloudCreationBlock, CloudCreationDenied } from '#lib/cloud-creation.ts';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { toUserMessage } from '#lib/errors.ts';
	import {
		createWorkspaceGate,
		type WorkspaceGate
	} from '#lib/video-editor/gate/workspace-gate.svelte.ts';
	import { MAX_PROJECT_NAME_LENGTH } from '#lib/video-editor/project/project-details.ts';
	import { formatShortDate, type ProjectStorage } from '#lib/video-editor/project/project-list.ts';
	import {
		createVideoProjectOnce,
		rememberedNewVideoStorage,
		rememberNewVideoStorage
	} from '#lib/video-editor/project/project-operations.ts';
	import {
		DEFAULT_PROJECT_CREATION_SETTINGS,
		isValidProjectCreationSettings,
		type ProjectCreationSettings
	} from '#lib/video-editor/project/project-presets.ts';
	import { onMount, untrack } from 'svelte';
	import ProjectFormatPicker from './project-format-picker.svelte';
	import WorkspaceGatePanel from './workspace-gate-panel.svelte';

	let {
		initialFormat,
		denied,
		gate,
		navigate,
		oncancel,
		oncreated
	}: {
		initialFormat: ProjectCreationSettings | 'custom' | null;
		denied?: CloudCreationDenied;
		gate?: WorkspaceGate;
		navigate: boolean;
		oncancel: () => void;
		oncreated: (projectId: string, storage: ProjectStorage) => Promise<void>;
	} = $props();

	const id = $props.id();
	const createVideoProject = createVideoProjectOnce();
	const localGate = untrack(() => gate) ?? createWorkspaceGate();
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');

	let name = $state(
		m.video_editor_new_video_default_name({ date: formatShortDate(new Date(), getLocaleTag()) })
	);
	const startFormat = untrack(() => initialFormat);
	let format = $state<ProjectCreationSettings>({
		...(startFormat && startFormat !== 'custom' ? startFormat : DEFAULT_PROJECT_CREATION_SETTINGS)
	});
	let chosenStorage = $state<ProjectStorage>(rememberedNewVideoStorage());
	let creating = $state(false);
	let error = $state('');
	let nameInput = $state<HTMLInputElement | null>(null);

	let rejected = $state.raw(untrack(() => denied));
	const blocked = $derived(cloudCreationBlock(workspaceCtx.currentWorkspace, rejected));
	const storage = $derived<ProjectStorage>(workspaceId && !blocked ? chosenStorage : 'local');
	const folderReady = $derived(storage === 'cloud' || localGate.state === 'ready');
	const canCreate = $derived(
		!creating && folderReady && name.trim().length > 0 && isValidProjectCreationSettings(format)
	);

	function chooseStorage(next: ProjectStorage): void {
		chosenStorage = next;
		error = '';
		rememberNewVideoStorage(next);
	}

	let checkingPlan = false;
	async function refreshPlan() {
		if (!checkingPlan || creating || blocked !== 'plan') return;
		checkingPlan = false;
		const id = workspaceId;
		try {
			await workspaceCtx.loadWorkspaces(id);
			if (id === workspaceId) rejected = undefined;
		} catch (cause) {
			error = toUserMessage(cause, m.workspace_load_failed());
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
			if (cause instanceof CloudCreationDenied) {
				rejected = cause;
				return;
			}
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

<svelte:window onfocus={refreshPlan} />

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
			<RadioGroup.Root
				value={storage}
				onValueChange={(value) => chooseStorage(value === 'local' ? 'local' : 'cloud')}
				class="grid gap-2 min-[440px]:grid-cols-2"
			>
				{#each [{ value: 'cloud', label: m.common_openpost_cloud() }, { value: 'local', label: m.common_this_device() }] as option (option.value)}
					<label
						class="flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 text-sm has-disabled:cursor-default has-disabled:text-muted-foreground has-data-[state=checked]:border-[var(--video-editor-focus)] has-data-[state=checked]:bg-[var(--video-editor-control-hover)] [@media(pointer:coarse)]:min-h-11"
					>
						<RadioGroup.Item
							value={option.value}
							disabled={option.value === 'cloud' && !!blocked}
							aria-label={option.label}
						/>
						{option.label}
					</label>
				{/each}
			</RadioGroup.Root>
			{#if blocked}
				{@const canChoosePlan =
					blocked === 'plan' && workspaceCtx.currentWorkspace?.organization_role !== 'member'}
				{#snippet choosePlan()}
					<Button
						size="sm"
						class="pointer-coarse:min-h-11"
						variant="outline"
						href={resolveAppPath('/checkout?redirect=%2Fvideo-editor')}
						target="_blank"
						rel="noopener noreferrer"
						onclick={() => (checkingPlan = true)}>{m.settings_choose_plan()}</Button
					>
				{/snippet}
				<InlineNotice
					size="compact"
					message={blocked === 'plan'
						? m.video_editor_cloud_plan_required()
						: m.video_editor_cloud_edit_required()}
					actions={canChoosePlan ? choosePlan : undefined}
				/>
			{/if}
		</fieldset>
	{/if}

	{#if storage === 'local' && localGate.state !== 'ready'}
		<WorkspaceGatePanel gate={localGate} variant="inline" />
	{/if}

	{#if error}<InlineNotice tone="error">{error}</InlineNotice>{/if}

	<Dialog.Footer>
		<Button type="button" variant="outline" disabled={creating} onclick={oncancel}>
			{m.common_cancel()}
		</Button>
		<Button type="submit" disabled={!canCreate} aria-busy={creating}>
			{#if creating}<ProtectedIcon
					icon="loading"
					class="size-4 animate-spin motion-reduce:animate-none"
				/>{/if}
			{m.common_create()}
		</Button>
	</Dialog.Footer>
</form>
