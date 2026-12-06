import { beforeEach, describe, expect, it, vi, afterEach } from 'vitest';
import { commandHistory } from '../timeline/commands/command-store.svelte';
import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import type { MediaMetadata } from '@openpost/editor-shared/media';
import type { CaptureArtifact } from './recorder.svelte';
import { insertRecordingArtifacts, type RecordingImportRuntime } from './insert-recording';
import { createScratchSink } from './recorder-scratch';

describe('inserting a recording', () => {
	function artifact(kind: CaptureArtifact['kind'], startOffsetMs: number): CaptureArtifact {
		return {
			kind,
			scratchId: `${kind}-scratch`,
			blob: new Blob([kind], {
				type: kind === 'microphone' ? 'audio/webm' : 'video/webm'
			}),
			mimeType: kind === 'microphone' ? 'audio/webm' : 'video/webm',
			durationMs: 1_000,
			startOffsetMs,
			sizeBytes: kind.length
		};
	}

	function media(id: string, kind: 'video' | 'audio'): MediaMetadata {
		return {
			id,
			storageType: 'workspace',
			fileName: `${id}.webm`,
			fileSize: 100,
			mimeType: `${kind}/webm`,
			duration: 1,
			width: kind === 'video' ? 1920 : 0,
			height: kind === 'video' ? 1080 : 0,
			fps: kind === 'video' ? 24 : 0,
			codec: kind === 'video' ? 'vp9' : 'opus',
			bitrate: 800,
			tags: [kind]
		};
	}

	beforeEach(() => {
		commandHistory.clearHistory();
		timelineStore.__resetForTesting();
		timelineStore.setAll({ tracks: [], items: [], fps: 30 });
	});

	describe('recording artifact insertion', () => {
		it('inserts aligned native-rate clips as one undoable timeline action', async () => {
			const runtime: RecordingImportRuntime = {
				importVideo: vi
					.fn()
					.mockResolvedValueOnce(media('screen-media', 'video'))
					.mockResolvedValueOnce(media('camera-media', 'video')),
				importAudio: vi.fn(async () => media('mic-media', 'audio')),
				rollback: vi.fn(async () => undefined)
			};

			const result = await insertRecordingArtifacts(
				'project',
				[artifact('screen', 0), artifact('camera', 50), artifact('microphone', 100)],
				60,
				runtime,
				{ isCurrent: () => true }
			);

			expect(result.mediaIds).toEqual(['screen-media', 'camera-media', 'mic-media']);
			expect(timelineStore.tracks).toHaveLength(3);
			expect(timelineStore.items).toHaveLength(3);
			const screen = timelineStore.items.find((item) => item.mediaId === 'screen-media');
			const camera = timelineStore.items.find((item) => item.mediaId === 'camera-media');
			const microphone = timelineStore.items.find((item) => item.mediaId === 'mic-media');
			expect(screen).toMatchObject({
				from: 60,
				durationInFrames: 30,
				sourceFps: 24,
				sourceEnd: 24,
				sourceDuration: 24
			});
			expect(camera).toMatchObject({
				from: 62,
				durationInFrames: 30,
				sourceFps: 24,
				sourceEnd: 24,
				sourceDuration: 24
			});
			expect(microphone).toMatchObject({
				from: 63,
				durationInFrames: 30,
				sourceFps: 30,
				sourceEnd: 30,
				sourceDuration: 30
			});
			const linkedGroupIds = new Set(timelineStore.items.map((item) => item.linkedGroupId));
			expect(linkedGroupIds.size).toBe(1);
			expect([...linkedGroupIds][0]).toEqual(expect.any(String));

			commandHistory.undo();
			expect(timelineStore.items).toHaveLength(0);
			expect(timelineStore.tracks).toHaveLength(0);
		});

		it('retains the new timeline when an import finishes after the project closes', async () => {
			let current = true;
			const rollback = vi.fn(async () => undefined);
			const runtime: RecordingImportRuntime = {
				importVideo: async () => {
					current = false;
					return media('old-project-media', 'video');
				},
				importAudio: vi.fn(),
				rollback
			};
			await expect(
				insertRecordingArtifacts('project', [artifact('screen', 0)], 0, runtime, {
					isCurrent: () => current
				})
			).rejects.toThrow('Recording destination changed');
			expect(timelineStore.items).toHaveLength(0);
			expect(rollback).toHaveBeenCalledExactlyOnceWith('project', 'old-project-media');
		});

		it('rolls back every earlier media import when a later artifact fails', async () => {
			const rollback = vi.fn(async () => undefined);
			const runtime: RecordingImportRuntime = {
				importVideo: vi
					.fn()
					.mockResolvedValueOnce(media('screen-media', 'video'))
					.mockRejectedValueOnce(new Error('camera probe failed')),
				importAudio: vi.fn(async () => media('mic-media', 'audio')),
				rollback
			};

			await expect(
				insertRecordingArtifacts(
					'project',
					[artifact('screen', 0), artifact('camera', 20)],
					0,
					runtime,
					{ isCurrent: () => true }
				)
			).rejects.toThrow('camera probe failed');
			expect(rollback).toHaveBeenCalledExactlyOnceWith('project', 'screen-media');
			expect(timelineStore.items).toHaveLength(0);
			expect(timelineStore.tracks).toHaveLength(0);
		});
	});
});

describe('saving scratch recordings', () => {
	function installMemoryFallback(): void {
		vi.stubGlobal('navigator', { storage: {} });
	}

	describe('recorder scratch storage', () => {
		afterEach(() => {
			vi.unstubAllGlobals();
		});

		it('keeps concurrent fallback writes ordered and clears retained data on discard', async () => {
			installMemoryFallback();
			const sink = await createScratchSink('microphone', 'audio/webm');
			expect(sink.durable).toBe(false);
			await Promise.all([
				sink.write(new Blob(['first'])),
				sink.write(new Blob(['second'])),
				sink.write(new Blob(['third']))
			]);
			await sink.close();

			expect(sink.chunks).toBe(3);
			expect(sink.bytes).toBe(16);
			expect(await (await sink.getFile()).text()).toBe('firstsecondthird');
			await sink.discard();
			expect(sink.chunks).toBe(0);
			expect(sink.bytes).toBe(0);
		});

		it('persists all recording bytes and removes the scratch file on discard', async () => {
			const files = new Map<string, Blob>();
			const scratchDirectory = {
				async getFileHandle(name: string) {
					return {
						async createWritable({ keepExistingData = false } = {}) {
							let staged = (keepExistingData && files.get(name)) || new Blob();
							return {
								async write({ position, data }: { position: number; data: Blob }) {
									const prefix = staged.slice(0, position);
									const gap = new Uint8Array(Math.max(0, position - prefix.size));
									staged = new Blob([prefix, gap, data, staged.slice(position + data.size)]);
								},
								async close() {
									files.set(name, staged);
								}
							};
						},
						async getFile() {
							return new File([files.get(name) ?? new Blob()], name);
						}
					};
				},
				async removeEntry(name: string) {
					files.delete(name);
				}
			};
			vi.stubGlobal('navigator', {
				storage: {
					getDirectory: async () => ({
						getDirectoryHandle: async () => scratchDirectory
					})
				}
			});

			const sink = await createScratchSink('camera', 'video/webm');
			expect(sink.durable).toBe(true);
			await Promise.all([
				sink.write(new Blob(['abc'])),
				sink.write(new Blob(['de'])),
				sink.write(new Blob(['fghi']))
			]);
			await sink.close();

			expect(await (await sink.getFile()).text()).toBe('abcdefghi');
			await sink.discard();
			expect(files.size).toBe(0);
		});
	});
});
