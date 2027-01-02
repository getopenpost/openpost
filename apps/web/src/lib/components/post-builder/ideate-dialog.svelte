<script lang="ts">
	import AiAllowanceHint from '#lib/components/ai-allowance-hint.svelte';
	import { linkDraft } from '#lib/scratchpad/client.ts';
	import { showToast } from '#lib/toast.ts';
	import TruncatedText from '#lib/components/truncated-text.svelte';
	import { Tip } from '@openpost/ui/components/tooltip';
	import { onDestroy, tick, untrack } from 'svelte';
	import { goto } from '$app/navigation';
	import { blankPostContext, ideate } from '#lib/post-builder/ideate.svelte.ts';
	import { moveInto } from '#lib/actions/move-into.ts';
	import { auth } from '#lib/stores/auth.ts';
	import {
		readIdeateDraft,
		removeIdeateDraft,
		writeIdeateDraft,
		type IdeateDraft
	} from '#lib/post-builder/ideate-storage.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import { createQuery } from '@tanstack/svelte-query';
	import {
		workspaceAccountsQueryOptions,
		voiceProfilesQueryOptions,
		mediaMetadataQueryOptions
	} from '@openpost/query-catalog';
	import { queryAPI } from '#lib/query/api.ts';
	import { voiceProfileQueryAPI } from '#lib/query/voice-profiles.ts';
	import { mediaQueryAPI } from '#lib/query/media.ts';
	import {
		captureQueryMutationSession,
		queryMutationSessionIsCurrent
	} from '#lib/query/authorization-boundary.ts';
	import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
	import { resolveAppPath } from '#lib/app-path.ts';
	import Disclosure from '#lib/components/disclosure.svelte';
	import { Button } from '@openpost/ui/components/button';
	import { Textarea } from '@openpost/ui/components/textarea';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Switch } from '@openpost/ui/components/switch';
	import { Input } from '@openpost/ui/components/input';
	import AppSelect from '#lib/components/app-select.svelte';
	import SocialSetControl from '#lib/components/social-set-control.svelte';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import EmptyState from '#lib/components/empty-state.svelte';
	import { ApiProblem, isAbortError, toUserMessage } from '#lib/errors.ts';
	import { readFinishedNotice } from '#lib/post-builder/finished-work.ts';
	import { notificationInbox } from '#lib/stores/notifications.svelte.ts';
	import BackgroundHint from './background-hint.svelte';
	import { publicationBuilderConfigQuery } from '#lib/query/publication-builds.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import MediaPicker from '#lib/components/media-picker.svelte';
	import MediaThumbnail from '#lib/components/media-thumbnail.svelte';
	import SeriesResults from './series-results.svelte';
	import PostOptions from '#lib/components/post-builder/post-options.svelte';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	import { uploadMediaFile } from '#lib/media-upload-client.ts';
	import { renderOptionMedia } from '#lib/post-builder/visuals.ts';
	import {
		discoverPublicationOpportunities,
		type PublicationOpportunity,
		createPublicationBuild,
		getPublicationBuild,
		retryPublicationBuild,
		cancelPublicationBuild,
		commitPublicationOption,
		savePublicationOption,
		recoverPublicationOption,
		type PublicationBuild,
		type PublicationBuildRequest,
		type PublicationPostOption
	} from '#lib/post-builder/client.ts';
	let { variant = 'dialog' }: { variant?: 'dialog' | 'page' } = $props();
	// The page variant is always visible; the dialog only while it is open.
	const visible = $derived(variant === 'page' || ideate.open);
	let tabHidden = $state(document.hidden);
	const onScreen = $derived(visible && !tabHidden);
	/** The build this session saw being written, so an old result is never announced as news. */
	let watching = '';
	let unseenFailure = $state(false);
	let checkFailed = false;
	// Ask once whether this server can write with AI, so an unconfigured server
	// explains itself before anyone fills in the form.
	const builderConfig = createQuery(() => publicationBuilderConfigQuery());
	const builderUnavailable = $derived(builderConfig.data?.available === false);
	let pageSlot = $state<HTMLElement>();
	let dialogBody = $state<HTMLElement>();
	/** Switches the builder's context; only the dialog variant opens a dialog. */
	function openContext(entry: { workspaceId: string; contextKey: string; buildId?: string }) {
		if (variant === 'page') ideate.select(entry);
		else ideate.show(entry);
	}
	const workspaceId = $derived(workspaceCtx.currentWorkspace?.id ?? '');
	const accounts = createQuery(() => workspaceAccountsQueryOptions(queryAPI, workspaceId));
	const voices = createQuery(() => voiceProfilesQueryOptions(voiceProfileQueryAPI, workspaceId));
	const noAccounts = $derived(
		accounts.isSuccess && !accounts.data.some((account) => account.platform !== 'whatsapp')
	);
	const canConnect = $derived(workspaceCtx.currentWorkspace?.can_connect ?? false);
	let ConnectDialog = $state<
		typeof import('#lib/components/compose/composer-connect-dialog.svelte').default | null
	>(null);
	let connectDialogOpen = $state(false);
	let editingIdea = $state(true);
	let seriesMode = $state(false);
	let seriesWorking = $state(false);
	let resultsElement = $state<HTMLElement>();
	let focusResults = false;
	let idea = $state('');
	let accountIds = $state<string[]>([]);
	let setId = $state('');
	let voiceId = $state('');
	let notes = $state('');
	let links = $state('');
	let direction = $state('');
	let assets = $state<IdeateDraft['assets']>([]);
	let availableAssets = $state<IdeateDraft['availableAssets']>([]);
	let mediaPickerOpen = $state(false);
	let mediaPickerCurrent: (() => boolean) | undefined;
	const assetMetadata = createQuery(() =>
		mediaMetadataQueryOptions(
			mediaQueryAPI,
			workspaceId,
			assets.map((asset) => asset.id)
		)
	);
	let uploading = $state(false);
	let build = $state.raw<PublicationBuild>();
	let options = $state.raw<PublicationPostOption[]>([]);
	const hasResults = $derived(Boolean(options.length || build?.result?.series?.length));

	let error = $state('');
	let handoffAccountRecovery = $state(false);
	let busy = $state(false);
	let using = $state(false);
	let controller: AbortController | undefined;
	let timer: ReturnType<typeof setTimeout> | undefined;
	let loadedKey = '';
	let destroyed = false;
	let saving = $state(false);
	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let savePromise: Promise<void> | undefined;
	const pendingEdits = new Map<string, PublicationPostOption>();
	const savedVisuals = new Map<string, string>();
	let creationKey = '';
	let lockedDirection = $state<PublicationBuildRequest['direction']>({});
	let contextMayPublish = $state(false);
	let recovery = $state<IdeateDraft['pending']>([]);
	let initialized = false;
	let restoringBuildId = $state<string>();
	let recovering = $state(false);
	let restoreInput = false;
	let separateDraft = $state(false);
	let opportunities = $state<PublicationOpportunity[]>([]);
	let discovering = $state(false);
	let discoveryError = $state('');
	const storageKey = $derived(
		`openpost:ideate:${$auth.user?.id ?? ''}:${workspaceId}:${ideate.entry?.contextKey ?? 'navigation'}`
	);
	let requestFingerprint = '';
	function inProgress(state?: PublicationBuild['state']) {
		return state === 'queued' || state === 'building';
	}

	const active = $derived(
		busy ||
			recovering ||
			Boolean(restoringBuildId && !build) ||
			build?.state === 'queued' ||
			build?.state === 'building'
	);
	const selectedAccounts = $derived(
		(accounts.data ?? []).filter((account) => accountIds.includes(account.id))
	);
	const missingAssets = $derived(
		availableAssets.filter((source) => !assets.some((asset) => asset.id === source.id))
	);
	const hasInput = $derived(Boolean(idea.trim() || notes.trim() || links.trim() || assets.length));
	const generateDisabled = $derived(
		active || using || saving || uploading || discovering || !hasInput || !accountIds.length
	);
	const discoveryInput = $derived({
		workspace_id: workspaceId,
		focus: Array.from(idea.trim()).slice(0, 1000).join('') || undefined,
		voice_profile_id: voiceId || undefined,
		platforms: [...new Set(selectedAccounts.map((account) => account.platform))],
		limit: 4
	});
	const discoveryFingerprint = $derived(JSON.stringify([idea, discoveryInput]));

	const progress = $derived(
		build?.phase === 'sources'
			? m.ideate_loading_sources()
			: build?.phase === 'directing'
				? m.ideate_choosing_treatments()
				: build?.phase === 'reviewing'
					? m.ideate_reviewing()
					: m.ideate_writing()
	);
	function stopPolling() {
		controller?.abort();
		if (timer) clearTimeout(timer);
		timer = undefined;
	}
	function scope() {
		const workspace = workspaceId;
		const session = captureQueryMutationSession();
		const key = loadedKey;
		const sequence = ideate.sequence;
		return () =>
			!destroyed &&
			sequence === ideate.sequence &&
			key === loadedKey &&
			workspace === workspaceId &&
			queryMutationSessionIsCurrent(session);
	}
	/** A series is planned first; its posts are written once someone picks them. */
	const readyLabel = $derived(
		build?.result?.series?.length && !build.result.series.some((item) => item.child_build_id)
			? m.ideate_series_ready()
			: m.ideate_posts_ready()
	);
	/** Tells someone who went on with other things that the work ended. */
	function announce(failed?: { message: string; retry: () => void }) {
		if (visible) return;
		const current = scope();
		if (failed) {
			unseenFailure = true;
			showToast(failed.message, 'error', {
				actionLabel: m.common_retry(),
				onAction: () => {
					if (current()) failed.retry();
				},
				duration: 10_000
			});
			return;
		}
		showToast(readyLabel, 'success', {
			actionLabel: m.ideate_see_posts(),
			onAction: () => {
				if (current()) ideate.show();
			},
			duration: 10_000
		});
	}
	async function receive(next: PublicationBuild, current: () => boolean) {
		if (!current() || next.workspace_id !== workspaceId) return;
		build = next;
		busy = false;
		if (checkFailed) {
			checkFailed = false;
			error = '';
		}
		if (inProgress(next.state)) {
			watching = next.id;
			timer = setTimeout(() => void poll(next.id, current), 1200);
			return;
		}
		if (watching === next.id) announceResult(next);
		if (next.state === 'failed') error = next.error_message || m.compose_ai_build_failed();
		if (next.state === 'ready') await showOptions(next, current);
	}

	function announceResult(next: PublicationBuild) {
		watching = '';
		if (next.state === 'ready') announce();
		if (next.state === 'failed')
			announce({
				message: m.ideate_posts_failed(),
				retry: () => {
					if (build?.id === next.id) void retry();
				}
			});
	}

	async function showOptions(next: PublicationBuild, current: () => boolean) {
		options = next.result?.options ?? [];
		editingIdea = false;
		if (!focusResults || !visible) return;
		focusResults = false;
		await tick();
		if (current() && visible) resultsElement?.focus();
	}
	async function poll(id: string, current: () => boolean) {
		if (!current() || busy) return;
		stopPolling();
		controller = new AbortController();
		const { signal } = controller;
		const polling = () => current() && !signal.aborted;
		try {
			const next = await getPublicationBuild(id, signal);
			signal.throwIfAborted();
			await receive(next, current);
		} catch (cause) {
			if (!polling() || isAbortError(cause)) return;
			busy = false;
			checkFailed = true;
			error = toUserMessage(cause, m.compose_ai_check_build_failed());
			if (cause instanceof ApiProblem && [401, 403, 404].includes(cause.status)) return;
			// The build goes on without this page, so a dropped connection only delays the news.
			timer = setTimeout(() => void poll(id, current), 5_000);
		}
	}
	function changeOption(option: PublicationPostOption) {
		options = options.map((item) => (item.id === option.id ? option : item));
		pendingEdits.set(option.id, structuredClone(option));
		persist();
		clearTimeout(saveTimer);
		const current = scope();
		saveTimer = setTimeout(() => {
			void flushEdits().catch((cause) => {
				if (current()) error = toUserMessage(cause, m.ideate_edit_save_failed());
			});
		}, 400);
	}
	async function flushEdits(): Promise<void> {
		const current = scope();
		clearTimeout(saveTimer);
		if (savePromise) {
			await savePromise;
			if (current() && pendingEdits.size) await flushEdits();
			return;
		}
		if (!build) return;
		if (recovery.length) await recoverEdits();
		if (!current() || !pendingEdits.size) return;
		const id = build.id;
		saving = true;
		savePromise = (async () => {
			while (current() && build?.id === id && pendingEdits.size) {
				const [optionId, option] = pendingEdits.entries().next().value!;
				pendingEdits.delete(optionId);
				recovery = [storedEdit(option, build.revision)];
				persist();
				// The exact in-flight request stays in recovery until confirmed.
				const next = await savePublicationOption(id, option, build.revision);
				if (!current() || build?.id !== id) return;
				build = next;
				recovery = [];
				persist();
			}
		})();
		try {
			await savePromise;
		} finally {
			if (current()) {
				savePromise = undefined;
				saving = false;
			}
		}
	}

	async function generate() {
		if (generateDisabled) return;
		const current = scope();
		busy = true;
		try {
			await flushEdits();
		} catch (cause) {
			if (!current()) return;
			busy = false;
			error = toUserMessage(cause, m.ideate_edit_save_failed());
			return;
		}
		if (!current()) return;
		const request = buildRequest();
		startGeneration(request);
		try {
			const next = await createPublicationBuild(request, creationKey);
			if (!current()) return;
			loadedKey = `${workspaceId}:${ideate.sequence}:${next.id}`;
			const nextCurrent = scope();
			controller = new AbortController();
			build = next;
			if (ideate.entry) ideate.entry = { ...ideate.entry, buildId: next.id };
			persist();
			await receive(next, nextCurrent);
		} catch (cause) {
			if (current()) {
				busy = false;
				error = toUserMessage(cause, m.compose_ai_build_failed());
			}
		}
	}

	function buildRequest(): PublicationBuildRequest {
		return {
			workspace_id: workspaceId,
			idea: idea.trim(),
			option_count: seriesMode ? 0 : 4,
			series_count: seriesMode ? 3 : undefined,
			account_ids: accountIds,
			social_set_id: setId || undefined,
			voice_profile_id: voiceId || undefined,
			context_notes: notes.trim() || undefined,
			context_urls: [...new Set(links.split(/\s+/).filter(Boolean))].slice(0, 10),
			assets: assets.map((asset) => ({
				media_id: asset.id,
				role: 'context',
				may_publish: asset.mayPublish
			})),
			direction: { ...lockedDirection, tone_adjustment: direction.trim() || undefined },
			context_may_publish: contextMayPublish,
			destination_policy: 'require_all'
		};
	}

	function startGeneration(request: PublicationBuildRequest) {
		const regenerate = build && ['ready', 'committed', 'cancelled', 'failed'].includes(build.state);
		stopPolling();
		error = '';
		unseenFailure = false;
		if (ideate.entry) ideate.entry = { ...ideate.entry, used: undefined };
		options = [];
		build = undefined;
		restoringBuildId = undefined;
		recovery = [];
		editingIdea = true;
		focusResults = true;
		pendingEdits.clear();
		savedVisuals.clear();
		const fingerprint = JSON.stringify(request);
		if (!creationKey || fingerprint !== requestFingerprint || regenerate) {
			creationKey = `ideate-${crypto.randomUUID()}`;
			requestFingerprint = fingerprint;
		}
		persist();
	}

	async function upload(files: File[]) {
		if (uploading || active || using) return;
		const workspace = workspaceId;
		const current = scope();
		uploading = true;
		error = '';
		try {
			for (const file of files.slice(0, 10 - assets.length)) {
				const media = await uploadMediaFile({ workspaceId: workspace, file, source: 'upload' });
				if (!current()) return;
				setAssets([...assets, { id: media.id, name: file.name, mayPublish: false }]);
			}
		} catch (cause) {
			if (current()) error = toUserMessage(cause, m.compose_ai_build_failed());
		} finally {
			if (current()) uploading = false;
		}
	}
	async function useOption(option: PublicationPostOption) {
		if (!build || using || active) return;
		const workspace = workspaceId;
		const buildId = build.id;
		const current = scope();
		using = true;
		error = '';
		handoffAccountRecovery = false;
		controller = new AbortController();
		try {
			if (recovery.length) await recoverEdits();
			if (recovery.length) return;
			await flushEdits();
			if (!current()) return;
			if (!build || build.id !== buildId) return;
			const revision = build.revision;
			const rendered = await renderOptionMedia(workspace, option, savedVisuals, controller.signal);
			if (!current()) return;
			if (!separateDraft && ideate.entry?.apply) {
				const media = Object.fromEntries(
					option.destinations.map((destination) => {
						const renderedID = rendered.find(
							(item) => item.account_id === destination.account_id
						)?.media_id;
						const sourceID =
							destination.media.treatment === 'use_source' &&
							destination.media.source_ref?.startsWith('media:')
								? destination.media.source_ref.slice(6)
								: undefined;
						return [destination.account_id, renderedID ? [renderedID] : sourceID ? [sourceID] : []];
					})
				);
				await ideate.entry.apply(option, media);
				if (current()) finishUse();
			} else {
				const origin = ideate.entry?.scratchpad;
				const draft = await commitPublicationOption(buildId, option.id, rendered, option, revision);
				if (origin && current()) {
					try {
						await linkDraft(workspace, draft.publication_id, origin);
					} catch {
						// Committing a build succeeded. Do not retry it when only linking failed.
						if (current()) showToast(m.scratchpad_link_failed(), 'warning');
					}
				}
				if (current()) {
					finishUse();
					await goto(resolveAppPath(draft.href));
				}
			}
		} catch (cause) {
			if (current()) {
				error = toUserMessage(cause, m.ideate_open_draft_failed());
				handoffAccountRecovery =
					cause instanceof Error && /\b(account|disconnect|reconnect)/i.test(cause.message);
			}
		} finally {
			if (current()) using = false;
		}
	}
	function finishUse() {
		ideate.open = false;
		finishBlankPost();
		if (ideate.entry) ideate.entry = { ...ideate.entry, used: true };
	}
	/** A used idea stays resumable under its own key, so the next blank post starts empty. */
	function finishBlankPost() {
		if (ideate.entry?.contextKey !== blankPostContext) return;
		removeIdeateDraft(storageKey);
		ideate.entry = { ...ideate.entry, contextKey: `composer:${crypto.randomUUID()}` };
		persist();
	}
	async function openConnectDialog() {
		const current = scope();
		try {
			ConnectDialog ??= (await import('#lib/components/compose/composer-connect-dialog.svelte'))
				.default;
			if (current()) connectDialogOpen = true;
		} catch (cause) {
			if (current()) error = toUserMessage(cause, m.accounts_load_failed());
		}
	}
	async function useConnectedAccounts(ids: string[]) {
		setId = '';
		accountIds = [...new Set([...accountIds, ...ids])];
		await Promise.all([accounts.refetch(), ideate.entry?.onAccountsConnected?.(ids)]);
	}
	async function retry() {
		if (build?.state !== 'failed' || busy) return;
		// The retry endpoint replays the saved request, including removed files.
		if (requestFingerprint && requestFingerprint !== JSON.stringify(buildRequest())) {
			await generate();
			return;
		}
		const current = scope();
		busy = true;
		error = '';
		unseenFailure = false;
		try {
			await receive(await retryPublicationBuild(build.id), current);
		} catch (cause) {
			if (current()) {
				busy = false;
				error = toUserMessage(cause, m.compose_ai_build_failed());
			}
		}
	}
	async function cancel() {
		if (busy || using || !build || !inProgress(build.state)) return;
		const current = scope();
		const id = build.id;
		busy = true;
		error = '';
		stopPolling();
		try {
			await receive(await cancelPublicationBuild(id), current);
		} catch (cause) {
			if (!current()) return;
			busy = false;
			checkFailed = true;
			error = toUserMessage(cause, m.compose_ai_build_failed());
			timer = setTimeout(() => void poll(id, current), 1200);
		}
	}
	function openAttachments() {
		mediaPickerCurrent = scope();
		mediaPickerOpen = true;
	}

	function setAssets(next: typeof assets) {
		availableAssets = Array.from(
			new Map([...availableAssets, ...assets, ...next].map((asset) => [asset.id, asset])).values()
		);
		assets = next;
	}

	async function discover() {
		if (discovering || active || using || !selectedAccounts.length) return;
		const current = scope();
		const fingerprint = discoveryFingerprint;
		const input = discoveryInput;
		// The Create page keeps the same run, so its notice has ideas to lead to.
		const runKey = `openpost:scratchpad:${$auth.user?.id ?? ''}:${workspaceId}:discovery`;
		const remember = (id: string) => {
			try {
				if (id) localStorage.setItem(runKey, id);
				else localStorage.removeItem(runKey);
			} catch {
				/* The ideas still arrive here. */
			}
		};
		discovering = true;
		discoveryError = '';
		try {
			const result = await discoverPublicationOpportunities(input, undefined, {
				remember,
				onScreen: () => current() && onScreen
			});
			if (current() && visible) remember('');
			if (current() && fingerprint === discoveryFingerprint) {
				opportunities = result.opportunities;
				if (!opportunities.length) discoveryError = m.ideate_no_ideas();
				else if (!visible)
					showToast(m.ideate_ideas_ready(), 'success', {
						actionLabel: m.ideate_see_ideas(),
						onAction: () => {
							if (!current()) return;
							remember('');
							ideate.show();
						},
						duration: 10_000
					});
			}
		} catch (cause) {
			remember('');
			if (current() && fingerprint === discoveryFingerprint)
				discoveryError = toUserMessage(cause, m.compose_ai_find_ideas_failed());
		} finally {
			if (current()) discovering = false;
		}
	}

	function restoreBuild(next: PublicationBuild) {
		idea = next.input?.idea ?? '';
		accountIds = next.input?.destinations.map((destination) => destination.account_id) ?? [];
		voiceId = next.voice_profile_id ?? '';
		setId = next.social_set_id ?? '';
		notes = next.input?.sources?.find((source) => source.id === 'context:notes')?.text ?? '';
		links = next.context_urls?.join('\n') ?? '';
		seriesMode = Boolean(next.input?.series_count);
		direction = next.input?.direction?.tone_adjustment ?? '';
		lockedDirection = next.input?.direction ?? {};
		contextMayPublish =
			next.input?.sources?.find((source) => source.id === 'context:notes')?.publishable ?? false;
		assets = (next.assets ?? []).map((asset) => ({
			id: asset.media_id,
			name:
				next.result?.sources?.find((source) => source.id === `media:${asset.media_id}`)?.label ??
				asset.media_id,
			mayPublish: asset.may_publish
		}));
		availableAssets = assets;
		requestFingerprint = JSON.stringify(buildRequest());
	}

	$effect(() => {
		const workspace = workspaceId;
		const sequence = ideate.sequence;
		if (!workspace) return;
		untrack(() => {
			const entry = ideate.entry?.workspaceId === workspace ? ideate.entry : undefined;
			const saved = readIdeateDraft(storageKey);
			const id = entry?.buildId ?? saved?.buildId;
			const savedMatches = saved && (!entry?.buildId || saved.buildId === entry.buildId);
			restoreInput = !savedMatches;
			restoringBuildId = id;
			loadedKey = `${workspace}:${sequence}:${id ?? ''}`;
			stopPolling();
			clearTimeout(saveTimer);
			pendingEdits.clear();
			savedVisuals.clear();
			busy = using = uploading = discovering = saving = seriesWorking = recovering = false;
			savePromise = undefined;
			mediaPickerOpen = connectDialogOpen = focusResults = handoffAccountRecovery = false;
			recovery = [];
			creationKey = requestFingerprint = '';
			build = undefined;
			options = [];
			opportunities = [];
			discoveryError = '';
			error = '';
			watching = '';
			checkFailed = unseenFailure = false;
			editingIdea = true;
			separateDraft = false;
			const input = entry?.input;
			lockedDirection = input?.direction ?? {};
			contextMayPublish = input?.context_may_publish ?? false;
			idea = input?.idea ?? '';
			seriesMode = Boolean(input?.series_count);
			accountIds = input?.account_ids ?? [];
			voiceId = input?.voice_profile_id ?? '';
			setId = input?.social_set_id ?? '';
			notes = input?.context_notes ?? '';
			links = input?.context_urls?.join('\n') ?? '';
			direction = input?.direction?.tone_adjustment ?? '';
			assets =
				input?.assets?.map((asset) => ({
					id: asset.media_id,
					name: asset.media_id,
					mayPublish: asset.may_publish
				})) ?? [];
			availableAssets = assets;
			if (savedMatches) {
				({
					idea,
					seriesMode,
					accountIds,
					voiceId,
					setId,
					notes,
					links,
					direction,
					assets,
					lockedDirection,
					contextMayPublish,
					creationKey,
					requestFingerprint
				} = saved);
				availableAssets = Array.from(
					new Map(
						[...availableAssets, ...saved.availableAssets, ...assets].map((asset) => [
							asset.id,
							asset
						])
					).values()
				);
				recovery = saved.pending;
			}
			initialized = true;
			if (id) {
				const current = scope();
				busy = true;
				controller = new AbortController();
				void getPublicationBuild(id, controller.signal)
					.then(async (next) => {
						if (!current() || next.workspace_id !== workspace) return;
						if (!savedMatches) restoreBuild(next);
						await receive(next, current);
						if (recovery.length) await recoverEdits();
					})
					.catch((cause) => {
						if (current()) {
							busy = false;
							error = toUserMessage(cause, m.compose_ai_check_build_failed());
						}
					});
			}
		});
	});
	$effect(() => {
		void discoveryFingerprint;
		opportunities = [];
		discoveryError = '';
	});

	$effect(() => {
		ideate.readyLabel = readyLabel;
		ideate.status =
			active || seriesWorking
				? 'working'
				: unseenFailure
					? 'failed'
					: hasResults && !ideate.entry?.used
						? 'ready'
						: 'idle';
	});
	$effect(() => {
		if (onScreen) unseenFailure = false;
	});
	/** Changes once per result that comes into view, not on every edit to it. */
	const seenResult = $derived(
		onScreen && (build?.state === 'ready' || build?.state === 'failed')
			? `${build.id}:${build.state}`
			: ''
	);
	$effect(() => {
		if (!seenResult) return;
		untrack(() => {
			if (!build) return;
			if (build.result?.series?.length)
				void notificationInbox.readAIWork(build.workspace_id, build.id);
			else readFinishedNotice(build.workspace_id, build);
		});
	});
	function seriesWritten(failed: boolean) {
		if (onScreen && build) void notificationInbox.readAIWork(build.workspace_id, build.id);
		announce(failed ? { message: m.ideate_posts_failed(), retry: () => ideate.show() } : undefined);
	}

	function storedEdit(option: PublicationPostOption, revision: number) {
		return {
			optionId: option.id,
			revision,
			body: JSON.stringify({
				expected_revision: revision,
				edits: option.destinations.map((destination) => ({
					account_id: destination.account_id,
					segments: destination.segments,
					document: destination.media.document ?? undefined
				}))
			})
		};
	}
	function persist() {
		if (!initialized) return;
		const pending = [
			...recovery,
			...Array.from(pendingEdits.values()).map((option, index) =>
				storedEdit(option, (build?.revision ?? 1) + recovery.length + index)
			)
		];

		if (
			!writeIdeateDraft(storageKey, {
				idea,
				seriesMode,
				accountIds,
				voiceId,
				setId,
				notes,
				links,
				direction,
				assets,
				availableAssets,
				lockedDirection: lockedDirection ?? {},
				contextMayPublish,
				creationKey,
				requestFingerprint,
				buildId: build?.id ?? restoringBuildId,
				pending
			})
		) {
			error = m.ideate_edit_save_failed();
		}
	}

	async function retryRestore() {
		if (!restoringBuildId || busy) return;
		const current = scope();
		busy = true;
		error = '';
		controller = new AbortController();
		try {
			const next = await getPublicationBuild(restoringBuildId, controller.signal);
			if (!current()) return;
			if (next.workspace_id !== workspaceId) throw new Error(m.compose_ai_progress_conflict());
			if (restoreInput) restoreBuild(next);
			await receive(next, current);
			await recoverEdits();
		} catch (cause) {
			if (current()) error = toUserMessage(cause, m.compose_ai_check_build_failed());
		} finally {
			if (current()) busy = false;
		}
	}

	async function recoverEdits() {
		if (!build || recovering || !recovery.length) return;
		recovering = true;
		error = '';
		const current = scope();
		try {
			while (recovery.length) {
				const item = recovery[0];
				const next = await recoverPublicationOption(build.id, item.optionId, item.body);
				if (!current()) return;
				await receive(next, current);
				if (!current()) return;
				recovery = recovery.slice(1);
				persist();
			}
		} catch (cause) {
			if (current()) error = toUserMessage(cause, m.ideate_edit_save_failed());
			throw cause;
		} finally {
			if (current()) recovering = false;
		}
	}

	$effect(() => {
		void [
			idea,
			seriesMode,
			accountIds,
			voiceId,
			setId,
			notes,
			links,
			direction,
			assets,
			availableAssets
		];
		untrack(persist);
	});
	onDestroy(() => {
		destroyed = true;
		stopPolling();
		clearTimeout(saveTimer);
	});
