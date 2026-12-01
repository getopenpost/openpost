import {
	blankImageEditorDocument,
	cloneImageEditorDocument,
	cloneImageEditorPage,
	defaultImageAdjustments,
	defaultTransform,
	imageEditorID
} from './document';
import {
	isLocalImageEditorMediaID,
	localImageEditorMediaGeneration,
	localImageEditorMediaURL,
	registerLocalImageEditorMedia,
	releaseLocalImageEditorMedia
} from './local-media-url';
import { m } from '#lib/paraglide/messages.js';
import { loadImageEditorTextFont } from './fonts';
import { readImageEditorGif } from './gif-client';
import type { StockMediaProvenance } from '#lib/stock-media.ts';
import { IMAGE_COLOR_GRADE_VERSION } from '#lib/editor-color-grade/model.ts';
import type {
	ImageEditorDocument,
	ImageEditorDocumentResponse,
	ImageEditorLayer,
	ImageEditorMediaItem,
	ImageEditorPreset,
	ImageEditorTemplate
} from './types';

export const IMAGE_EDITOR_RECOVERY_STORE = 'documents';
const GUEST_DESIGN_STORE = 'guest-designs';
const GUEST_MEDIA_STORE = 'guest-media';
// Keep the original physical database name so existing local designs remain available.
const IMAGE_EDITOR_DB_NAME = 'openpost-studio';
const DB_VERSION = 2;
const OPFS_DIRECTORY = 'openpost-image-editor-media';
const LOCAL_DESIGN_PREFIX = 'local_design_';
const MAX_LOCAL_FONT_BYTES = 10 * 1024 * 1024;

export interface LocalImageEditorDesign {
	id: string;
	revision: number;
	created_at: string;
	updated_at: string;
	document: ImageEditorDocument;
	migrated_to?: string;
}

interface LocalImageEditorMedia {
	id: string;
	design_id: string;
	name: string;
	mime_type: string;
	size: number;
	width: number;
	height: number;
	created_at: string;
	storage: 'opfs' | 'indexeddb';
	blob?: Blob;
	provenance?: StockMediaProvenance;
	asset_kind?: 'brand_font';
}

interface PixelSize {
	width: number;
	height: number;
}

type StorageManagerWithDirectory = StorageManager & {
	getDirectory?: () => Promise<FileSystemDirectoryHandle>;
};

export function isLocalImageEditorDesignID(value: string): boolean {
	return value.startsWith(LOCAL_DESIGN_PREFIX);
}

export async function openImageEditorDatabase(): Promise<IDBDatabase> {
	return await new Promise((resolve, reject) => {
		const request = indexedDB.open(IMAGE_EDITOR_DB_NAME, DB_VERSION);
		request.onupgradeneeded = () => {
			const db = request.result;
			if (!db.objectStoreNames.contains(IMAGE_EDITOR_RECOVERY_STORE)) {
				db.createObjectStore(IMAGE_EDITOR_RECOVERY_STORE, {
					keyPath: 'design_id'
				});
			}
			if (!db.objectStoreNames.contains(GUEST_DESIGN_STORE)) {
				const designs = db.createObjectStore(GUEST_DESIGN_STORE, {
					keyPath: 'id'
				});
				designs.createIndex('updated_at', 'updated_at');
			}
			if (!db.objectStoreNames.contains(GUEST_MEDIA_STORE)) {
				const media = db.createObjectStore(GUEST_MEDIA_STORE, {
					keyPath: 'id'
				});
				media.createIndex('design_id', 'design_id');
			}
		};
		request.onsuccess = () => resolve(request.result);
		request.onerror = () =>
			reject(request.error ?? new Error(m.image_editor_public_storage_open_failed()));
		request.onblocked = () => reject(new Error(m.image_editor_public_storage_blocked()));
	});
}

