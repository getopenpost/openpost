import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, getMigrationsToApply } from './migrations';
import { createBlankProject } from './defaults';

describe('project migration registry', () => {
	it('fails closed when a target version has no migration', () => {
		expect(() => getMigrationsToApply(CURRENT_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION + 1)).toThrow(
			`Missing project migration for schema ${CURRENT_SCHEMA_VERSION + 1}`
		);
	});

	it('converts legacy ratio crop keys to source pixels without changing pixel graph edits', () => {
		const project = createBlankProject();
		project.schemaVersion = 5;
		project.timeline!.items = [
			{
				id: 'video',
				trackId: project.timeline!.tracks[0]!.id,
				from: 0,
				durationInFrames: 30,
				label: 'Video',
				type: 'video',
				sourceWidth: 1280,
				sourceHeight: 720,
				keyframes: {
					cropLeft: { frames: [0, 15, 29], values: [0, 0.25, 160] },
					cropSoftness: { frames: [0, 29], values: [-0.5, 12] }
				}
			}
		];

		const migration = getMigrationsToApply(5, 6)[0]!;
		const migrated = migration.migrate(project);

		expect(migrated.timeline!.items[0]?.keyframes?.cropLeft?.values).toEqual([0, 320, 160]);
		expect(migrated.timeline!.items[0]?.keyframes?.cropSoftness?.values).toEqual([-360, 12]);
	});

	it('turns a scene-description caption layer into a plain subtitle at the same sequence frames', () => {
		const project = createBlankProject();
		project.schemaVersion = 11;
		project.timeline!.items = [
			{
				id: 'scenes',
				trackId: project.timeline!.tracks[0]!.id,
				from: 90,
				durationInFrames: 60,
				label: 'Scene captions',
				type: 'subtitle',
				// SAFETY: schema 11 projects can still hold the removed caption source type.
				captionSource: {
					type: 'ai-captions',
					clipId: 'clip',
					mediaId: 'media'
				} as never,
				cues: [
					{
						id: 'cue',
						startFrame: 0,
						endFrame: 30,
						text: 'A tram',
						words: [{ id: 'word', startFrame: 10, endFrame: 20, text: 'tram' }]
					}
				]
			}
		];

		const item = getMigrationsToApply(11, 12)[0]!.migrate(project).timeline!.items[0]!;

		expect(item.captionSource).toBeUndefined();
		expect(item.cues?.[0]).toMatchObject({ startFrame: 90, endFrame: 120 });
		expect(item.cues?.[0]?.words?.[0]).toMatchObject({
			startFrame: 100,
			endFrame: 110
		});
	});
});