</script>

<svelte:document onvisibilitychange={() => (tabHidden = document.hidden)} />

{#snippet content()}
	<div
		class={[
			'grid w-full max-w-6xl grid-cols-1 gap-6 wrap-anywhere',
			variant === 'dialog' && 'mx-auto'
		]}
	>
		{#if builderUnavailable}
			<div class={['grid w-full max-w-2xl gap-2', variant === 'dialog' && 'mx-auto']}>
				<EmptyState
					themeIconRole="sparkles"
					title={m.ideate_unavailable_title()}
					actionLabel={variant === 'page' ? m.ideate_unavailable_action() : m.common_close()}
					onAction={() => {
						if (variant === 'page') ui.startNewPost();
						else ideate.open = false;
					}}
					variant="muted"
				/>
				<a
					href="https://openpo.st/docs/self-hosting/ai"
					target="_blank"
					rel="noopener noreferrer"
					class="justify-self-center text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
				>
					{m.workflows_fix_ai()}
				</a>
			</div>
		{:else}
			{#if accounts.error}
				<InlineNotice tone="error" message={m.accounts_load_failed()}>
					{#snippet actions()}
						<Button variant="outline" size="sm" onclick={() => void accounts.refetch()}>
							{m.common_retry()}
						</Button>
					{/snippet}
				</InlineNotice>
			{/if}
			{#if editingIdea || !hasResults}
				<form
					class={['grid w-full max-w-2xl grid-cols-1 gap-4', variant === 'dialog' && 'mx-auto']}
					onsubmit={(event) => {
						event.preventDefault();
						void generate();
					}}
				>
					<label class="grid gap-2 text-sm font-medium">
						{m.ideate_idea_label()}<Textarea
							bind:value={idea}
							rows={4}
							maxlength={20000}
							placeholder={m.compose_ai_brief_placeholder()}
							disabled={active || using}
							onpaste={(event) => {
								const files = Array.from(event.clipboardData?.files ?? []);
								if (files.length) {
									event.preventDefault();
									void upload(files);
								}
							}}
						/>
					</label>
					<div class="flex flex-wrap items-center gap-2">
						<Button
							type="button"
							variant="outline"
							size="sm"
							onclick={openAttachments}
							disabled={active || using || uploading || assets.length >= 10}
						>
							<ThemeIcon role="image-add" class="size-4" />{uploading
								? m.common_uploading()
								: m.common_attach()}
						</Button>
						{#if missingAssets.length}
							<Button
								type="button"
								variant="ghost"
								size="sm"
								disabled={active || using || uploading || assets.length >= 10}
								onclick={() => {
									setAssets([...assets, ...missingAssets.slice(0, 10 - assets.length)]);
								}}
							>
								<ThemeIcon role="undo" class="size-4" />{m.compose_ai_media_use_source()}
							</Button>
						{/if}
						<Tip label={selectedAccounts.length ? '' : m.tip_choose_account_first()}>
							{#snippet trigger(tipProps)}
								<!-- A disabled button gets no pointer events, so the wrapper carries its tooltip. -->
								<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
								<span
									{...tipProps}
									tabindex={!selectedAccounts.length ? 0 : undefined}
									class="ms-auto inline-flex max-w-full min-w-0"
								>
									<Button
										type="button"
										variant="ghost"
										size="sm"
										multiline
										class="ms-auto"
										disabled={active || using || discovering || !selectedAccounts.length}
										onclick={() => void discover()}
									>
										<ThemeIcon role="search" class="size-4" />{discovering
											? m.compose_ai_finding_ideas()
											: m.ideate_suggest()}
									</Button>
								</span>
							{/snippet}
						</Tip>
					</div>
					{#if discoveryError}<InlineNotice tone="error" message={discoveryError} />{/if}
					<span class="sr-only" role="status">
						{discovering ? m.compose_ai_finding_ideas() : ''}
					</span>
					{#if opportunities.length}
						<div class="grid gap-2" role="group" aria-label={m.ideate_suggest()}>
							{#each opportunities as opportunity (opportunity.id)}
								<Button
									multiline
									type="button"
									variant="outline"
									class="h-auto min-h-11 flex-col items-start gap-1 p-3 text-start whitespace-normal"
									onclick={() => {
										idea = [opportunity.title, opportunity.hook].filter(Boolean).join('\n\n');
										opportunities = [];
									}}
								>
									<span class="font-medium">{opportunity.title}</span>
									<span class="text-sm font-normal text-muted-foreground">
										{opportunity.why_it_fits}
									</span>
								</Button>
							{/each}
						</div>
					{/if}
					{#if assets.length}
						<ul class="grid gap-2" aria-label={m.common_media()}>
							{#each assets as asset (asset.id)}
								{@const metadata = assetMetadata.data?.media.find((item) => item.id === asset.id)}
								{@const name = metadata?.original_filename || asset.name}
								<li class="flex min-w-0 items-center gap-3 rounded-lg border p-2">
									<MediaThumbnail
										item={{
											mime_type: metadata?.mime_type ?? '',
											url: metadata?.url ?? '',
											thumbnail_url: metadata?.thumbnail_url,
											poster_thumbnail_url: metadata?.poster_thumbnail_url,
											original_filename: name,
											alt_text: metadata?.alt_text
										}}
										class="size-14 shrink-0 rounded-md object-cover"
									/>
									<div class="min-w-0 flex-1">
										<TruncatedText as="p" text={name} class="text-sm font-medium" />
										<label class="flex min-h-11 items-center gap-2 text-xs text-muted-foreground">
											<Checkbox
												checked={asset.mayPublish}
												disabled={active || using}
												onCheckedChange={(checked) =>
													(assets = assets.map((item) =>
														item.id === asset.id ? { ...item, mayPublish: checked === true } : item
													))}
											/>
											{m.ideate_attachment_publishable()}
										</label>
									</div>
									<Button
										type="button"
										variant="ghost"
										size="icon"
										class="shrink-0"
										onclick={() => setAssets(assets.filter((item) => item.id !== asset.id))}
										disabled={active || using}
										aria-label={m.media_upload_remove({ name })}
									>
										<ThemeIcon role="close" class="size-4" />
									</Button>
								</li>
							{/each}
						</ul>
					{/if}
					<div class="grid min-w-0 gap-2">
						<p class="text-sm font-medium">{m.common_accounts()}</p>
						{#if noAccounts && canConnect}
							<Button
								type="button"
								variant="outline"
								size="sm"
								multiline
								class="justify-self-start"
								disabled={active || using}
								onclick={() => void openConnectDialog()}
								data-testid="ideate-connect-account"
							>
								<ThemeIcon role="add" class="size-4" />{m.common_connect_an_account()}
							</Button>
						{:else if noAccounts}
							<p class="text-sm text-muted-foreground">{m.compose_needs_connected_account()}</p>
						{:else}
							<SocialSetControl
								{workspaceId}
								accounts={accounts.data ?? []}
								selectedAccountIds={accountIds}
								bind:selectedSetId={setId}
								disabled={active || using}
								autoApplyDefault={!build && !ideate.entry?.buildId && !ideate.entry?.input}
								onApply={(set) =>
									(accountIds = (set?.accounts ?? []).map((item) => item.social_account_id))}
								onToggle={(account) => {
									setId = '';
									accountIds = accountIds.includes(account.id)
										? accountIds.filter((id) => id !== account.id)
										: [...accountIds, account.id];
								}}
								onSelectAll={() => {
									setId = '';
									accountIds = (accounts.data ?? []).map((account) => account.id);
								}}
								onClearAll={() => {
									setId = '';
									accountIds = [];
								}}
							/>
						{/if}
					</div>
					{#if !accountIds.length && !noAccounts && !accounts.isPending && !accounts.error}
						<p class="text-sm text-muted-foreground">{m.compose_select_account()}</p>
					{/if}
					<Disclosure
						summary={m.ideate_options()}
						summaryClass="text-muted-foreground"
						class="border-t"
					>
						<div class="grid gap-3 pb-3">
							<label class="grid gap-1.5 text-sm font-medium">
								{m.ideate_voice_profile()}<AppSelect
									bind:value={voiceId}
									options={[
										{ value: '', label: m.ideate_voice_account_defaults() },
										...(voices.data ?? []).map((profile) => ({
											value: profile.id,
											label: profile.name
										}))
									]}
									disabled={active || using}
									ariaLabel={m.ideate_voice_profile()}
								/>
							</label><label class="grid gap-1.5 text-sm font-medium">
								{m.ideate_direction()}<Input
									bind:value={direction}
									maxlength={500}
									disabled={active || using}
									placeholder={m.ideate_direction_placeholder()}
								/>
							</label><label class="grid gap-1.5 text-sm font-medium">
								{m.compose_ai_context_notes()}<Textarea
									bind:value={notes}
									maxlength={10000}
									rows={3}
									disabled={active || using}
								/>
							</label><label class="grid gap-1.5 text-sm font-medium">
								{m.compose_ai_context_links()}<Textarea
									bind:value={links}
									rows={2}
									disabled={active || using}
								/>
							</label>
						</div>
					</Disclosure>
					<div
						class="flex flex-col gap-3 border-t pt-4 sm:flex-row sm:items-center sm:justify-between"
					>
						<label class="flex min-h-11 items-center gap-2 text-sm">
							<Checkbox bind:checked={seriesMode} disabled={active || using} />{m.series_title()}
						</label>
						{#if generateDisabled && !hasInput && !active}
							<Tip label={m.ideate_generate_needs_input()}>
								{#snippet trigger(props)}
									<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
									<span {...props} tabindex="0" class="inline-flex sm:ms-auto">
										<Button multiline type="submit" class="w-full sm:min-w-40" disabled>
											{active
												? m.ideate_generating()
												: seriesMode
													? m.series_plan()
													: m.ideate_generate()}
										</Button>
									</span>
								{/snippet}
							</Tip>
						{:else}
							<Button
								multiline
								type="submit"
								class="sm:ms-auto sm:min-w-40"
								disabled={generateDisabled}
							>
								{active
									? m.ideate_generating()
									: seriesMode
										? m.series_plan()
										: m.ideate_generate()}
							</Button>
						{/if}
					</div>
				</form>
			{:else}
				<div class="flex items-start justify-between gap-3">
					<p class="line-clamp-2 min-w-0 text-ui-start text-sm text-muted-foreground" dir="auto">
						{idea}
					</p>
					{#if !build?.series_origin}
						<Button variant="ghost" size="sm" onclick={() => (editingIdea = true)} disabled={using}>
							{m.common_edit()}
						</Button>
					{/if}
				</div>
			{/if}
			<AiAllowanceHint stopped={build?.error_code === 'ai_allowance_used'} />
			{#if error}
				<InlineNotice tone="error" message={error}>
					{#snippet actions()}
						{#if handoffAccountRecovery}
							<Button
								variant="ghost"
								size="sm"
								href={resolveAppPath('/settings?tab=accounts')}
								onclick={() => (ideate.open = false)}
							>
								{m.common_accounts()}
							</Button>
						{:else if build?.state === 'failed'}
							<Button
								variant="ghost"
								size="sm"
								disabled={generateDisabled}
								onclick={() => void retry()}
							>
								{m.common_retry()}
							</Button>
						{:else if restoringBuildId && !build}
							<Button variant="ghost" size="sm" onclick={() => void retryRestore()} disabled={busy}>
								{m.common_retry()}
							</Button>
						{:else if recovery.length}
							<Button
								variant="ghost"
								size="sm"
								onclick={() => void recoverEdits().catch(() => undefined)}
							>
								{m.common_retry()}
							</Button>
						{:else if pendingEdits.size > 0}
							<Button
								variant="ghost"
								size="sm"
								onclick={() => {
									error = '';
									void flushEdits().catch((cause) => {
										error = toUserMessage(cause, m.ideate_edit_save_failed());
									});
								}}
							>
								{m.common_retry()}
							</Button>
						{:else if build && active}
							<Button
								variant="ghost"
								size="sm"
								onclick={() => {
									error = '';
									void poll(build!.id, scope());
								}}
							>
								{m.common_retry()}
							</Button>
						{/if}
					{/snippet}
				</InlineNotice>
			{/if}
			{#if active}
				<div
					class={[
						'flex w-full max-w-2xl items-center justify-between gap-3 rounded-lg border p-4',
						variant === 'dialog' && 'mx-auto'
					]}
				>
					<div class="min-w-0">
						<p class="text-sm" role="status">{progress}</p>
						<BackgroundHint inPage={variant === 'page'} />
					</div>
					{#if inProgress(build?.state)}
						<Button variant="ghost" size="sm" disabled={busy} onclick={() => void cancel()}>
							{m.common_cancel()}
						</Button>
					{/if}
				</div>
			{/if}
			{#if saving}
				<p class="text-sm text-muted-foreground" role="status">
					{m.ideate_saving_edits()}
				</p>
			{/if}
			{#if using}
				<p class="text-sm text-muted-foreground" role="status">
					{m.ideate_preparing_draft()}
				</p>
			{/if}
			{#if options.length && ideate.entry?.apply}
				<label class="flex min-h-11 items-center gap-2 text-sm">
					<Switch
						bind:checked={separateDraft}
						disabled={using || active}
					/>{m.ideate_separate_draft()}
				</label>
			{/if}
			{#if build?.result?.series?.length}
				{#key build.id}
					<SeriesResults
						{build}
						onUpdated={(next) => void receive(next, scope())}
						onOpen={(id) => openContext({ workspaceId, contextKey: id, buildId: id })}
						onWorking={(working) => (seriesWorking = working)}
						onWritten={seriesWritten}
					/>
				{/key}
			{/if}
			{#if build?.series_origin}
				<Button
					variant="ghost"
					onclick={async () => {
						try {
							await flushEdits();
							const id = build?.series_origin?.build_id;
							if (id) openContext({ workspaceId, contextKey: id, buildId: id });
						} catch (cause) {
							error = toUserMessage(cause, m.ideate_edit_save_failed());
						}
					}}
				>
					{m.series_back()}
				</Button>
			{/if}

			{#if options.length}
				<PostOptions
					bind:resultsElement
					{options}
					accounts={selectedAccounts}
					{workspaceId}
					sources={build?.result?.sources ?? []}
					busy={using || saving || active || recovery.length > 0}
					onUse={(option) => void useOption(option)}
					onChange={changeOption}
				/>
			{/if}
			{#if build?.state === 'committed'}
				<Button href={resolveAppPath(`/publications/${build.publication_id}`)}>
					{m.common_open_draft()}
				</Button>
			{/if}
		{/if}
	</div>
{/snippet}

<!-- The dialog comes first: layers stack in the order they mount, so every picker, list and
     tooltip inside the content below opens above it. -->
<Dialog.Root bind:open={ideate.open}>
	<Dialog.Content
		forceMount
		style={ideate.open ? undefined : 'display: none'}
		mobileLayout="fullscreen"
		class="flex flex-col gap-0 overflow-hidden p-0 sm:w-[calc(100vw-2rem)] {options.length > 1
			? 'sm:max-w-6xl'
			: 'sm:max-w-2xl'}"
		data-testid="ideate-dialog"
	>
		<Dialog.Header class="shrink-0 border-b px-4 py-4 pe-14 sm:px-6">
			<Dialog.Title>{m.compose_write_with_ai()}</Dialog.Title>
			{#if !builderUnavailable && !active && (editingIdea || !hasResults)}
				<Dialog.Description class="mt-1 text-sm text-muted-foreground">
					{seriesMode ? m.series_description() : m.ideate_description()}
				</Dialog.Description>
			{/if}
		</Dialog.Header>
		<div
			bind:this={dialogBody}
			class="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4 sm:p-6"
		></div>
	</Dialog.Content>
</Dialog.Root>

<!-- Rendered once and moved, never re-rendered: series generation lives in the
     content's children, so switching between page and dialog must keep them. -->
<div class="min-w-0" use:moveInto={variant === 'page' ? pageSlot : dialogBody}>
	{@render content()}
</div>

{#if variant === 'page'}
	<div bind:this={pageSlot} data-testid="ideate-page" class="min-w-0"></div>
{/if}

<MediaPicker
	bind:open={mediaPickerOpen}
	{workspaceId}
	currentSelection={assets.map((asset) => asset.id)}
	currentMediaMimeTypes={Object.fromEntries(
		(assetMetadata.data?.media ?? []).map((item) => [item.id, item.mime_type ?? ''])
	)}
	accept={['image/*', 'video/*', 'audio/*', 'application/pdf']}
	maxSelection={10}
	showCreate={false}
	compactNavigation
	purpose="ideate_context"
	onConfirm={(ids, media) => {
		if (!mediaPickerCurrent?.()) return false;
		setAssets(
			ids.slice(0, 10).map(
				(id) =>
					assets.find((asset) => asset.id === id) ??
					availableAssets.find((asset) => asset.id === id) ?? {
						id,
						name: media.find((item) => item.id === id)?.original_filename || id,
						mayPublish: false
					}
			)
		);
	}}
/>

{#if ConnectDialog}
	<ConnectDialog
		bind:open={connectDialogOpen}
		onConnected={(ids) => void useConnectedAccounts(ids)}
	/>
{/if}