export async function requestGuestImageEditorPersistence(): Promise<boolean | undefined> {
	if (!navigator.storage?.persist) return undefined;
	try {
		return await navigator.storage.persist();
	} catch {
		return undefined;
	}
}

export async function createGuestImageEditorDesign(
	preset: ImageEditorPreset,
	title: string
): Promise<ImageEditorDocumentResponse> {
	const now = new Date().toISOString();
	const record: LocalImageEditorDesign = {
		id: `${LOCAL_DESIGN_PREFIX}${crypto.randomUUID()}`,
		revision: 1,
		created_at: now,
		updated_at: now,
		document: { ...blankImageEditorDocument(preset), title }
	};
	await putGuestDesign(record);
	return guestDesignResponse(record);
}

export async function createGuestImageEditorDesignFromTemplate(
	template: ImageEditorTemplate,
	title: string
): Promise<ImageEditorDocumentResponse> {
	const now = new Date().toISOString();
	const document = cloneImageEditorDocument(template.document);
	document.title = title;
	document.brand_kit_id = undefined;
	document.brand_kit_revision = 0;
	document.pages = document.pages.map((page, index) =>
		cloneImageEditorPage(page, page.name || `Page ${index + 1}`)
	);
	const record: LocalImageEditorDesign = {
		id: `${LOCAL_DESIGN_PREFIX}${crypto.randomUUID()}`,
		revision: 1,
		created_at: now,
		updated_at: now,
		document
	};
	await putGuestDesign(record);
	return guestDesignResponse(record);
}

export async function createGuestImageEditorDesignFromDocument(
	document: ImageEditorDocument
): Promise<ImageEditorDocumentResponse> {
	const now = new Date().toISOString();
	const imported = cloneImageEditorDocument(document);
	imported.brand_kit_id = undefined;
	imported.brand_kit_revision = 0;
	for (const page of imported.pages) {
		page.preview_media_id = undefined;
		page.latest_export_media_id = undefined;
	}
	const record: LocalImageEditorDesign = {
		id: `${LOCAL_DESIGN_PREFIX}${crypto.randomUUID()}`,
		revision: 1,
		created_at: now,
		updated_at: now,
		document: imported
	};
	await putGuestDesign(record);
	return guestDesignResponse(record);
}

export async function createGuestImageEditorDesignFromImage(
	file: File,
	title: string
): Promise<ImageEditorDocumentResponse> {
	assertSupportedGuestImage(file);
	const gif = file.type === 'image/gif' ? await readImageEditorGif(file, false) : undefined;
	const dimensions = gif ?? (await imageDimensions(file));
	const animation = gif?.animation;
	const canvasSize = fitSourceSize(dimensions.width, dimensions.height);
	const preset: ImageEditorPreset = {
		key: 'custom',
		name: 'Custom',
		width_px: canvasSize.width,
		height_px: canvasSize.height,
		default_format: file.type === 'image/jpeg' ? 'jpeg' : 'png',
		profiles: []
	};
	const response = await createGuestImageEditorDesign(preset, title);
	try {
		const media = await storeGuestImageEditorMedia(response.id, file);
		const document = cloneImageEditorDocument(response.document);
		const imageLayer: ImageEditorLayer = {
			id: imageEditorID('layer'),
			type: 'image',
			name: file.name.replace(/\.[^.]+$/u, '') || 'Image',
			visible: true,
			locked: false,
			opacity: 1,
			transform: defaultTransform(document.width_px, document.height_px),
			image: {
				media_id: media.id,
				animation,
				source_width: dimensions.width,
				source_height: dimensions.height,
				fit: 'stretch',
				crop: { x: 0, y: 0, width: 1, height: 1 },
				adjustments: defaultImageAdjustments(),
				color_grade_version: IMAGE_COLOR_GRADE_VERSION
			}
		};
		document.pages[0].layers.push(imageLayer);
		return await saveGuestImageEditorDesign(response.id, document);
	} catch (cause) {
		await deleteGuestImageEditorDesign(response.id);
		throw cause;
	}
}

