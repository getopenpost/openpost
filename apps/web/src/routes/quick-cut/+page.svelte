<!--
	Opens a saved Quick Cut project in the Video Editor, converting it once.
-->
<script lang="ts">
	import { getAbortSignal } from 'svelte';
	import { auth } from '#lib/stores/auth.ts';
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
	import {
		cloudCreationBlock,
		CloudCreationDenied,
		refreshAfterDenial
	} from '#lib/cloud-creation.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { toUserMessage } from '#lib/errors.ts';
	import WorkspaceGatePanel from '#lib/video-editor/components/workspace-gate-panel.svelte';
	import { createWorkspaceGate } from '#lib/video-editor/gate/workspace-gate.svelte.ts';
	import {
		carryTranscript,
		convertedProjectExists,
		convertedProjectId,
		loadCloudQuickCut,
		loadLocalQuickCut,
		quickCutClips,
		quickCutSeed,
		QuickCutConversionError,
		type LoadedQuickCut
	} from '#lib/video-editor/project/quick-cut-conversion.ts';
	import { createSeededProject } from '#lib/video-editor/project/seed-project.ts';

	const gate = createWorkspaceGate();
	const projectId = $derived(page.url.searchParams.get('project') ?? '');
	const storage = $derived(page.url.searchParams.get('storage') === 'local' ? 'local' : 'cloud');
	const workspaceId = $derived(storage === 'cloud' ? workspaceCtx.currentWorkspace?.id : undefined);
	const ready = $derived(storage === 'cloud' ? Boolean(workspaceId) : gate.state === 'ready');

	let phase = $state<'working' | 'permission' | 'missing' | 'blocked' | 'error'>('working');
	let error = $state('');
	let cloudDenied = $state.raw<CloudCreationDenied>();
	const cloudBlock = $derived(cloudCreationBlock(workspaceCtx.currentWorkspace, cloudDenied));
	let notFound = $state(false);
	let missing = $state<string[]>([]);
	let loaded = $state.raw<LoadedQuickCut | null>(null);
	let canConvert = $state(false);
	let routeSignal: AbortSignal;
	const actorID = $derived($auth.user?.id);

	function editorHref(id: string): string {
		const query = new URLSearchParams();
		if (storage === 'cloud') query.set('storage', 'cloud');
		const back = page.url.searchParams.get('return');
		if (back) query.set('return', back);
		return resolveAppPath(`/video-editor/${id}${query.size > 0 ? `?${query}` : ''}`);
	}

	async function start(signal: AbortSignal): Promise<void> {
		if (signal.aborted) return;
		loaded = null;
		phase = 'working';
		error = '';
		try {
			const exists = await convertedProjectExists(projectId, workspaceId);
			if (signal.aborted) return;
			if (exists) {
				await goto(editorHref(convertedProjectId(projectId)), { replaceState: true });
				return;
			}
			const project =
				storage === 'cloud' && workspaceId
					? await loadCloudQuickCut(workspaceId, projectId)
					: await loadLocalQuickCut(projectId);
			if (signal.aborted) return;
			loaded = project;
			if (project.blocked.length > 0) {
				phase = 'permission';
				return;
			}
			await convert(signal);
		} catch (cause) {
			if (!signal.aborted) fail(cause);
		}
	}

	async function allowAccess(signal: AbortSignal): Promise<void> {
		if (!loaded || phase !== 'permission' || signal.aborted) return;
		phase = 'working';
		for (const handle of loaded.blocked) {
			if (signal.aborted) return;
			// SAFETY: Chromium exposes requestPermission on stored file handles.
			const permissions = handle as FileSystemFileHandle & {
				requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>;
			};
			await permissions.requestPermission?.({ mode: 'read' }).catch(() => 'denied');
		}
		await start(signal);
	}

	async function convert(signal: AbortSignal, allowMissing = false): Promise<void> {
		if (!loaded || signal.aborted || (allowMissing && phase !== 'missing')) return;
		const { document, files } = loaded;
		const seed = quickCutSeed(document, files);
		const used = new Set(quickCutClips(document).map((clip) => clip.sourceId));
		canConvert = seed.sources.length > 0;
		missing = document.sources
			.filter((source) => used.has(source.id) && !files.has(source.id))
			.map((source) => source.name);
		if (missing.length > 0 && (!allowMissing || !canConvert)) {
			phase = 'missing';
			return;
		}
		phase = 'working';
		try {
			if (!canConvert) throw new QuickCutConversionError('unreadable');
			// A seed creates the project before importing its files. Let an in-flight
			// import finish in its original workspace, even if the user leaves.
			const destination = workspaceId;
			const result = await createSeededProject(
				{
					...seed,
					onImported: async (index, media) => {
						const source = document.sources.find((entry) => entry.id === seed.sourceIds[index]);
						// A transcript that fails to carry over can be made again in the editor.
						await carryTranscript(source, media, destination).catch(() => undefined);
					}
				},
				destination
			);
			if (signal.aborted) return;
			await goto(editorHref(result.projectId), { replaceState: true });
		} catch (cause) {
			if (!signal.aborted) fail(cause);
		}
	}

	function fail(cause: unknown): void {
		if (cause instanceof CloudCreationDenied) {
			cloudDenied = cause;
			refreshAfterDenial(cause);
			phase = 'blocked';
			return;
		}
		phase = 'error';
		notFound = cause instanceof QuickCutConversionError && cause.code === 'not-found';
		error =
			cause instanceof QuickCutConversionError
				? cause.code === 'not-found'
					? m.video_editor_convert_not_found()
					: m.video_editor_convert_unreadable()
				: toUserMessage(cause, m.video_editor_convert_failed());
	}

	$effect(() => {
		routeSignal = getAbortSignal();
		loaded = null;
		phase = 'working';
		if (!projectId || !ready) return;
		// Local folders and signed-in people can change without changing the URL.
		if (storage === 'local') void gate.workspaceRevision;
		else void actorID;
		void start(routeSignal);
	});
