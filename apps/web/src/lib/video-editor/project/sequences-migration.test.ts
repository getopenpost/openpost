import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, migrateProjectDocument } from './defaults';
import { unsupportedProjectSchemaVersion } from './project-editability';
import type { Project } from './types';

describe('sequence project migration', () => {
	it('upgrades single-timeline projects without changing their edit', () => {
		const project: Project = {
			id: 'project',
			name: 'Legacy',
			description: '',
			createdAt: 1,
			updatedAt: 1,
			duration: 1,
			schemaVersion: 1,
			metadata: { width: 1920, height: 1080, fps: 30 },
			timeline: { tracks: [], items: [] }
		};
		const result = migrateProjectDocument(project);
		expect(result.project.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
		expect(result.project.schemaFamily).toBe('openpost');
		expect(unsupportedProjectSchemaVersion(result.project)).toBeNull();
		expect(result.project.timeline?.compositions).toEqual([]);
		expect(result.project.timeline?.topLevelSequenceIds).toEqual([]);
	});

	it('repairs a sequence duration that ends before its content', () => {
		const project: Project = {
			id: 'project',
			name: 'Sequences',
			description: '',
			createdAt: 1,
			updatedAt: 1,
			duration: 1,
			schemaVersion: 2,
			metadata: { width: 1920, height: 1080, fps: 30 },
			timeline: {
				tracks: [],
				items: [],
				compositions: [
					{
						id: 'sequence',
						name: 'Sequence',
						items: [
							{
								id: 'clip',
								trackId: 'video',
								from: 15,
								durationInFrames: 30,
								label: 'Clip',
								type: 'video'
							}
						],
						tracks: [],
						transitions: [],
						fps: 30,
						width: 1920,
						height: 1080,
						durationInFrames: 10
					}
				]
			}
		};
		const result = migrateProjectDocument(project);
		expect(result.project.timeline?.compositions?.[0]?.durationInFrames).toBe(45);
	});

	it('keeps unknown future projects out of the writable editor', () => {
		const project: Project = {
			id: 'project',
			name: 'Future',
			description: '',
			createdAt: 1,
			updatedAt: 1,
			duration: 1,
			schemaVersion: 999,
			schemaFamily: 'openpost',
			metadata: { width: 1920, height: 1080, fps: 30 },
			timeline: { tracks: [], items: [] }
		};
		const result = migrateProjectDocument(project);
		expect(result.warnings.some((warning) => warning.code === 'FUTURE_SCHEMA')).toBe(true);
		expect(unsupportedProjectSchemaVersion(result.project)).toBe(999);
	});
});
