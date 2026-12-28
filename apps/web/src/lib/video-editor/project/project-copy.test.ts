import { describe, expect, it } from 'vitest';
import {
	buildEffectKeyframeProperty,
	parseEffectKeyframeProperty
} from '../effects/effect-keyframes';
import { createBlankProject } from './defaults';
import { cloneProjectDocument } from './project-clone';
import type { TimelineItem } from './types';
import {
	createProjectUpgradeBackupDocument,
	ensureProjectUpgradeBackup,
	type ProjectUpgradeBackupRuntime
} from './project-upgrade';

describe('duplicating a project', () => {
	function ids() {
		let index = 0;
		return () => `new-${++index}`;
	}

	describe('cloneProjectDocument', () => {
		it('deeply remaps linked timeline references, media, and animation ids', () => {
			const project = createBlankProject('Launch');
			const effectProperty = buildEffectKeyframeProperty('gpu-contrast', 'gpu-effect', 'amount');
			const source: TimelineItem = {
				id: 'source',
				trackId: 'track-video-main',
				from: 0,
				durationInFrames: 60,
				label: 'launch.mp4',
				type: 'video',
				mediaId: 'old-media',
				fontFamily: 'Launch Sans',
				fontAssetId: 'old-font',
				textSpans: [{ text: 'Launch', fontAssetId: 'old-span-font' }],
				originId: 'lineage',
				linkedGroupId: 'pair',
				effects: [
					{
						id: 'effect',
						type: 'gpu',
						effectId: 'gpu-brightness',
						enabled: true,
						params: { amount: 0.1 }
					},
					{
						id: 'gpu-effect',
						type: 'gpu',
						effectId: 'gpu-contrast',
						enabled: true,
						params: { amount: 1 }
					}
				],
				keyframes: {
					opacity: { frames: [0], values: [1], ids: ['key'] },
					[effectProperty]: { frames: [0], values: [1], ids: ['effect-key'] }
				},
				vectorKeyframes: {
					position: [
						{
							id: 'vector-key',
							frame: 0,
							value: { x: 0, y: 0 },
							easing: 'linear'
						}
					]
				}
			};
			project.animationPresets = [
				{
					id: 'preset',
					name: 'Contrast in',
					sourceItemType: 'video',
					properties: [
						{
							property: effectProperty,
							keyframes: [{ id: 'preset-key', frame: 0, value: 1, easing: 'linear' }]
						}
					],
					effects: [
						{
							id: 'gpu-effect',
							type: 'gpu',
							effectId: 'gpu-contrast',
							enabled: true,
							params: { amount: 1 }
						}
					],
					sourceDurationInFrames: 60,
					createdAt: 1
				}
			];
			project.fontAssets = [
				{
					id: 'old-font',
					sourceAssetId: 'brand-font',
					family: 'Launch Sans',
					weight: 400,
					style: 'normal'
				}
			];
			const follower: TimelineItem = {
				...source,
				id: 'follower',
				from: 60,
				transformParent: {
					parentItemId: 'source',
					parentReference: { x: 0, y: 0, width: 100, height: 100, rotation: 0 },
					childLocalReference: {
						x: 10,
						y: 0,
						width: 50,
						height: 50,
						rotation: 0
					},
					childWorldReference: {
						x: 10,
						y: 0,
						width: 50,
						height: 50,
						rotation: 0
					}
				}
			};
			project.timeline!.items = [source, follower];
			project.timeline!.transitions = [
				{
					id: 'transition',
					type: 'crossfade',
					durationInFrames: 10,
					fromItemId: 'source',
					toItemId: 'follower'
				}
			];

			const clone = cloneProjectDocument(project, {
				name: 'Launch backup',
				now: 500,
				createId: ids(),
				mediaIdMap: new Map([
					['old-media', 'new-media'],
					['old-font', 'new-font'],
					['old-span-font', 'new-span-font']
				])
			});
			const [clonedSource, clonedFollower] = clone.timeline!.items;
			if (!clonedSource || !clonedFollower) throw new Error('Expected cloned items.');

			expect(clone).toMatchObject({
				name: 'Launch backup',
				createdAt: 500,
				updatedAt: 500
			});
			expect(clonedSource.id).not.toBe(source.id);
			expect(clonedSource.mediaId).toBe('new-media');
			expect(clonedSource.fontAssetId).toBe('new-font');
			expect(clonedSource.textSpans?.[0]?.fontAssetId).toBe('new-span-font');
			expect(clone.fontAssets).toEqual([
				{
					id: 'new-font',
					sourceAssetId: 'brand-font',
					family: 'Launch Sans',
					weight: 400,
					style: 'normal'
				}
			]);
			expect(clonedSource.linkedGroupId).toBe(clonedFollower.linkedGroupId);
			expect(clonedSource.originId).toBe(clonedFollower.originId);
			expect(clonedSource.effects?.[0]?.id).not.toBe('effect');
			expect(clonedSource.keyframes?.opacity?.ids).not.toEqual(['key']);
			const clonedEffect = clonedSource.effects?.find(
				(effect) => effect.effectId === 'gpu-contrast'
			);
			const clonedEffectProperty = Object.keys(clonedSource.keyframes ?? {}).find((property) =>
				property.startsWith('effect:')
			);
			expect(parseEffectKeyframeProperty(clonedEffectProperty ?? '')?.effectId).toBe(
				clonedEffect?.id
			);
			expect(clonedSource.vectorKeyframes?.position?.[0]?.id).not.toBe('vector-key');
			expect(clonedFollower.transformParent?.parentItemId).toBe(clonedSource.id);
			expect(clone.timeline!.transitions?.[0]).toMatchObject({
				fromItemId: clonedSource.id,
				toItemId: clonedFollower.id
			});
			const clonedPreset = clone.animationPresets?.[0];
			expect(
				parseEffectKeyframeProperty(clonedPreset?.properties[0]?.property ?? '')?.effectId
			).toBe(clonedPreset?.effects[0]?.id);
			expect(project.timeline!.items[0]?.id).toBe('source');
		});

		it('keeps notes and approvals on their clip, file and sequence', () => {
			const project = createBlankProject('Launch');
			const clip: TimelineItem = {
				id: 'talk',
				trackId: 'track-video-main',
				from: 0,
				durationInFrames: 60,
				label: 'talk.mp4',
				type: 'video',
				mediaId: 'old-media'
			};
			project.timeline!.items = [clip];
			project.timeline!.compositions = [
				{
					id: 'hook',
					name: 'Hook B',
					tracks: [],
					items: [{ ...clip, id: 'hook-talk' }],
					transitions: [],
					fps: 30,
					width: 1920,
					height: 1080,
					durationInFrames: 60
				}
			];
			const note = {
				frame: 5,
				author: 'person' as const,
				text: 'Bigger',
				createdAt: 1,
				replies: []
			};
			const anchor = { offset: 5, mediaId: 'old-media', sourceSeconds: 0.2 };
			project.review = {
				notes: [
					{ ...note, id: 'main', sequenceId: null, anchor: { ...anchor, itemId: 'talk' } },
					{ ...note, id: 'other', sequenceId: 'hook', anchor: { ...anchor, itemId: 'hook-talk' } }
				],
				requests: [{ id: 'ask', sequenceId: 'hook', stage: 'cut', requestedAt: 1 }]
			};

			const clone = cloneProjectDocument(project, {
				createId: ids(),
				mediaIdMap: new Map([['old-media', 'new-media']])
			});
			const sequence = clone.timeline!.compositions![0]!;
			expect(clone.review?.notes).toMatchObject([
				{
					sequenceId: null,
					anchor: { itemId: clone.timeline!.items[0]!.id, mediaId: 'new-media' }
				},
				{
					sequenceId: sequence.id,
					anchor: { itemId: sequence.items[0]!.id, mediaId: 'new-media' }
				}
			]);
			expect(clone.review?.requests[0]?.sequenceId).toBe(sequence.id);
		});
	});
});