</script>

<svelte:head>
	<title>{appBranding.title(m.video_editor_title())}</title>
</svelte:head>

<div
	class="video-editor-theme flex min-h-dvh flex-col bg-[var(--video-editor-canvas)] text-[var(--video-editor-text)]"
>
	<header class="border-b border-[var(--video-editor-border)] px-4 py-2">
		<a
			href={resolveAppPath('/video-editor')}
			class="flex min-h-11 w-fit items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)]"
		>
			<Logo class="h-5 w-auto" />
			<span class="min-w-0 text-sm font-semibold wrap-anywhere">{m.video_editor_title()}</span>
		</a>
	</header>
	<main class="flex flex-1 flex-col items-center justify-center px-4 py-10">
		{#if !ready && storage === 'local'}
			<WorkspaceGatePanel {gate} />
		{:else if phase === 'working'}
			<PageLoading label={m.video_editor_convert_working()} />
		{:else}
			<div class="w-full max-w-md space-y-4">
				{#if phase === 'permission'}
					<InlineNotice tone="info" message={m.video_editor_convert_permission()} />
					<div class="flex justify-center">
						<Button multiline class="max-w-full" onclick={() => void allowAccess(routeSignal)}>
							{m.video_editor_convert_allow()}
						</Button>
					</div>
				{:else if phase === 'missing'}
					<InlineNotice
						tone="warning"
						message={m.video_editor_convert_missing({ files: missing.join(', ') })}
					/>
					<div class="flex flex-wrap justify-center gap-2">
						<Button
							multiline
							class="max-w-full"
							variant="outline"
							href={resolveAppPath('/video-editor/new?preset=quick-trim')}
						>
							{m.video_editor_quick_trim_start()}
						</Button>
						{#if canConvert}
							<Button multiline class="max-w-full" onclick={() => void convert(routeSignal, true)}>
								{m.video_editor_convert_anyway()}
							</Button>
						{/if}
					</div>
				{:else if phase === 'blocked'}
					<InlineNotice
						message={cloudBlock === 'access'
							? m.video_editor_cloud_edit_required()
							: m.video_editor_cloud_plan_required()}
					/>
					<div class="flex flex-wrap justify-center gap-2">
						<Button variant="outline" href={resolveAppPath('/video-editor')}>
							{m.video_editor_go_back()}
						</Button>
						{#if cloudBlock === 'plan' && workspaceCtx.currentWorkspace?.organization_role !== 'member'}
							<Button
								href={resolveAppPath(
									`/checkout?redirect=${encodeURIComponent(`${page.url.pathname}${page.url.search}`)}`
								)}
							>
								{m.settings_choose_plan()}
							</Button>
						{/if}
					</div>
				{:else}
					<InlineNotice tone="error" message={error} />
					<div class="flex flex-wrap justify-center gap-2">
						<Button
							variant={notFound ? 'default' : 'outline'}
							href={resolveAppPath('/video-editor')}
						>
							{m.video_editor_go_back()}
						</Button>
						{#if !notFound}
							<Button multiline class="max-w-full" onclick={() => void start(routeSignal)}>
								{m.common_retry()}
							</Button>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</main>
</div>