export async function loadGuestImageEditorDesign(id: string): Promise<ImageEditorDocumentResponse> {
	const record = await getGuestDesign(id);
	if (!record) throw new Error(m.image_editor_public_design_missing());
	const missingLocalMediaIDs = await warmGuestImageEditorMedia(record.document);
	return {
		...guestDesignResponse(record),
		missing_local_media_ids: missingLocalMediaIDs
	};
}

export async function saveGuestImageEditorDesign(
	id: string,
	document: ImageEditorDocument
): Promise<ImageEditorDocumentResponse> {
	const record = await getGuestDesign(id);
	if (!record) throw new Error(m.image_editor_public_design_missing());
	const next: LocalImageEditorDesign = {
		...record,
		revision: record.revision + 1,
		updated_at: new Date().toISOString(),
		document: cloneImageEditorDocument(document)
	};
	await putGuestDesign(next);
	return guestDesignResponse(next);
}

export async function listGuestImageEditorDesigns(limit = 12): Promise<LocalImageEditorDesign[]> {
	if (limit === 0) return [];
	const db = await openImageEditorDatabase();
	try {
		const records = await new Promise<LocalImageEditorDesign[]>((resolve, reject) => {
			const index = db
				.transaction(GUEST_DESIGN_STORE)
				.objectStore(GUEST_DESIGN_STORE)
				.index('updated_at');
			const read = (oldestKey?: IDBValidKey) => {
				const request: IDBRequest<LocalImageEditorDesign[]> = index.getAll(
					oldestKey === undefined ? undefined : IDBKeyRange.lowerBound(oldestKey)
				);
				request.onsuccess = () => resolve(request.result ?? []);
				request.onerror = () => reject(request.error);
			};
			if (!Number.isInteger(limit) || limit < 1 || limit > 0xffffffff) {
				read();
				return;
			}
			const cursor = index.openKeyCursor(null, 'prev');
			let advanced = false;
			cursor.onerror = () => reject(cursor.error);
			cursor.onsuccess = () => {
				if (cursor.result && !advanced && limit > 1) {
					advanced = true;
					cursor.result.advance(limit - 1);
					return;
				}
				// Include the whole boundary timestamp so tied designs retain primary-key order.
				read(cursor.result?.key);
			};
		});
		return records
			.sort((left, right) => right.updated_at.localeCompare(left.updated_at))
			.slice(0, limit);
	} finally {
		db.close();
	}
}

export async function warmGuestImageEditorPreviewMedia(
	document: ImageEditorDocument
): Promise<string[]> {
	return await warmGuestImageEditorMedia({ ...document, pages: document.pages.slice(0, 1) });
}