describe('backing up before upgrading', () => {
	describe('project upgrade backup', () => {
		it('preserves the legacy schema and every internal timeline id', () => {
			const project = createBlankProject('Legacy cut');
			project.schemaVersion = 1;
			project.timeline!.items = [
				{
					id: 'clip',
					trackId: 'track-video-main',
					from: 0,
					durationInFrames: 30,
					label: 'Clip',
					type: 'video',
					originId: 'origin'
				}
			];

			const backup = createProjectUpgradeBackupDocument(project, {
				fromVersion: 1,
				toVersion: 3,
				now: 500,
				createId: () => 'backup'
			});

			expect(backup).toMatchObject({
				id: 'backup',
				name: 'Legacy cut backup (schema 1 to 3)',
				schemaVersion: 1,
				createdAt: 500,
				updatedAt: 500
			});
			expect(backup.timeline?.items[0]).toEqual(project.timeline?.items[0]);
			expect(project.id).not.toBe(backup.id);
		});
	});

	function runtime(options: { failSave?: boolean } = {}) {
		const calls: string[] = [];
		const backups = new Map<string, ReturnType<typeof createBlankProject>>();
		const storage: ProjectUpgradeBackupRuntime = {
			backupExists: async (id) => backups.has(id),
			copyMediaLinks: async (sourceId, backupId) => {
				calls.push(`media:${sourceId}:${backupId}`);
			},
			copyThumbnail: async (sourceId, backupId) => {
				calls.push(`thumbnail:${sourceId}:${backupId}`);
			},
			saveBackup: async (project) => {
				calls.push(`save:${project.id}`);
				if (options.failSave) throw new Error('save failed');
				backups.set(project.id, project);
			},
			removeBackup: async (id) => {
				calls.push(`remove:${id}`);
				backups.delete(id);
			}
		};
		return { backups, calls, storage };
	}

	describe('project upgrade backup transaction', () => {
		it('copies linked files before committing the backup document', async () => {
			const project = createBlankProject('Legacy');
			project.id = 'source';
			const testRuntime = runtime();

			await ensureProjectUpgradeBackup(
				project,
				{ fromVersion: 1, toVersion: 3, createId: () => 'backup' },
				testRuntime.storage
			);

			expect(testRuntime.calls).toEqual([
				'media:source:backup',
				'thumbnail:source:backup',
				'save:backup'
			]);
			expect(testRuntime.backups.get('backup')?.schemaVersion).toBe(project.schemaVersion);
		});

		it('removes partial backup files when the final document write fails', async () => {
			const project = createBlankProject('Legacy');
			const testRuntime = runtime({ failSave: true });

			await expect(
				ensureProjectUpgradeBackup(
					project,
					{ fromVersion: 1, toVersion: 3, createId: () => 'backup' },
					testRuntime.storage
				)
			).rejects.toThrow('save failed');
			expect(testRuntime.calls.at(-1)).toBe('remove:backup');
		});
	});
});
