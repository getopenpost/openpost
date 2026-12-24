<!--
	Opens a saved Quick Cut project in the Video Editor, converting it once.
-->
<script lang="ts">
	import { goto } from '$app/navigation';
	import { page } from '$app/state';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import Logo from '#lib/components/Logo.svelte';
	import PageLoading from '#lib/components/page-loading.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { m } from '#lib/paraglide/messages.js';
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

	let phase = $state<'working' | 'permission' | 'missing' | 'error'>('working');
	let error = $state('');
	let notFound = $state(false);
	let missing = $state<string[]>([]);
	let loaded = $state.raw<LoadedQuickCut | null>(null);
	let attempted = '';

	function editorHref(id: string): string {
		const query = new URLSearchParams();
		if (storage === 'cloud') query.set('storage', 'cloud');
		const back = page.url.searchParams.get('return');
		if (back) query.set('return', back);
		return resolveAppPath(`/video-editor/${id}${query.size > 0 ? `?${query}` : ''}`);
	}

	async function start(): Promise<void> {
		phase = 'working';
		error = '';
		try {
			if (await convertedProjectExists(projectId, workspaceId)) {
				await goto(editorHref(convertedProjectId(projectId)), { replaceState: true });
				return;
			}
			loaded =
				storage === 'cloud' && workspaceId
					? await loadCloudQuickCut(workspaceId, projectId)
					: await loadLocalQuickCut(projectId);
			if (loaded.blocked.length > 0) {
				phase = 'permission';
				return;
			}
			await convert(false);
		} catch (cause) {
			fail(cause);
		}
	}

	async function allowAccess(): Promise<void> {
		if (!loaded) return;
		for (const handle of loaded.blocked) {
			// SAFETY: Chromium exposes requestPermission on stored file handles.
			const permissions = handle as FileSystemFileHandle & {
				requestPermission?: (options: { mode: 'read' }) => Promise<PermissionState>;
			};
			await permissions.requestPermission?.({ mode: 'read' }).catch(() => 'denied');
		}
		await start();
	}

	async function convert(allowMissing: boolean): Promise<void> {
		if (!loaded) return;
		const { document, files } = loaded;
		const seed = quickCutSeed(document, files);
		const used = new Set(document.segments.map((segment) => segment.sourceId));
		missing = document.sources
			.filter((source) => used.has(source.id) && !files.has(source.id))
			.map((source) => source.name);
		if (missing.length > 0 && (!allowMissing || seed.sources.length === 0)) {
			phase = 'missing';
			return;
		}
		phase = 'working';
		try {
			const result = await createSeededProject(
				{
					...seed,
					onImported: async (index, media) => {
						const source = document.sources.find((entry) => entry.id === seed.sourceIds[index]);
						// A transcript that fails to carry over can be made again in the editor.
						await carryTranscript(source, media, workspaceId).catch(() => undefined);
					}
				},
				workspaceId
			);
			await goto(editorHref(result.projectId), { replaceState: true });
		} catch (cause) {
			fail(cause);
		}
	}

	function fail(cause: unknown): void {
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
		const key = `${storage}:${projectId}:${workspaceId ?? ''}`;
		if (!projectId || !ready || attempted === key) return;
		attempted = key;
		void start();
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
			class="flex w-fit items-center gap-2 rounded-md focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--video-editor-focus)]"
		>
			<Logo class="h-5 w-auto" />
			<span class="text-sm font-semibold">{m.video_editor_title()}</span>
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
						<Button onclick={() => void allowAccess()}>{m.video_editor_convert_allow()}</Button>
					</div>
				{:else if phase === 'missing'}
					<InlineNotice
						tone="warning"
						message={m.video_editor_convert_missing({ files: missing.join(', ') })}
					/>
					<div class="flex flex-wrap justify-center gap-2">
						<Button variant="outline" href={resolveAppPath('/video-editor/new?preset=quick-trim')}>
							{m.video_editor_quick_trim_start()}
						</Button>
						{#if loaded && loaded.files.size > 0}
							<Button onclick={() => void convert(true)}>{m.video_editor_convert_anyway()}</Button>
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
							<Button onclick={() => void start()}>{m.common_retry()}</Button>
						{/if}
					</div>
				{/if}
			</div>
		{/if}
	</main>
</div>