export async function deleteGuestImageEditorDesign(id: string): Promise<void> {
	const media = await listGuestMediaRecords(id);
	const db = await openImageEditorDatabase();
	await new Promise<void>((resolve, reject) => {
		const transaction = db.transaction([GUEST_DESIGN_STORE, GUEST_MEDIA_STORE], 'readwrite');
		transaction.objectStore(GUEST_DESIGN_STORE).delete(id);
		for (const item of media) transaction.objectStore(GUEST_MEDIA_STORE).delete(item.id);
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	db.close();
	await Promise.all(
		media.map(async (item) => {
			releaseLocalImageEditorMedia(item.id);
			if (item.storage === 'opfs') await removeOPFSFile(item.id);
		})
	);
}

export async function listGuestImageEditorMedia(
	designID: string,
	search = ''
): Promise<ImageEditorMediaItem[]> {
	const records = (await listGuestMediaRecords(designID)).filter(
		(record) => record.asset_kind !== 'brand_font'
	);
	const query = search.trim().toLocaleLowerCase();
	const filtered = query
		? records.filter((record) => record.name.toLocaleLowerCase().includes(query))
		: records;
	await Promise.all(filtered.map((record) => warmGuestMediaRecord(record)));
	return filtered
		.sort((left, right) => right.created_at.localeCompare(left.created_at))
		.map(guestMediaItem);
}

export async function storeGuestImageEditorProjectMedia(
	designID: string,
	document: ImageEditorDocument,
	entry: { id: string; file: File }
): Promise<ImageEditorMediaItem> {
	const isFont = document.pages.some((page) =>
		page.layers.some((layer) => layer.text?.font_asset_id === entry.id)
	);
	if (isFont) return await storeGuestImageEditorFont(designID, entry.file);
	return await storeGuestImageEditorMedia(designID, entry.file);
}

export async function storeGuestImageEditorMedia(
	designID: string,
	file: File,
	options: { provenance?: StockMediaProvenance; signal?: AbortSignal } = {}
): Promise<ImageEditorMediaItem> {
	const mediaGeneration = localImageEditorMediaGeneration(designID);
	assertSupportedGuestImage(file);
	options.signal?.throwIfAborted();
	const dimensions = await imageDimensions(file, options.signal);
	options.signal?.throwIfAborted();
	return await storeGuestAsset(designID, file, dimensions, options, mediaGeneration);
}

async function storeGuestImageEditorFont(
	designID: string,
	file: File
): Promise<ImageEditorMediaItem> {
	const mediaGeneration = localImageEditorMediaGeneration(designID);
	if (!file.size || file.size > MAX_LOCAL_FONT_BYTES)
		throw new Error(m.brand_font_missing_recovery());
	const bytes = await file.arrayBuffer();
	const signature = new DataView(bytes).byteLength >= 4 ? new DataView(bytes).getUint32(0) : 0;
	const formats = [
		{ signatures: [0x774f4632], type: 'font/woff2', extension: 'woff2', declared: ['font/woff2'] },
		{
			signatures: [0x00010000, 0x74727565],
			type: 'font/ttf',
			extension: 'ttf',
			declared: ['font/ttf', 'font/sfnt', 'application/x-font-ttf', 'application/font-sfnt']
		},
		{
			signatures: [0x4f54544f],
			type: 'font/otf',
			extension: 'otf',
			declared: ['font/otf', 'font/sfnt', 'application/x-font-opentype', 'application/font-sfnt']
		}
	];
	const format = formats.find((candidate) => candidate.signatures.includes(signature));
	if (!format || !format.declared.includes(file.type.toLowerCase()))
		throw new Error(m.brand_font_missing_recovery());
	try {
		await new FontFace(`OpenPostFontCheck_${crypto.randomUUID()}`, bytes).load();
	} catch {
		throw new Error(m.brand_font_missing_recovery());
	}
	const name = `${file.name.replace(/\.[^.]+$/u, '') || 'font'}.${format.extension}`;
	const normalized = new File([bytes], name, {
		type: format.type,
		lastModified: file.lastModified
	});
	return await storeGuestAsset(
		designID,
		normalized,
		{ width: 0, height: 0 },
		{ assetKind: 'brand_font' },
		mediaGeneration
	);
}

async function storeGuestAsset(
	designID: string,
	file: File,
	dimensions: PixelSize,
	options: { provenance?: StockMediaProvenance; assetKind?: 'brand_font' },
	mediaGeneration: number
): Promise<ImageEditorMediaItem> {
	const id = `local_media_${crypto.randomUUID()}`;
	const record: LocalImageEditorMedia = {
		id,
		design_id: designID,
		name: file.name || 'Image',
		mime_type: file.type,
		size: file.size,
		width: dimensions.width,
		height: dimensions.height,
		created_at: new Date().toISOString(),
		storage: 'indexeddb',
		blob: file,
		provenance: options.provenance,
		asset_kind: options.assetKind
	};
	if (await writeOPFSFile(id, file)) {
		record.storage = 'opfs';
		record.blob = undefined;
	}
	const db = await openImageEditorDatabase();
	try {
		await new Promise<void>((resolve, reject) => {
			const transaction = db.transaction(GUEST_MEDIA_STORE, 'readwrite');
			transaction.objectStore(GUEST_MEDIA_STORE).put(record);
			transaction.oncomplete = () => resolve();
			transaction.onerror = () => reject(transaction.error);
		});
	} catch (cause) {
		if (record.storage === 'opfs') await removeOPFSFile(id);
		throw cause;
	} finally {
		db.close();
	}
	if (mediaGeneration === localImageEditorMediaGeneration(designID))
		registerLocalImageEditorMedia(id, file, designID);
	return guestMediaItem(record);
}

async function getGuestImageEditorMediaBlob(mediaID: string): Promise<Blob> {
	const record = await getGuestMediaRecord(mediaID);
	if (!record) throw new Error(m.image_editor_public_image_missing());
	const mediaGeneration = localImageEditorMediaGeneration(record.design_id);
	const blob = await guestMediaBlob(record);
	if (!blob) throw new Error(m.image_editor_public_image_missing());
	if (
		mediaGeneration === localImageEditorMediaGeneration(record.design_id) &&
		!localImageEditorMediaURL(mediaID)
	)
		registerLocalImageEditorMedia(mediaID, blob, record.design_id);
	return blob;
}

export async function getGuestImageEditorMediaForMigration(mediaID: string): Promise<{
	blob: Blob;
	name: string;
	mimeType: string;
	provenance?: StockMediaProvenance;
	assetKind: 'brand_font' | 'library';
}> {
	const record = await getGuestMediaRecord(mediaID);
	if (!record) throw new Error(m.image_editor_public_image_missing());
	return {
		blob: await getGuestImageEditorMediaBlob(mediaID),
		name: record.name,
		mimeType: record.mime_type,
		provenance: record.provenance,
		assetKind: record.asset_kind ?? 'library'
	};
}

export async function guestImageEditorMigrationTarget(id: string): Promise<string> {
	return (await getGuestDesign(id))?.migrated_to ?? '';
}

/**
 * Records that a local design now lives in the workspace. A local design that only staged an
 * import (Open an image, a video frame) is removed instead, so the library lists it once.
 */
export async function finishGuestImageEditorMigration(
	id: string,
	workspaceDesignID: string,
	options: { discardLocal?: boolean } = {}
): Promise<void> {
	if (options.discardLocal) {
		await deleteGuestImageEditorDesign(id);
		return;
	}
	const record = await getGuestDesign(id);
	if (!record) return;
	await putGuestDesign({ ...record, migrated_to: workspaceDesignID });
}

export function guestImageEditorMediaIDs(document: ImageEditorDocument): string[] {
	const ids = new Set<string>();
	for (const page of document.pages) {
		const backgroundID =
			page.background?.type === 'image' ? page.background.image?.media_id : undefined;
		if (backgroundID && isLocalImageEditorMediaID(backgroundID)) ids.add(backgroundID);
		for (const layer of page.layers) {
			if (layer.image?.media_id && isLocalImageEditorMediaID(layer.image.media_id)) {
				ids.add(layer.image.media_id);
			}
			if (layer.text?.font_asset_id && isLocalImageEditorMediaID(layer.text.font_asset_id)) {
				ids.add(layer.text.font_asset_id);
			}
		}
	}
	return [...ids];
}

export function replaceGuestImageEditorMediaIDs(
	document: ImageEditorDocument,
	replacements: ReadonlyMap<string, string>
): ImageEditorDocument {
	const next = cloneImageEditorDocument(document);
	for (const page of next.pages) {
		if (page.background?.type === 'image' && page.background.image) {
			page.background.image.media_id =
				replacements.get(page.background.image.media_id) ?? page.background.image.media_id;
		}
		page.preview_media_id = undefined;
		page.latest_export_media_id = undefined;
		for (const layer of page.layers) {
			if (layer.image) {
				layer.image.media_id = replacements.get(layer.image.media_id) ?? layer.image.media_id;
			}
			if (layer.text?.font_asset_id) {
				layer.text.font_asset_id =
					replacements.get(layer.text.font_asset_id) ?? layer.text.font_asset_id;
			}
		}
	}
	return next;
}

async function putGuestDesign(record: LocalImageEditorDesign): Promise<void> {
	const db = await openImageEditorDatabase();
	await new Promise<void>((resolve, reject) => {
		const transaction = db.transaction(GUEST_DESIGN_STORE, 'readwrite');
		transaction.objectStore(GUEST_DESIGN_STORE).put(record);
		transaction.oncomplete = () => resolve();
		transaction.onerror = () => reject(transaction.error);
	});
	db.close();
}

async function getGuestDesign(id: string): Promise<LocalImageEditorDesign | null> {
	const db = await openImageEditorDatabase();
	const record = await new Promise<LocalImageEditorDesign | undefined>((resolve, reject) => {
		const request: IDBRequest<LocalImageEditorDesign | undefined> = db
			.transaction(GUEST_DESIGN_STORE)
			.objectStore(GUEST_DESIGN_STORE)
			.get(id);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	db.close();
	return record ?? null;
}

async function listGuestMediaRecords(designID: string): Promise<LocalImageEditorMedia[]> {
	const db = await openImageEditorDatabase();
	const records = await new Promise<LocalImageEditorMedia[]>((resolve, reject) => {
		const index = db
			.transaction(GUEST_MEDIA_STORE)
			.objectStore(GUEST_MEDIA_STORE)
			.index('design_id');
		const request: IDBRequest<LocalImageEditorMedia[]> = index.getAll(designID);
		request.onsuccess = () => resolve(request.result ?? []);
		request.onerror = () => reject(request.error);
	});
	db.close();
	return records;
}

async function getGuestMediaRecord(id: string): Promise<LocalImageEditorMedia | null> {
	const db = await openImageEditorDatabase();
	const record = await new Promise<LocalImageEditorMedia | undefined>((resolve, reject) => {
		const request: IDBRequest<LocalImageEditorMedia | undefined> = db
			.transaction(GUEST_MEDIA_STORE)
			.objectStore(GUEST_MEDIA_STORE)
			.get(id);
		request.onsuccess = () => resolve(request.result);
		request.onerror = () => reject(request.error);
	});
	db.close();
	return record ?? null;
}

async function warmGuestImageEditorMedia(document: ImageEditorDocument): Promise<string[]> {
	const results = await Promise.all(
		guestImageEditorMediaIDs(document).map(async (mediaID) => {
			if (localImageEditorMediaURL(mediaID)) return '';
			try {
				const record = await getGuestMediaRecord(mediaID);
				if (!record) return mediaID;
				await warmGuestMediaRecord(record);
				return localImageEditorMediaURL(mediaID) ? '' : mediaID;
			} catch {
				return mediaID;
			}
		})
	);
	const missing = new Set(results.filter(Boolean));
	for (const layer of document.pages.flatMap((page) => page.layers)) {
		const text = layer.text;
		if (
			!text?.font_asset_id ||
			!isLocalImageEditorMediaID(text.font_asset_id) ||
			missing.has(text.font_asset_id)
		)
			continue;
		try {
			const blob = await getGuestImageEditorMediaBlob(text.font_asset_id);
			await loadImageEditorTextFont(text, blob);
		} catch {
			missing.add(text.font_asset_id);
		}
	}
	return [...missing];
}

async function warmGuestMediaRecord(record: LocalImageEditorMedia): Promise<void> {
	if (localImageEditorMediaURL(record.id)) return;
	const mediaGeneration = localImageEditorMediaGeneration(record.design_id);
	const blob = await guestMediaBlob(record);
	if (blob && mediaGeneration === localImageEditorMediaGeneration(record.design_id))
		registerLocalImageEditorMedia(record.id, blob, record.design_id);
}

async function guestMediaBlob(record: LocalImageEditorMedia): Promise<Blob | null> {
	if (record.storage === 'indexeddb') return record.blob ?? null;
	return await readOPFSFile(record.id);
}

function guestDesignResponse(record: LocalImageEditorDesign): ImageEditorDocumentResponse {
	return {
		id: record.id,
		workspace_id: '',
		created_by_id: '',
		revision: record.revision,
		can_edit: true,
		created_at: record.created_at,
		updated_at: record.updated_at,
		document: cloneImageEditorDocument(record.document)
	};
}

function guestMediaItem(record: LocalImageEditorMedia): ImageEditorMediaItem {
	const path = `/media/${record.id}`;
	return {
		id: record.id,
		workspace_id: '',
		mime_type: record.mime_type,
		size: record.size,
		original_filename: record.name,
		width: record.width,
		height: record.height,
		alt_text: record.name,
		is_favorite: false,
		created_at: record.created_at,
		url: path,
		thumbnail_url: path,
		usage_count: 0,
		can_delete: false,
		processing_status: 'ready',
		processing_progress: 100,
		analysis_status: 'not_requested',
		duration_ms: 0,
		frame_rate: 0,
		source: 'local',
		asset_kind: record.asset_kind ?? 'library',
		provenance: record.provenance,
		tags: []
	};
}

function assertSupportedGuestImage(file: File): void {
	if (!['image/jpeg', 'image/png', 'image/webp', 'image/gif'].includes(file.type)) {
		throw new Error(m.image_editor_public_image_type());
	}
}

async function imageDimensions(blob: Blob, signal?: AbortSignal): Promise<PixelSize> {
	if (blob.type === 'image/gif') {
		const { width, height } = await readImageEditorGif(blob, false, signal);
		return { width, height };
	}
	try {
		const bitmap = await createImageBitmap(blob);
		const dimensions = { width: bitmap.width, height: bitmap.height };
		bitmap.close();
		if (dimensions.width < 1 || dimensions.height < 1) throw new Error();
		return dimensions;
	} catch {
		throw new Error(m.image_editor_public_image_open_failed());
	}
}

function fitSourceSize(width: number, height: number): PixelSize {
	const scale = Math.min(1, 4096 / width, 4096 / height, Math.sqrt(25_000_000 / (width * height)));
	return {
		width: Math.max(64, Math.round(width * scale)),
		height: Math.max(64, Math.round(height * scale))
	};
}

async function opfsDirectory(create: boolean): Promise<FileSystemDirectoryHandle | null> {
	const storage: StorageManagerWithDirectory | undefined = navigator.storage;
	if (!storage?.getDirectory) return null;
	try {
		const root = await storage.getDirectory();
		return await root.getDirectoryHandle(OPFS_DIRECTORY, { create });
	} catch {
		return null;
	}
}

async function writeOPFSFile(id: string, blob: Blob): Promise<boolean> {
	const directory = await opfsDirectory(true);
	if (!directory) return false;
	try {
		const handle = await directory.getFileHandle(id, { create: true });
		const writable = await handle.createWritable();
		await writable.write(blob);
		await writable.close();
		return true;
	} catch {
		return false;
	}
}

async function readOPFSFile(id: string): Promise<File | null> {
	const directory = await opfsDirectory(false);
	if (!directory) return null;
	try {
		return await (await directory.getFileHandle(id)).getFile();
	} catch {
		return null;
	}
}

async function removeOPFSFile(id: string): Promise<void> {
	const directory = await opfsDirectory(false);
	if (!directory) return;
	try {
		await directory.removeEntry(id);
	} catch {
		// The browser may already have evicted or cleared the file.
	}
}
