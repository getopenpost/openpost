<!--
	Image Editor export: page preview strip, size budget, format settings,
	destination choice, resumable media uploads, attach handoff and the
	completion toasts. The shell owns saving and status announcements.
-->
<script lang="ts" generics="MutationView">
	import { segments } from '@openpost/ui/motion';
	import { onDestroy, untrack } from 'svelte';
	import { captureTelemetryEvent } from '@openpost/telemetry';
	import { goto } from '$app/navigation';
	import { resolveAppPath } from '#lib/app-path.ts';
	import { abortable } from '#lib/abortable.ts';
	import { m } from '#lib/paraglide/messages.js';
	import { formatPercent, getLocaleTag } from '#lib/i18n.ts';
	import { formatBytes } from '#lib/byte-size.ts';
	import * as Dialog from '@openpost/ui/components/dialog';
	import * as RadioGroup from '@openpost/ui/components/radio-group';
	import { Button } from '@openpost/ui/components/button';
	import { Checkbox } from '@openpost/ui/components/checkbox';
	import { Slider } from '@openpost/ui/components/slider';
	import AppSelect from '#lib/components/app-select.svelte';
	import AppToast from '#lib/components/app-toast.svelte';
	import ActionToast from '#lib/components/action-toast.svelte';
	import ColorPicker from '@openpost/ui/components/color-picker';
	import InlineNotice from '#lib/components/inline-notice.svelte';
	import { ProtectedIcon } from '@openpost/ui/themes/icons/index';
	import { uploadMediaFile } from '#lib/media-upload-client.ts';
	import { showCustomToast } from '#lib/toast.ts';
	import { ui } from '#lib/stores/ui.svelte.ts';
	import { imageEditorErrorMessage } from '#lib/image-editor/animation-error-message.ts';
	import { completeImageEditorReturnToken } from '../api';
	import { OnDemand } from '#lib/on-demand.svelte.ts';
	import { imageEditorPageAnimations } from '../animation';
	import { imageEditorPageHasTransparency, isDefaultImageEditorPageName } from '../document';
	import { useImageEditor } from '../editor.svelte';
	import { imageEditorExportBudget } from '../export-budget';
	import {
		imageEditorPageExportFingerprint,
		reusableImageEditorExports,
		type ImageEditorExportResumeLedger
	} from '../export-resume';
	import { imageEditorPageDimensions } from '../page-dimensions';
	import {
		publicImageEditorPageCountBucket,
		trackPublicImageEditorEvent
	} from '../public-telemetry';
	import {
		parseImageEditorExportPreferences,
		parseImageEditorExportResumeLedger,
		type ImageEditorExportPreferences
	} from '../shell-storage';
	import {
		clearImageEditorExportCanvasCache,
		downloadPdfBlob,
		downloadRenderedPages,
		renderImageEditorPages,
		type ImageEditorExportCanvasCacheEntry,
		type ImageEditorRenderedPage
	} from '../static-renderer';
	import { blobToPdfImagePage, buildPdfFromJpegPages } from '../pdf-export';
	import { imageEditorPdfFilename } from '../export-names';
	import { showToast } from '#lib/toast.ts';
	import { startImageEditorMetric } from '../telemetry';
	import type { ImageEditorDocument } from '../types';

	const EXPORT_PREVIEW_DEBOUNCE_MS = 250;
	const EXPORT_QUALITY_DECIMAL_PLACES = 2;
	const LAST_EXPORT_KEY = 'openpost-image-editor-last-export';

	let {
		open = $bindable(false),
		guestMode,
		returnToken,
		coverHandoff,
		replaceImage,
		attachLabel,
		isViewActive,
		saveNow,
		captureMutationView,
		mutationViewIsCurrent,
		onexported,
		onannounce,
		onsaveguest
	}: {
		open?: boolean;
		guestMode: boolean;
		returnToken: string;
		coverHandoff: boolean;
		replaceImage: boolean;
		attachLabel: string;
		isViewActive: () => boolean;
		saveNow: (
			coverPreviewMediaID?: string,
			recoveryReason?: 'idle' | 'export' | 'close'
		) => Promise<boolean>;
		captureMutationView: () => MutationView;
		mutationViewIsCurrent: (view: MutationView) => boolean;
		/** Announces a completed export and suppresses the following saved status. */
		onexported: (message: string) => void;
		onannounce: (message: string) => void;
		onsaveguest: () => void;
	} = $props();

	const editor = useImageEditor();
	const designCheck = new OnDemand(
		() => import('./image-editor-design-check.svelte'),
		() => open
	);

	let exportMode = $state<'download' | 'media' | 'post' | 'attach'>('download');
	let exportAllPages = $state(true);
	let excludedPageIDs = $state.raw<string[]>([]);
	let exportScale = $state<1 | 2>(1);
	let exportAsPdf = $state(false);
	let exportBusy = $state(false);
	let exportProgress = $state('');
	let exportError = $state('');
	let exportSuccessfulByPage = $state.raw<Record<string, string>>({});
	let exportResumeLedger = $state.raw<ImageEditorExportResumeLedger>({});
	let exportAbort: AbortController | null = null;
	let exportPreview = $state.raw<{
		document: ImageEditorDocument;
		pageIDsKey: string;
		pages: ImageEditorRenderedPage[];
		objectURLs: string[];
		totalBytes: number;
	} | null>(null);
	let exportPreviewBusy = $state(false);
	let exportPreviewError = $state('');
	let exportPreviewProgress = $state('');
	let exportPreviewGeneration = 0;
	let exportPreviewTimer: ReturnType<typeof setTimeout> | undefined;
	let exportPreviewTask: Promise<void> | null = null;
	let exportPreviewAbort: AbortController | null = null;
	/** Resolves when the current preview generation finishes or is superseded. */
	let exportPreviewSettled: PromiseWithResolvers<void> | null = null;
	let exportAwaitingPreview = $state(false);
	let exportStatus = $derived(
		exportAwaitingPreview
			? exportPreviewProgress || m.image_editor_export_preview_encoding()
			: exportProgress
	);
	let toastVisible = $state(false);
	/** Designs whose animated pages already switched the format to GIF once this session. */
	const gifDefaultApplied = new Set<string>();

	const singleAttachment = $derived((coverHandoff || replaceImage) && exportMode === 'attach');
	let exportPages = $derived.by(() => {
		if (!editor.document) return [];
		if (singleAttachment || !exportAllPages) {
			return editor.document.pages.filter((page) => page.id === editor.activePageID);
		}
		if (excludedPageIDs.length === 0) return editor.document.pages;
		const excluded = new Set(excludedPageIDs);
		const filtered = editor.document.pages.filter((page) => !excluded.has(page.id));
		return filtered.length > 0 ? filtered : editor.document.pages.slice(0, 1);
	});
	let exportHasTransparency = $derived(exportPages.some(imageEditorPageHasTransparency));
	let exportFormat = $derived(
		exportAsPdf ? 'pdf' : (editor.document?.export_defaults.format ?? 'png')
	);
	let exportSupportsTransparency = $derived(exportFormat !== 'jpeg' && exportFormat !== 'pdf');
	let exportSizeLabel = $derived.by(() => {
		if (!editor.document || exportPages.length === 0) return '';
		const first = imageEditorPageDimensions(editor.document, exportPages[0]);
		return exportPages.every((page) => {
			const size = imageEditorPageDimensions(editor.document!, page);
			return size.width === first.width && size.height === first.height;
		})
			? `${first.width * exportScale} × ${first.height * exportScale}`
			: m.image_editor_mixed_sizes();
	});
	let exportBudget = $derived(
		editor.document
			? imageEditorExportBudget(
					editor.document,
					exportPages.map((page) => page.id)
				)
			: null
	);

	let exportFormatLabel = $derived(exportFormat === 'webp' ? 'WebP' : exportFormat.toUpperCase());
	let exportAnimates = $derived(
		exportPages.length > 0 &&
			exportPages.every((page) => imageEditorPageAnimations(page).length > 0)
	);
	let exportSummary = $derived.by(() => {
		if (exportPages.length === 0) return '';
		const files =
			exportAsPdf || exportPages.length === 1
				? m.image_editor_export_files_one({ format: exportFormatLabel })
				: m.image_editor_export_files_other({
						count: exportPages.length,
						format: exportFormatLabel
					});
		// The encoded preview is rebuilt for every format, quality and scale change, so
		// its size is the feedback for those choices. A PDF wraps re-encoded pages.
		const bytes =
			exportPreview && !exportAsPdf
				? formatBytes(exportPreview.totalBytes, { locale: getLocaleTag() })
				: undefined;
		return [files, exportSizeLabel, bytes].filter(Boolean).join(' · ');
	});
	let resumedPageCount = $derived(Object.keys(exportSuccessfulByPage).length);

	const renderedPageCanvasCache = new Map<string, ImageEditorExportCanvasCacheEntry>();

	function clearExportCanvasCache(): void {
		clearImageEditorExportCanvasCache(renderedPageCanvasCache);
	}

	function exportPageIDsKey(pageIDs: readonly string[]): string {
		return `${exportScale}:${exportAsPdf ? 'pdf' : ''}:${pageIDs.join('\u0000')}`;
	}

	function togglePageIncluded(pageID: string): void {
		if (!editor.document) return;
		const total = editor.document.pages.length;
		if (excludedPageIDs.includes(pageID)) {
			excludedPageIDs = excludedPageIDs.filter((id) => id !== pageID);
		} else if (excludedPageIDs.length + 1 < total) {
			excludedPageIDs = [...excludedPageIDs, pageID];
		}
	}

	function clearEncodedExportPreview(): void {
		for (const objectURL of exportPreview?.objectURLs ?? []) URL.revokeObjectURL(objectURL);
		exportPreview = null;
	}

	async function prepareEncodedExportPreview(
		document: ImageEditorDocument,
		pageIDs: string[],
		pageIDsKey: string,
		generation: number,
		controller: AbortController,
		pdfMode: boolean
	): Promise<void> {
		try {
			const pages = await renderImageEditorPages(
				document,
				pageIDs,
				(done, total) => {
					if (generation !== exportPreviewGeneration) return;
					exportPreviewProgress = m.image_editor_preparing_attach_progress({
						done,
						total
					});
				},
				controller.signal,
				exportScale,
				{
					formatOverride: pdfMode ? 'jpeg' : undefined,
					canvasCache: renderedPageCanvasCache
				}
			);
			controller.signal.throwIfAborted();
			if (generation !== exportPreviewGeneration || pages.length === 0) return;
			const objectURLs = pages.map((page) => URL.createObjectURL(page.blob));
			if (generation !== exportPreviewGeneration || controller.signal.aborted) {
				for (const objectURL of objectURLs) URL.revokeObjectURL(objectURL);
				return;
			}
			clearEncodedExportPreview();
			exportPreview = {
				document,
				pageIDsKey,
				pages,
				objectURLs,
				totalBytes: pages.reduce((total, page) => total + page.blob.size, 0)
			};
		} catch (cause) {
			if (
				generation !== exportPreviewGeneration ||
				(cause instanceof DOMException && cause.name === 'AbortError')
			)
				return;
			exportPreviewError =
				imageEditorErrorMessage(cause) || m.image_editor_export_preview_required();
		} finally {
			if (generation === exportPreviewGeneration) {
				exportPreviewBusy = false;
				exportPreviewProgress = '';
				settleExportPreview();
			}
		}
	}

	async function queueEncodedExportPreview(
		document: ImageEditorDocument,
		pageIDs: string[],
		pageIDsKey: string,
		generation: number,
		pdfMode: boolean
	): Promise<void> {
		if (exportPreviewTask) await exportPreviewTask.catch(() => undefined);
		if (generation !== exportPreviewGeneration) return;
		if (!isViewActive()) {
			settleExportPreview();
			return;
		}
		const controller = new AbortController();
		exportPreviewAbort = controller;
		const task = prepareEncodedExportPreview(
			document,
			pageIDs,
			pageIDsKey,
			generation,
			controller,
			pdfMode
		);
		exportPreviewTask = task;
		try {
			await task;
		} finally {
			if (exportPreviewTask === task) exportPreviewTask = null;
			if (exportPreviewAbort === controller) exportPreviewAbort = null;
		}
	}

	function settleExportPreview(): void {
		exportPreviewSettled?.resolve();
		exportPreviewSettled = null;
	}

	function restartEncodedExportPreview(
		document: ImageEditorDocument | null,
		pageIDs: string[],
		allowed: boolean
	): void {
		exportPreviewGeneration++;
		const generation = exportPreviewGeneration;
		if (exportPreviewTimer) clearTimeout(exportPreviewTimer);
		exportPreviewTimer = undefined;
		exportPreviewAbort?.abort();
		clearEncodedExportPreview();
		exportPreviewError = '';
		exportPreviewProgress = '';
		exportPreviewBusy = false;
		settleExportPreview();
		if (!open || !document || !allowed || pageIDs.length === 0) {
			if (!open) clearExportCanvasCache();
			return;
		}

		exportPreviewBusy = true;
		exportPreviewSettled = Promise.withResolvers<void>();
		exportPreviewProgress = m.image_editor_export_preview_encoding();
		const pageIDsKey = exportPageIDsKey(pageIDs);
		const pdfMode = exportAsPdf;
		exportPreviewTimer = setTimeout(() => {
			exportPreviewTimer = undefined;
			void queueEncodedExportPreview(document, pageIDs, pageIDsKey, generation, pdfMode);
		}, EXPORT_PREVIEW_DEBOUNCE_MS);
	}

	$effect(() => {
		const document = editor.document;
		const pageIDs = exportPages.map((page) => page.id);
		const allowed = exportBudget?.allowed ?? false;
		const isOpen = open;
		// The preview key and render scale follow the selected scale and PDF container mode.
		void exportScale;
		void exportAsPdf;
		untrack(() => restartEncodedExportPreview(isOpen ? document : null, pageIDs, allowed));
	});

	function retryEncodedExportPreview(): void {
		const document = editor.document;
		const pageIDs = exportPages.map((page) => page.id);
		restartEncodedExportPreview(document, pageIDs, exportBudget?.allowed ?? false);
	}

	function preparedExportPages(
		document: ImageEditorDocument,
		pageIDs: readonly string[]
	): ImageEditorRenderedPage[] | null {
		return exportPreview?.document === document &&
			exportPreview.pageIDsKey === exportPageIDsKey(pageIDs)
			? exportPreview.pages
			: null;
	}

	/** Export can start while the preview renders; it waits for the same rendered files. */
	async function waitForExportPreview(signal: AbortSignal): Promise<void> {
		exportAwaitingPreview = true;
		try {
			// A restart settles the old generation and opens a new one, so wait until none is pending.
			while (exportPreviewSettled) {
				// SAFETY: export cancellation aborts this signal with an Error reason.
				await abortable(exportPreviewSettled.promise, signal, () => signal.reason as Error);
			}
			signal.throwIfAborted();
		} finally {
			exportAwaitingPreview = false;
		}
	}

	$effect(() => {
		if (singleAttachment && exportAsPdf) exportAsPdf = false;
	});

	// GIF export ignores the scale, so keep the size label and resume key at 1x.
	$effect(() => {
		if (exportFormat === 'gif' && exportScale !== 1) {
			exportScale = 1;
			untrack(loadExportResumeLedger);
		}
	});

	$effect(() => {
		if (
			coverHandoff &&
			exportMode === 'attach' &&
			['webp', 'gif'].includes(editor.document?.export_defaults.format ?? '')
		) {
			editor.mutate('Change cover export format', (document) => {
				document.export_defaults.format = 'png';
			});
		}
	});

	/** Without a mode, Export opens on the last finished destination and scale. */
	export function openExport(mode?: 'attach'): void {
		if (editor.floatingPixelSelection) editor.commitFloatingPixelSelection();
		const last = readLastExport();
		const canSend = !guestMode && editor.canEdit;
		exportMode = canSend ? (mode ?? last.destination ?? 'download') : 'download';
		exportScale = last.scale ?? 1;
		exportError = '';
		excludedPageIDs = [];
		loadExportResumeLedger();
		defaultAnimatedDesignsToGIF();
		open = true;
	}

	function readLastExport(): ImageEditorExportPreferences {
		try {
			return parseImageEditorExportPreferences(localStorage.getItem(LAST_EXPORT_KEY) || '{}');
		} catch {
			return {};
		}
	}

	function rememberExport(): void {
		if (exportMode === 'attach') return;
		const last: ImageEditorExportPreferences = { destination: exportMode, scale: exportScale };
		try {
			localStorage.setItem(LAST_EXPORT_KEY, JSON.stringify(last));
		} catch {
			// The next export starts from Download when browser storage is unavailable.
		}
	}

	/** An animated design opens Export on GIF once; a later choice of a still format sticks. */
	function defaultAnimatedDesignsToGIF(): void {
		const document = editor.document;
		if (!document || !editor.canEdit || gifDefaultApplied.has(editor.id)) return;
		if (coverHandoff && exportMode === 'attach') return;
		const pages = exportAllPages
			? document.pages
			: document.pages.filter((page) => page.id === editor.activePageID);
		if (pages.length === 0 || !pages.every((page) => imageEditorPageAnimations(page).length > 0))
			return;
		gifDefaultApplied.add(editor.id);
		if (document.export_defaults.format === 'gif') return;
		editor.mutate('Change export format', (draft) => {
			draft.export_defaults.format = 'gif';
		});
	}

	function exportResumeKey(): string {
		return `openpost-image-editor-export-v1:${editor.id}:${exportMode}:${exportFormat}:${exportScale}x`;
	}

	function loadExportResumeLedger(): void {
		if (!editor.document || exportMode === 'download' || exportAsPdf) {
			exportResumeLedger = {};
			exportSuccessfulByPage = {};
			return;
		}
		try {
			exportResumeLedger = parseImageEditorExportResumeLedger(
				sessionStorage.getItem(exportResumeKey()) || '{}'
			);
		} catch {
			exportResumeLedger = {};
		}
		exportSuccessfulByPage = reusableImageEditorExports(editor.document, exportResumeLedger);
	}

	function storeExportResumeLedger(): void {
		if (exportMode === 'download') return;
		try {
			sessionStorage.setItem(exportResumeKey(), JSON.stringify(exportResumeLedger));
		} catch {
			// Resume state is optional when session storage is unavailable.
		}
	}

	function clearExportResumeLedger(): void {
		try {
			sessionStorage.removeItem(exportResumeKey());
		} catch {
			// Session storage may be unavailable in hardened browser contexts.
		}
		exportResumeLedger = {};
		exportSuccessfulByPage = {};
	}

	async function exportDesign(): Promise<void> {
		if (!editor.document || exportBusy) return;
		if (!exportBudget?.allowed) {
			exportError = m.image_editor_export_budget_exceeded();
			return;
		}
		const pageIDs = exportPages.map((page) => page.id);
		const view = captureMutationView();
		exportBusy = true;
		const controller = new AbortController();
		exportAbort = controller;
		const finishMetric = startImageEditorMetric('export');
		exportError = '';
		try {
			await waitForExportPreview(controller.signal);
			if (!editor.document || !mutationViewIsCurrent(view)) return;
			const preparedPages = preparedExportPages(editor.document, pageIDs);
			if (!preparedPages)
				throw new Error(exportPreviewError || m.image_editor_export_preview_required());
			exportProgress = m.image_editor_export_saving();
			const saved = await saveNow();
			if (!mutationViewIsCurrent(view)) return;
			if (!saved && exportMode !== 'download') {
				throw new Error(m.image_editor_export_save_first());
			}
			if (exportMode !== 'download') loadExportResumeLedger();
			const pagesToRender =
				exportMode === 'download' || exportAsPdf
					? pageIDs
					: pageIDs.filter((pageID) => !exportSuccessfulByPage[pageID]);
			const rendered = preparedPages.filter((page) => pagesToRender.includes(page.page.id));
			controller.signal.throwIfAborted();
			if (!mutationViewIsCurrent(view)) return;
			const buildPdfBlob = async (): Promise<Blob> => {
				const matte = editor.document?.export_defaults.matte_color || '#ffffff';
				const quality = editor.document?.export_defaults.quality ?? 0.92;
				const pdfPages = [];
				for (const item of rendered) {
					const dims = imageEditorPageDimensions(editor.document!, item.page);
					pdfPages.push(
						await blobToPdfImagePage(item.blob, dims.width, dims.height, matte, quality)
					);
				}
				return new Blob([buildPdfFromJpegPages(pdfPages)], { type: 'application/pdf' });
			};
			if (exportMode === 'download') {
				if (exportAsPdf) {
					const pdfBlob = await buildPdfBlob();
					downloadPdfBlob(pdfBlob, editor.document.title);
				} else {
					await downloadRenderedPages(rendered, editor.document.title, controller.signal);
				}
				controller.signal.throwIfAborted();
				if (!mutationViewIsCurrent(view)) return;
				rememberExport();
				open = false;
				exportSuccessfulByPage = {};
				onexported(m.image_editor_export_downloaded());
				captureTelemetryEvent('image design exported', {
					mode: 'download',
					pages: rendered.length
				});
				if (guestMode) {
					trackPublicImageEditorEvent('image_editor_export_completed', {
						format: exportFormat,
						pages: publicImageEditorPageCountBucket(rendered.length)
					});
					toastVisible = true;
				} else {
					showToast(m.image_editor_export_downloaded(), 'success');
				}
				finishMetric();
				return;
			}
			const mediaIDs: string[] = [];
			if (exportAsPdf) {
				exportProgress = m.image_editor_saving_media_progress({ done: 1, total: 1 });
				const pdfBlob = await buildPdfBlob();
				const uploaded = await uploadMediaFile({
					workspaceId: editor.workspaceID,
					file: new File([pdfBlob], imageEditorPdfFilename(editor.document.title), {
						type: 'application/pdf'
					}),
					source: 'image_editor_export',
					designDocumentId: editor.id,
					retentionClass: exportMode === 'attach' ? 'temporary' : 'library',
					signal: controller.signal
				});
				if (!mutationViewIsCurrent(view)) return;
				mediaIDs.push(uploaded.id);
			} else {
				const renderedByPage = new Map(rendered.map((page) => [page.page.id, page] as const));
				for (let index = 0; index < pageIDs.length; index++) {
					const pageID = pageIDs[index];
					const existingMediaID = exportSuccessfulByPage[pageID];
					if (existingMediaID) {
						mediaIDs.push(existingMediaID);
						continue;
					}
					const page = renderedByPage.get(pageID);
					if (!page) throw new Error(m.image_editor_page_render_failed());
					exportProgress =
						exportMode === 'attach'
							? m.image_editor_preparing_attach_progress({
									done: index + 1,
									total: pageIDs.length
								})
							: m.image_editor_saving_media_progress({ done: index + 1, total: pageIDs.length });
					const file = new File([page.blob], page.filename, { type: page.blob.type });
					const uploaded = await uploadMediaFile({
						workspaceId: editor.workspaceID,
						file,
						source: 'image_editor_export',
						designDocumentId: editor.id,
						designPageId: page.page.id,
						retentionClass: exportMode === 'attach' ? 'temporary' : 'library',
						signal: controller.signal
					});
					if (!mutationViewIsCurrent(view)) return;
					mediaIDs.push(uploaded.id);
					exportSuccessfulByPage = {
						...exportSuccessfulByPage,
						[page.page.id]: uploaded.id
					};
					exportResumeLedger = {
						...exportResumeLedger,
						[page.page.id]: {
							mediaID: uploaded.id,
							fingerprint: imageEditorPageExportFingerprint(editor.document, page.page)
						}
					};
					storeExportResumeLedger();
					editor.mutate('Record page export', (document) => {
						const target = document.pages.find((item) => item.id === page.page.id);
						if (target) target.latest_export_media_id = uploaded.id;
					});
				}
			}
			// A PDF is not an image, so it must not become the design's cover preview.
			await saveNow(exportAsPdf ? undefined : (mediaIDs[0] ?? ''), 'export');
			if (!mutationViewIsCurrent(view)) return;
			rememberExport();
			if (exportMode === 'post') {
				open = false;
				clearExportResumeLedger();
				captureTelemetryEvent('image design exported', {
					mode: 'post',
					pages: mediaIDs.length
				});
				const query = new URLSearchParams({ workspace_id: editor.workspaceID });
				for (const mediaID of mediaIDs) query.append('media_id', mediaID);
				ui.startNewPost();
				await goto(resolveAppPath(`/?${query}`));
				finishMetric();
				return;
			}
			if (exportMode === 'attach') {
				if (!returnToken) throw new Error(m.image_editor_attach_missing());
				const returnURL = await completeImageEditorReturnToken(returnToken, editor.id, mediaIDs);
				if (!mutationViewIsCurrent(view)) return;
				captureTelemetryEvent('image design exported', {
					mode: exportMode,
					pages: mediaIDs.length
				});
				clearExportResumeLedger();
				await goto(
					resolveAppPath(
						`${returnURL}${returnURL.includes('?') ? '&' : '?'}image_editor_return=${encodeURIComponent(returnToken)}`
					)
				);
				finishMetric();
				return;
			}
			open = false;
			clearExportResumeLedger();
			captureTelemetryEvent('image design exported', {
				mode: exportMode,
				pages: mediaIDs.length
			});
			const savedMessage =
				mediaIDs.length === 1
					? m.image_editor_exported_pages_one()
					: m.image_editor_exported_pages_other({ count: mediaIDs.length });
			onexported(savedMessage);
			announceMediaExport(savedMessage, mediaIDs, editor.workspaceID);
			finishMetric();
		} catch (cause) {
			finishMetric('error');
			if (!mutationViewIsCurrent(view)) return;
			exportError =
				cause instanceof DOMException && cause.name === 'AbortError'
					? m.image_editor_export_cancelled_resume({
							count: Object.keys(exportSuccessfulByPage).length
						})
					: (imageEditorErrorMessage(cause, m.image_editor_export_failed()) ??
						m.image_editor_export_failed());
			onannounce(exportError);
		} finally {
			if (exportAbort === controller) {
				exportBusy = false;
				exportProgress = '';
				exportAbort = null;
			}
		}
	}

	function announceMediaExport(title: string, mediaIDs: string[], workspaceID: string): void {
		showCustomToast(
			ActionToast,
			{
				toastId: crypto.randomUUID(),
				title,
				actions: [
					{
						label: m.image_editor_open_in_media(),
						onclick: () => void goto(resolveAppPath('/media'))
					},
					{
						label:
							mediaIDs.length === 1
								? m.image_editor_new_post_with_this()
								: m.image_editor_new_post_with_these(),
						primary: true,
						onclick: () => {
							const query = new URLSearchParams({ workspace_id: workspaceID });
							for (const mediaID of mediaIDs) query.append('media_id', mediaID);
							ui.startNewPost();
							void goto(resolveAppPath(`/?${query}`));
						}
					}
				]
			},
			{ duration: 12_000 }
		);
	}

	function cancelExport(): void {
		exportAbort?.abort();
	}

	onDestroy(() => {
		exportPreviewGeneration++;
		if (exportPreviewTimer) clearTimeout(exportPreviewTimer);
		exportPreviewAbort?.abort();
		settleExportPreview();
		clearEncodedExportPreview();
		clearExportCanvasCache();
	});
