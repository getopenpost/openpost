<script lang="ts">
	import { toUserMessage } from '#lib/errors.ts';
	import { appBranding } from '#lib/app-branding.svelte.ts';
	import { untrack } from 'svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { page } from '$app/state';
	import { goto } from '$app/navigation';
	import { resolve } from '$app/paths';
	import { resolveAppPath } from '#lib/app-path.ts';
	import {
		queryImageEditorBrandKit,
		queryImageEditorConfig,
		queryImageEditorDesign
	} from '#lib/query/image-editor.ts';
	import { queryClient } from '#lib/query/client.ts';
	import { imageEditorQueryKeys, type ImageEditorConfig } from '@openpost/query-catalog';
	import { loadImageEditorBrandFonts } from '#lib/image-editor/fonts.ts';
	import { cloudCreationBlock, CloudCreationDenied } from '#lib/cloud-creation.ts';
	import LocalDesignsNotice from '#lib/image-editor/components/local-designs-notice.svelte';
	import { migrateGuestImageEditorDesign } from '#lib/image-editor/guest-migration.ts';
	import {
		isLocalImageEditorDesignID,
		loadGuestImageEditorDesign
	} from '#lib/image-editor/local-persistence.ts';
	import { trackPublicImageEditorEvent } from '#lib/image-editor/public-telemetry.ts';
	import {
		releaseLocalImageEditorMediaForDesign,
		retainLocalImageEditorMediaForDesign
	} from '#lib/image-editor/local-media-url.ts';
	import { migrateImageEditorDocument } from '#lib/image-editor/document.ts';
	import type {
		ImageEditorBrandKit,
		ImageEditorDocumentResponse
	} from '#lib/image-editor/types.ts';
	import ImageEditorShell from '#lib/image-editor/components/image-editor-shell.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { auth } from '#lib/stores/auth.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { startImageEditorMetric } from '#lib/image-editor/telemetry.ts';
	import { editorHandoffReturnURL } from '#lib/editor-handoff.ts';

	let design = $state.raw<ImageEditorDocumentResponse | null>(null);
	let backgroundModelBaseURL = $state('/image-editor-models');
	let loading = $state(true);
	let refreshing = $state(false);
	let error = $state('');
	let backgroundError = $state('');
	let readOnlyReason = $state('');
	let brandKit = $state.raw<ImageEditorBrandKit | null>(null);
	let guestMode = $state(false);
	let migrationBusy = $state(false);
	let importFailed = $state(false);
	/** Set when the workspace cannot take this design yet, so it stays on this device. */
	let importDenied = $state.raw<CloudCreationDenied>();
	let attemptedImport = '';
	let loadRequest = 0;
	let returnToken = $derived(page.url.searchParams.get('return_token') || '');
	let cancelledReturnURL = $derived(
		returnToken ? editorHandoffReturnURL(returnToken, 'image', 'cancelled') : null
	);
	let initialAction = $derived(page.url.searchParams.get('action') || '');
	let authState = $derived($auth);
	const importBlock = $derived(
		importDenied && cloudCreationBlock(workspaceCtx.currentWorkspace, importDenied)
	);

	$effect(() => {
		const designID = page.params.id ?? '';
		const local = isLocalImageEditorDesignID(designID);
		if (!local) void workspaceCtx.currentWorkspace?.id;
		attemptedImport = '';
		importFailed = false;
		importDenied = undefined;
		migrationBusy = false;
		if (local) retainLocalImageEditorMediaForDesign(designID);
		const request = ++loadRequest;
		untrack(() => {
			void initialize(designID, request);
		});
		return () => {
			loadRequest++;
			if (local) releaseLocalImageEditorMediaForDesign(designID);
		};
	});

	async function initialize(designID: string, request: number): Promise<void> {
		const finishMetric = startImageEditorMetric('document_load');
		error = '';
		backgroundError = '';
		const local = isLocalImageEditorDesignID(designID);
		guestMode = local;
		const workspaceID = workspaceCtx.currentWorkspace?.id ?? '';
		if (design?.id !== designID || (!local && design?.workspace_id !== workspaceID)) {
			readOnlyReason = '';
			brandKit = null;
			design = null;
		}
		loading = !design;
		refreshing = Boolean(design);
		try {
			if (!local && !workspaceID) {
				await workspaceCtx.initialize();
				if (request !== loadRequest || workspaceCtx.currentWorkspace) return;
				throw new Error(m.image_editor_open_failed());
			}
			if (!local) hydrateCachedDesign(designID, workspaceID);
			loading = !design;
			refreshing = Boolean(design);
			const [config, response, brand] = await readDesign(designID, workspaceID, local);
			if (request !== loadRequest) return;
			if (config) {
				if (!config.enabled) throw new Error(m.image_editor_not_enabled());
				applyImageEditorConfig(config);
			}
			if (brand) await loadImageEditorBrandFonts(brand);
			if (request !== loadRequest) return;
			presentDesign(response, brand);
			finishMetric();
		} catch (cause) {
			if (request !== loadRequest) return;
			finishMetric('error');
			const message = toUserMessage(cause, m.image_editor_open_failed());
			if (design?.id === designID) backgroundError = message;
			else error = message;
		} finally {
			if (request === loadRequest) {
				loading = false;
				refreshing = false;
			}
		}
	}

	function readDesign(id: string, workspaceID: string, local: boolean) {
		return Promise.all([
			local && !navigator.onLine ? null : queryImageEditorConfig(),
			local ? loadGuestImageEditorDesign(id) : queryImageEditorDesign(workspaceID, id),
			local ? null : queryImageEditorBrandKit(workspaceID)
		]);
	}

	function hydrateCachedDesign(designID: string, workspaceID: string): void {
		const cachedConfig = queryClient.getQueryData<ImageEditorConfig>(imageEditorQueryKeys.config());
		if (cachedConfig) applyImageEditorConfig(cachedConfig);
		if (!workspaceID) return;
		const cachedDesign = queryClient.getQueryData<ImageEditorDocumentResponse>(
			imageEditorQueryKeys.design(workspaceID, designID)
		);
		if (!cachedDesign) return;
		const cachedBrand = queryClient.getQueryData<ImageEditorBrandKit>(
			imageEditorQueryKeys.brandKit(cachedDesign.workspace_id)
		);
		presentDesign(cachedDesign, cachedBrand ?? null);
		if (cachedBrand) void loadImageEditorBrandFonts(cachedBrand);
	}

	function applyImageEditorConfig(config: ImageEditorConfig): void {
		backgroundModelBaseURL = config.background_model_base_url || '/image-editor-models';
	}

	function presentDesign(
		response: ImageEditorDocumentResponse,
		brand: ImageEditorBrandKit | null
	): void {
		const migration = migrateImageEditorDocument(response.document);
		if (!migration.document) throw new Error(migration.error || m.image_editor_invalid_document());
		readOnlyReason = migration.readOnly
			? migration.error || m.image_editor_document_read_only()
			: '';
		brandKit = brand;
		design = {
			...response,
			can_edit: migration.readOnly ? false : response.can_edit,
			document: migration.document
		};
	}

	function retryCurrentDesign(): void {
		if (importFailed) {
			void saveToOpenPost();
			return;
		}
		const request = ++loadRequest;
		void initialize(page.params.id ?? '', request);
	}

	$effect(() => {
		if (page.url.searchParams.get('import') !== '1') {
			attemptedImport = '';
			return;
		}
		if (
			!design ||
			!guestMode ||
			authState.isLoading ||
			!authState.isAuthenticated ||
			attemptedImport === design.id ||
			migrationBusy
		) {
			return;
		}
		attemptedImport = design.id;
		untrack(() => void saveToOpenPost());
	});

	async function saveToOpenPost(): Promise<void> {
		if (!design || migrationBusy) return;
		if (!authState.isAuthenticated) {
			const returnURL = new URL(page.url.href);
			returnURL.searchParams.set('import', '1');
			trackPublicImageEditorEvent('image_editor_signup_clicked', { source: 'editor' });
			await goto(
				resolveAppPath(
					`/register?redirect=${encodeURIComponent(returnURL.pathname + returnURL.search)}`
				)
			);
			return;
		}
		const request = loadRequest;
		const localID = design.id;
		migrationBusy = true;
		importFailed = false;
		importDenied = undefined;
		error = '';
		backgroundError = '';
		try {
			await workspaceCtx.initialize();
			if (request !== loadRequest) return;
			const workspaceID = workspaceCtx.currentWorkspace?.id;
			if (!workspaceID) {
				const returnURL = `${page.url.pathname}?import=1`;
				await goto(resolveAppPath(`/onboarding?redirect=${encodeURIComponent(returnURL)}`));
				return;
			}
			const migrated = await migrateGuestImageEditorDesign(localID, workspaceID);
			if (request !== loadRequest || workspaceCtx.currentWorkspace?.id !== workspaceID) return;
			if (!migrated.alreadyMigrated) {
				trackPublicImageEditorEvent('image_editor_workspace_import_completed', {
					source: 'editor'
				});
			}
			await goto(resolveAppPath(`/image-editor/${migrated.id}`));
		} catch (cause) {
			if (request !== loadRequest) return;
			if (cause instanceof CloudCreationDenied) {
				importDenied = cause;
				return;
			}
			importFailed = true;
			backgroundError = toUserMessage(cause, m.image_editor_public_import_failed());
		} finally {
			if (request === loadRequest) migrationBusy = false;
		}
	}
