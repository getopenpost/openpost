import { afterEach, expect, it, vi } from 'vitest';
import { portableVideoProjectDocument } from '@openpost/video-project';
import { CURRENT_SCHEMA_VERSION, createBlankProject } from './defaults';
import type { Project } from './types';
import { editorSession } from '../editor.svelte';
import { reviewStore } from '../review/review-store.svelte';
import { sequenceStore } from '../sequences/sequence-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import {
	CloudVideoProjectRepository,
	CloudVideoProjectConflictError,
	type CloudVideoProject
} from '../cloud/project-repository';

afterEach(() => {
	editorSession.stopAutosaveTimers();
	editorSession.project = null;
	sequenceStore.reset();
	timelineStore.__resetForTesting();
	commandHistory.clearHistory();
	vi.restoreAllMocks();
});

it('keeps a migrated Cloud edit usable through offline save failure and revision conflict, then persists it', async () => {
	const stored = createBlankProject('Old Cloud Motion');
	stored.schemaVersion = 9;
	// Schema 9 compositions could open in the removed Motion page.
	const legacyMotionComposition = { editorKind: 'composite-2d' };
	stored.timeline!.compositions = [
		{
			id: 'motion',
			name: 'Motion',
			...legacyMotionComposition,
			width: 1920,
			height: 1080,
			fps: 30,
			durationInFrames: 30,
			tracks: stored.timeline!.tracks,
			transitions: [],
			items: [
				{
					id: 'solid',
					type: 'video',
					shapeType: 'rectangle',
					fillColor: '#ff0000',
					label: 'Edited name',
					trackId: 'track-video-main',
					from: 0,
					durationInFrames: 30
				}
			]
		}
	];
	const cloud: CloudVideoProject<Project> = {
		id: stored.id,
		workspaceId: 'migration-workspace',
		name: stored.name,
		headRevision: 7,
		document: structuredClone(stored),
		syncStatus: 'synced',
		attentionReason: '',
		trashedAt: '',
		updatedAt: ''
	};
	vi.spyOn(CloudVideoProjectRepository.prototype, 'get').mockResolvedValue(cloud);
	vi.spyOn(CloudVideoProjectRepository.prototype, 'listMedia').mockResolvedValue([]);
	const save = vi
		.spyOn(CloudVideoProjectRepository.prototype, 'save')
		.mockRejectedValueOnce(new Error('Offline'))
		.mockImplementationOnce(async (_head, next) => {
			throw new CloudVideoProjectConflictError('migration-conflict', next);
		})
		.mockImplementationOnce(async (head, next) => {
			expect(head.headRevision).toBe(7);
			expect(head.document.schemaVersion).toBe(9);
			head.document = portableVideoProjectDocument(next);
			head.headRevision = 8;
		});
	await editorSession.load(stored.id, cloud.workspaceId);
	expect(editorSession.loadError).toBe('');
	expect(editorSession.project!.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
	expect(editorSession.project!.timeline!.compositions![0]!.items[0]!.type).toBe('shape');
	expect(editorSession.projectDirty).toBe(true);
	expect(cloud.document.schemaVersion).toBe(9);
	expect(cloud.headRevision).toBe(7);
	await expect(editorSession.flushAutosave()).rejects.toThrow('Offline');
	expect(editorSession.projectDirty).toBe(true);
	expect(editorSession.loadError).toBe('');
	expect(editorSession.project!.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
	await expect(editorSession.flushAutosave()).rejects.toBeInstanceOf(
		CloudVideoProjectConflictError
	);
	expect(editorSession.saveConflict).toBe(true);
	expect(editorSession.project!.timeline!.compositions![0]!.items[0]!.type).toBe('shape');
	expect(cloud.document).toEqual(stored);
	await editorSession.flushAutosave();
	expect(editorSession.projectDirty).toBe(false);
	expect(editorSession.saveConflict).toBe(false);
	expect(cloud.document.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
	expect(cloud.document.timeline!.compositions![0]!.items[0]!.type).toBe('shape');
	expect(save).toHaveBeenCalledTimes(3);
	await editorSession.load(stored.id, cloud.workspaceId);
	expect(editorSession.project!.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
	expect(editorSession.projectDirty).toBe(false);
	expect(save).toHaveBeenCalledTimes(3);
});

it('opens a current Cloud project with nothing left to save', async () => {
	const stored = createBlankProject('Current Cloud project');
	const cloud: CloudVideoProject<Project> = {
		id: stored.id,
		workspaceId: 'current-workspace',
		name: stored.name,
		headRevision: 3,
		document: structuredClone(stored),
		syncStatus: 'synced',
		attentionReason: '',
		trashedAt: '',
		updatedAt: ''
	};
	vi.spyOn(CloudVideoProjectRepository.prototype, 'get').mockResolvedValue(cloud);
	vi.spyOn(CloudVideoProjectRepository.prototype, 'listMedia').mockResolvedValue([]);
	const save = vi.spyOn(CloudVideoProjectRepository.prototype, 'save');
	await editorSession.load(stored.id, cloud.workspaceId);
	expect(editorSession.loadError).toBe('');
	expect(timelineStore.isDirty).toBe(false);
	expect(editorSession.projectDirty).toBe(false);
	await editorSession.flushAutosave();
	expect(save).not.toHaveBeenCalled();
});

it('keeps a note, a new name and a new canvas size set while a Cloud save is running', async () => {
	const stored = createBlankProject('Launch');
	const cloud: CloudVideoProject<Project> = {
		id: stored.id,
		workspaceId: 'notes-workspace',
		name: stored.name,
		headRevision: 1,
		document: structuredClone(stored),
		syncStatus: 'synced',
		attentionReason: '',
		trashedAt: '',
		updatedAt: ''
	};
	vi.spyOn(CloudVideoProjectRepository.prototype, 'get').mockResolvedValue(cloud);
	vi.spyOn(CloudVideoProjectRepository.prototype, 'listMedia').mockResolvedValue([]);
	let finishFirstSave = () => {};
	const saved: Project[] = [];
	vi.spyOn(CloudVideoProjectRepository.prototype, 'save').mockImplementation(
		async (_head, next) => {
			// SAFETY: the session saves the video project it loaded.
			saved.push(next as Project);
			if (saved.length === 1) await new Promise<void>((resolve) => (finishFirstSave = resolve));
		}
	);
	await editorSession.load(stored.id, cloud.workspaceId);
	const saving = editorSession.saveNow();
	await vi.waitFor(() => expect(saved).toHaveLength(1));
	reviewStore.addNote({ text: 'Louder music', author: 'person', frame: 0 });
	editorSession.renameProject('Launch day');
	sequenceStore.updateRootResolution({ width: 1080, height: 1350 });
	finishFirstSave();
	await saving;
	expect(saved).toHaveLength(2);
	expect(saved[1]!.metadata).toMatchObject({ width: 1080, height: 1350 });
	expect(sequenceStore.rootResolution).toMatchObject({ width: 1080, height: 1350 });
	expect(saved[1]).toMatchObject({
		name: 'Launch day',
		review: { notes: [{ text: 'Louder music' }] }
	});
	expect(editorSession.project).toMatchObject({ name: 'Launch day' });
});

it('keeps the newest timeline even when an older project resolves last', async () => {
	const old = createBlankProject('Older');
	const next = createBlankProject('Newer');
	const delayed = Promise.withResolvers<void>();
	vi.spyOn(CloudVideoProjectRepository.prototype, 'get').mockImplementation(async (id) => {
		if (id === old.id) await delayed.promise;
		const document = id === old.id ? old : next;
		return {
			id,
			name: document.name,
			document,
			workspaceId: 'ws',
			headRevision: 1,
			syncStatus: 'synced',
			attentionReason: '',
			trashedAt: '',
			updatedAt: ''
		};
	});
	const list = vi.spyOn(CloudVideoProjectRepository.prototype, 'listMedia').mockResolvedValue([]);
	const earlier = editorSession.load(old.id, 'ws');
	await vi.waitFor(() =>
		expect(CloudVideoProjectRepository.prototype.get).toHaveBeenCalledWith(old.id)
	);
	await editorSession.load(next.id, 'ws');
	delayed.resolve();
	await earlier;
	expect(editorSession.project?.id).toBe(next.id);
	expect(list).toHaveBeenCalledTimes(1);
});