</script>

<Dialog.Root bind:open>
	<Dialog.Content class="flex flex-col overflow-hidden sm:max-w-3xl">
		<Dialog.Header class="shrink-0">
			<Dialog.Title>
				{exportPages.length > 1
					? m.image_editor_export_pages_title({ count: exportPages.length })
					: m.image_editor_export_design()}
			</Dialog.Title>
			<Dialog.Description class="tabular-nums">{exportSummary}</Dialog.Description>
		</Dialog.Header>
		<div
			class="-mx-1 grid min-h-0 flex-1 gap-4 overflow-y-auto px-1 pb-1 sm:grid-cols-[minmax(0,1fr)_17rem] sm:gap-5"
		>
			<section
				class="overflow-hidden rounded-xl border bg-muted/45"
				aria-label={m.compose_preview()}
			>
				<div class="grid h-full min-h-32 place-items-center p-3 sm:min-h-80">
					{#if exportPreviewBusy}
						<div
							class="grid justify-items-center gap-2 text-sm text-muted-foreground"
							role="status"
						>
							<ProtectedIcon
								icon="loading"
								class="size-5 animate-spin motion-reduce:animate-none"
							/>
							<span>{exportPreviewProgress || m.image_editor_export_preview_encoding()}</span>
						</div>
					{:else if exportPreviewError}
						<div class="grid max-w-sm justify-items-center gap-3 text-center">
							<p class="text-sm text-destructive" role="alert">{exportPreviewError}</p>
							<Button variant="outline" size="sm" onclick={retryEncodedExportPreview}>
								{m.common_retry_preview()}
							</Button>
						</div>
					{:else if exportPreview}
						<ol
							class={[
								'flex max-w-full gap-2 overflow-x-auto',
								exportPreview.objectURLs.length > 1 ? 'justify-start' : 'justify-center'
							]}
						>
							{#each exportPreview.objectURLs as objectURL, index (objectURL)}
								<li class="shrink-0">
									<img
										src={objectURL}
										alt={m.image_editor_export_page_preview_alt({ page: index + 1 })}
										class={[
											'rounded-md object-contain shadow-xs ring-1 ring-border/70',
											exportPreview.objectURLs.length > 1
												? 'max-h-32 sm:max-h-56'
												: 'max-h-36 max-w-full sm:max-h-80'
										]}
									/>
								</li>
							{/each}
						</ol>
					{/if}
				</div>
			</section>
			<div class="min-w-0 space-y-4">
				{#if !guestMode}
					<div class="space-y-2">
						<p id="image-editor-export-destination" class="text-sm font-medium">
							{m.image_editor_export_destination()}
						</p>
						<RadioGroup.Root
							bind:value={exportMode}
							aria-labelledby="image-editor-export-destination"
							class="grid gap-1.5"
						>
							{#if returnToken}
								<label
									class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
								>
									<RadioGroup.Item
										value="attach"
										disabled={!editor.canEdit}
										aria-label={attachLabel}
									/>
									<span class="text-sm font-medium">{attachLabel}</span>
								</label>
							{/if}
							<label
								class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5"
							>
								<RadioGroup.Item value="download" aria-label={m.common_download()} />
								<span class="text-sm font-medium">{m.common_download()}</span>
							</label>
							<label
								class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
							>
								<RadioGroup.Item
									value="media"
									disabled={!editor.canEdit}
									aria-label={m.common_media()}
								/>
								<span class="text-sm font-medium">{m.common_media()}</span>
							</label>
							<label
								class="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border px-3 py-2 has-data-[state=checked]:border-primary has-data-[state=checked]:bg-primary/5 has-data-disabled:cursor-not-allowed has-data-disabled:opacity-50"
							>
								<RadioGroup.Item
									value="post"
									disabled={!editor.canEdit}
									aria-label={m.common_new_post()}
								/>
								<span class="text-sm font-medium">{m.common_new_post()}</span>
							</label>
						</RadioGroup.Root>
					</div>
				{/if}
				{#if exportBudget && !exportBudget.allowed}
					<InlineNotice tone="error" message={m.image_editor_export_budget_exceeded()} />
				{/if}
				{#if resumedPageCount > 0 && !exportBusy && exportMode !== 'download'}
					<p class="text-sm text-muted-foreground" role="status">
						{m.image_editor_export_resume_ready({
							done: resumedPageCount,
							total: exportPages.length
						})}
					</p>
				{/if}

				{#if (editor.document?.pages.length ?? 0) > 1 && !singleAttachment}
					<div class="space-y-2 rounded-lg border p-3">
						<label class="flex min-h-7 cursor-pointer items-center gap-2">
							<Checkbox
								checked={exportAllPages}
								onCheckedChange={(checked) => {
									exportAllPages = Boolean(checked);
									if (exportAllPages) excludedPageIDs = [];
								}}
							/>
							<span class="text-sm">
								{exportAllPages && excludedPageIDs.length > 0
									? m.image_editor_export_pages_subset({
											count: exportPages.length,
											total: editor.document?.pages.length ?? 0
										})
									: m.image_editor_export_all_pages({ count: editor.document?.pages.length ?? 0 })}
							</span>
						</label>
						{#if exportAllPages && editor.document}
							<div class="flex flex-wrap gap-1.5 pt-1">
								{#each editor.document.pages as page, index (page.id)}
									{@const included = !excludedPageIDs.includes(page.id)}
									<button
										type="button"
										class="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-xs transition-colors {included
											? 'border-primary/40 bg-primary/10 font-medium text-foreground'
											: 'border-border text-muted-foreground hover:bg-muted'}"
										aria-pressed={included}
										onclick={() => togglePageIncluded(page.id)}
									>
										<span class="tabular-nums">{index + 1}</span>
										{#if page.name && !isDefaultImageEditorPageName(page.name)}
											<span class="max-w-20 truncate">· {page.name}</span>
										{/if}
									</button>
								{/each}
							</div>
						{/if}
					</div>
				{/if}

				<div class="grid gap-3">
					<label class="grid gap-1.5 text-sm">
						<span class="font-medium">{m.video_editor_export_container()}</span>
						<AppSelect
							value={exportFormat}
							ariaLabel={m.video_editor_export_container()}
							disabled={!editor.canEdit}
							onValueChange={(value) => {
								if (value === 'pdf') {
									exportAsPdf = true;
									// PDF pages embed still frames; a GIF render would embed the first animation frame.
									if (editor.document?.export_defaults.format === 'gif') {
										editor.mutate('Change export format', (document) => {
											document.export_defaults.format = 'png';
										});
									}
									loadExportResumeLedger();
									return;
								}
								if (exportAsPdf) {
									exportAsPdf = false;
									loadExportResumeLedger();
								}
								editor.mutate('Change export format', (document) => {
									document.export_defaults.format = value as 'png' | 'jpeg' | 'webp' | 'gif';
								});
							}}
							options={[
								{ value: 'png', label: 'PNG', hint: m.image_editor_format_png_hint() },
								{ value: 'jpeg', label: 'JPEG', hint: m.image_editor_format_jpeg_hint() },
								...(!(coverHandoff && exportMode === 'attach')
									? [
											{ value: 'webp', label: 'WebP', hint: m.image_editor_format_webp_hint() },
											...(!singleAttachment
												? [{ value: 'pdf', label: 'PDF', hint: m.image_editor_format_pdf_hint() }]
												: []),
											{
												value: 'gif',
												label: 'GIF',
												disabled: !exportAnimates,
												hint: exportAnimates
													? m.image_editor_format_gif_hint()
													: m.image_editor_animation_add_layer()
											}
										]
									: [])
							]}
							class="h-10 w-full"
						/>
					</label>
					{#if exportFormat !== 'gif'}
						<div class="grid gap-1.5 text-sm">
							<span class="font-medium">{m.common_scale()}</span>
							<div
								{@attach segments}
								class="segments grid h-10 grid-cols-2 gap-1 rounded-md bg-muted p-1 [@media(pointer:coarse)]:h-auto"
								role="group"
								aria-label={m.common_scale()}
							>
								{#each [1, 2] as scaleOption (scaleOption)}
									<button
										type="button"
										class="rounded text-sm font-medium tabular-nums transition-colors {exportScale ===
										scaleOption
											? 'text-foreground'
											: 'text-muted-foreground hover:text-foreground'}"
										aria-pressed={exportScale === scaleOption}
										onclick={() => {
											exportScale = scaleOption as 1 | 2;
											loadExportResumeLedger();
										}}
									>
										{scaleOption}x
									</button>
								{/each}
							</div>
						</div>
					{/if}
					{#if exportFormat === 'jpeg' || exportFormat === 'webp' || exportFormat === 'pdf'}
						<label class="grid gap-1.5 text-sm">
							<span class="font-medium">
								{m.image_editor_quality({
									quality: formatPercent(editor.document?.export_defaults.quality ?? 0.92)
								})}
							</span>
							<Slider
								class="h-10"
								min={0.5}
								max={1}
								step={0.01}
								value={editor.document?.export_defaults.quality ?? 0.92}
								disabled={!editor.canEdit}
								ariaLabel={m.image_editor_quality({
									quality: formatPercent(editor.document?.export_defaults.quality ?? 0.92)
								})}
								onValueChange={(quality) => {
									if (!editor.document) return;
									const nextQuality = Number(quality.toFixed(EXPORT_QUALITY_DECIMAL_PLACES));
									const currentQuality = Number(
										editor.document.export_defaults.quality.toFixed(EXPORT_QUALITY_DECIMAL_PLACES)
									);
									if (nextQuality === currentQuality) return;
									editor.mutate(
										'Change export quality',
										(document) => {
											document.export_defaults.quality = nextQuality;
										},
										'export-quality'
									);
								}}
							/>
						</label>
					{/if}
				</div>

				{#if exportHasTransparency && !exportSupportsTransparency}
					<InlineNotice tone="warning">
						<div class="grid gap-2">
							<p class="text-sm leading-relaxed">{m.image_editor_export_transparency_warning()}</p>
							<ColorPicker
								label={m.common_background_color()}
								value={editor.document?.export_defaults.matte_color ?? '#ffffff'}
								disabled={!editor.canEdit}
								brandColors={editor.brandKit?.colors ?? []}
								recentColors={editor.recentColors}
								onChange={(matteColor) =>
									editor.mutate(
										'Change export matte color',
										(document) => {
											document.export_defaults.matte_color = matteColor;
										},
										'export-matte-color'
									)}
								onCommit={(color) => editor.rememberColor(color)}
							/>
						</div>
					</InlineNotice>
				{/if}

				{#if open && designCheck.component}
					<designCheck.component pageIDs={exportPages.map((page) => page.id)} />
				{/if}

				{#if exportError}
					<p class="rounded-md bg-destructive/10 p-3 text-sm text-destructive" role="alert">
						{exportError}
					</p>
				{/if}
			</div>
		</div>
		<Dialog.Footer class="shrink-0 border-t pt-3">
			{#if exportStatus}
				<p class="text-sm text-muted-foreground tabular-nums sm:me-auto" aria-live="polite">
					{exportStatus}
				</p>
			{/if}
			<Button variant="outline" onclick={() => (exportBusy ? cancelExport() : (open = false))}>
				{m.common_cancel()}
			</Button>
			<Button
				onclick={exportDesign}
				disabled={exportBusy ||
					(!exportPreviewBusy && !exportPreview) ||
					!editor.document ||
					!exportBudget?.allowed}
			>
				{#if exportBusy}<ProtectedIcon
						icon="loading"
						class="animate-spin motion-reduce:animate-none"
					/>{/if}
				{exportMode === 'download'
					? m.common_download()
					: exportMode === 'post'
						? m.common_new_post()
						: exportMode === 'attach'
							? singleAttachment
								? attachLabel
								: m.image_editor_export_attach()
							: m.image_editor_export_media()}
			</Button>
		</Dialog.Footer>
	</Dialog.Content>
</Dialog.Root>

{#if toastVisible}
	<AppToast
		message={m.image_editor_export_downloaded()}
		tone="success"
		onDismiss={() => (toastVisible = false)}
		actionLabel={guestMode ? m.common_save_to_openpost() : undefined}
		onAction={guestMode ? onsaveguest : undefined}
	/>
{/if}