</script>

<svelte:head>
	{#if loading || migrationBusy || error || !design}
		<title>{appBranding.title(m.image_editor_title())}</title>
	{/if}
</svelte:head>

{#if loading || migrationBusy}
	<div class="flex h-dvh items-center justify-center bg-background text-foreground">
		<ProtectedIcon icon="loading" class="me-2 size-5 animate-spin motion-reduce:animate-none" />
		{m.image_editor_public_importing()}
	</div>
{:else if error || !design}
	<div class="flex h-dvh items-center justify-center bg-background p-4">
		<div class="w-full max-w-md rounded-xl border bg-card p-6 text-center">
			<h1 class="text-lg font-semibold">{m.image_editor_open_failed_title()}</h1>
			<InlineNotice
				tone="error"
				message={error || m.image_editor_open_failed()}
				class="mt-4 text-start"
			>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={retryCurrentDesign}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
			<a
				href={resolveAppPath(cancelledReturnURL ?? (guestMode ? '/image-editor' : '/media'))}
				class="mt-5 inline-flex text-sm font-medium text-primary hover:underline"
			>
				{cancelledReturnURL
					? m.editor_back_to_post()
					: guestMode
						? m.image_editor_public_return()
						: m.image_editor_return_media()}
			</a>
		</div>
	</div>
{:else}
	<div class="image-editor-theme relative h-dvh overflow-hidden">
		{#if refreshing}
			<span class="sr-only" role="status">{m.image_editor_load()}</span>
		{/if}
		{#if backgroundError}
			<InlineNotice
				tone="warning"
				message={backgroundError}
				class="fixed top-14 left-1/2 z-[100] w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 bg-popover shadow-md sm:top-3"
				dismissLabel={m.common_close()}
				onDismiss={() => (backgroundError = '')}
			>
				{#snippet actions()}
					<Button variant="outline" size="sm" onclick={retryCurrentDesign}>
						{m.common_retry()}
					</Button>
				{/snippet}
			</InlineNotice>
		{/if}
		{#if importBlock}
			<LocalDesignsNotice
				block={importBlock}
				redirect={`${page.url.pathname}?import=1`}
				class="fixed top-14 left-1/2 z-[100] w-[calc(100%-1.5rem)] max-w-xl -translate-x-1/2 shadow-md sm:top-3"
				onDismiss={() => (importDenied = undefined)}
			/>
		{/if}
		{#key design.id}
			<ImageEditorShell
				initial={design}
				{returnToken}
				{backgroundModelBaseURL}
				{initialAction}
				{readOnlyReason}
				initialBrandKit={brandKit}
				{guestMode}
				onSaveToOpenPost={saveToOpenPost}
			/>
		{/key}
	</div>
{/if}
