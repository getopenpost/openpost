import { describe, expect, it } from 'vitest';
import { CURRENT_SCHEMA_VERSION, getMigrationsToApply } from './migrations';
import { createBlankProject, migrateProjectDocument } from './defaults';
import { resolveAnimatedItemAt } from '../timeline/animated-properties';
import type { TimelineItem, Project } from './types';
import type { LegacyLiveMotionItem } from './legacy-live-motion/types';
import { unsupportedProjectSchemaVersion } from './project-editability';
import { migrateLegacyEasing, migrateProjectEasings } from './easing-migration';
import { evaluateEasing } from '../timeline/easing';

describe('project migration registry', () => {
	it('opens v16 projects without adding demo state', () => {
		const project = createBlankProject();
		project.schemaVersion = 16;
		const migrated = migrateProjectDocument(project).project;
		expect(migrated.schemaVersion).toBe(CURRENT_SCHEMA_VERSION);
		expect(migrated.timeline?.pointerTracks).toBeUndefined();
		expect(migrated.timeline?.items).toEqual(project.timeline?.items);
	});
	it('fails closed when a target version has no migration', () => {
		expect(() => getMigrationsToApply(CURRENT_SCHEMA_VERSION, CURRENT_SCHEMA_VERSION + 1)).toThrow(
			`Missing project migration for schema ${CURRENT_SCHEMA_VERSION + 1}`
		);
	});

	it('rewrites retired Iris and Shape transitions on the timeline and in compositions', () => {
		const project = createBlankProject();
		const base = {
			type: 'crossfade',
			durationInFrames: 12,
			fromItemId: 'a',
			toItemId: 'b'
		} as const;
		project.schemaVersion = 13;
		project.timeline!.transitions = [
			{
				...base,
				id: 'iris',
				presentation: 'squareIris',
				properties: { edgeSoftness: 4 }
			},
			{ ...base, id: 'plain', presentation: 'iris' },
			{ ...base, id: 'fade', presentation: 'fade' },
			{ ...base, id: 'dissolve', presentation: 'nonAdditiveDissolve' }
		];
		project.timeline!.compositions = [
			{
				id: 'composition',
				name: 'Nested',
				items: [],
				tracks: [],
				transitions: [{ ...base, id: 'star', presentation: 'triangleLeftShape' }],
				fps: 30,
				width: 1920,
				height: 1080,
				durationInFrames: 60
			}
		];

		const migrated = getMigrationsToApply(13, 14)[0]!.migrate(project);

		expect(migrated.timeline!.transitions).toEqual([
			{
				...base,
				id: 'iris',
				presentation: 'iris',
				properties: { edgeSoftness: 4, shape: 'square' }
			},
			{ ...base, id: 'plain', presentation: 'iris' },
			{ ...base, id: 'fade', presentation: 'fade' },
			{ ...base, id: 'dissolve', presentation: 'dissolve' }
		]);
		expect(migrated.timeline!.compositions![0]!.transitions).toEqual([
			{
				...base,
				id: 'star',
				presentation: 'shapeReveal',
				properties: { shape: 'triangleLeft' }
			}
		]);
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

	it('converts retired CSS-filter effects to GPU effects and leaves GPU effects alone', () => {
		const project = createBlankProject();
		project.schemaVersion = 12;
		const trackId = project.timeline!.tracks[0]!.id;
		const gpu = {
			type: 'gpu' as const,
			id: 'keep',
			enabled: true,
			effectId: 'gpu-vignette',
			params: { amount: 0.4 }
		};
		// SAFETY: Schema 11 documents stored CSS-shaped effects the current type no longer names.
		const legacy = (id: string, type: string, amount: number, enabled = true) =>
			({ id, enabled, type, amount }) as never;
		const base = {
			trackId,
			from: 0,
			durationInFrames: 30,
			label: 'Clip',
			type: 'video' as const
		};
		project.timeline!.items = [
			{
				...base,
				id: 'video',
				effects: [
					legacy('b', 'brightness', 1.2),
					legacy('c', 'contrast', 1.5),
					legacy('s', 'saturation', 1.4),
					legacy('h', 'hue-rotate', 90),
					legacy('sp', 'sepia', 0.5, false),
					legacy('g', 'grayscale', 1),
					legacy('i', 'invert', 1),
					legacy('bl', 'blur', 4),
					gpu
				]
			}
		];
		project.timeline!.compositions = [
			// SAFETY: Only the fields the migration reads are populated.
			{
				id: 'comp',
				name: 'Comp',
				width: 1280,
				height: 720,
				tracks: [],
				items: [{ ...base, id: 'nested', effects: [legacy('n', 'blur', 30)] }],
				transitions: []
			} as never
		];

		let migrated = project;
		for (const migration of getMigrationsToApply(12, 13)) migrated = migration.migrate(migrated);

		const gpuEffect = (
			id: string,
			effectId: string,
			params: Record<string, number>,
			enabled = true
		) => ({
			type: 'gpu',
			id,
			enabled,
			effectId,
			params
		});
		// Expected values come from the shader definitions: brightness adds to rgb
		// (0.5 * 1.2 = 0.5 + 0.1), hue shift is in turns, and gaussian blur uses
		// sigma = radius / 3 with a 50 maximum.
		expect(migrated.timeline!.items[0]?.effects).toEqual([
			gpuEffect('b', 'gpu-brightness', { amount: 0.1 }),
			gpuEffect('c', 'gpu-contrast', { amount: 1.5 }),
			gpuEffect('s', 'gpu-saturation', { amount: 1.4 }),
			gpuEffect('h', 'gpu-hue-shift', { shift: 0.25 }),
			gpuEffect('sp', 'gpu-sepia', { amount: 0.5 }, false),
			gpuEffect('g', 'gpu-grayscale', { amount: 1 }),
			gpuEffect('i', 'gpu-invert', {}),
			gpuEffect('bl', 'gpu-gaussian-blur', { radius: 12 }),
			gpu
		]);
		expect(migrated.timeline!.compositions![0]!.items[0]?.effects).toEqual([
			gpuEffect('n', 'gpu-gaussian-blur', { radius: 50 })
		]);
	});

	it('opens Motion compositions as nested sequences that render the same', () => {
		const project = createBlankProject();
		project.schemaVersion = 15;
		const motionScene = {
			id: 'scene',
			name: 'Lower third',
			editorKind: 'composite-2d',
			items: [],
			tracks: [],
			transitions: [],
			fps: 25,
			width: 1080,
			height: 1920,
			durationInFrames: 125,
			backgroundColor: '#00000000',
			compositionControls: { version: 1 as const, controls: [] }
		};
		project.timeline!.compositions = [motionScene];

		const migrated = getMigrationsToApply(15, 16)[0]!.migrate(project);

		const { editorKind: _removed, ...sequence } = motionScene;
		expect(migrated.timeline!.compositions).toEqual([sequence]);
	});

	it('bakes expressions, property links and live behaviours into keyframes that render the same', () => {
		const project = createBlankProject();
		project.schemaVersion = 15;
		const fps = project.metadata.fps;
		const trackId = project.timeline!.tracks[0]!.id;
		const shape = (id: string, extra: Partial<LegacyLiveMotionItem>): TimelineItem => ({
			id,
			type: 'shape',
			shapeType: 'rectangle',
			label: id,
			trackId,
			from: 0,
			durationInFrames: 60,
			transform: { x: 0, y: 0, width: 200, height: 100, rotation: 0, opacity: 1 },
			...extra
		});
		const leader = shape('leader', {
			keyframes: {
				x: { frames: [0, 30], values: [0, 300], easings: ['linear', 'linear'] }
			}
		});
		const legacy = {
			follower: {
				propertyLinks: [
					{
						type: 'link',
						targetProperty: 'x',
						sourceItemId: 'leader',
						sourceProperty: 'x',
						enabled: true,
						timeOffsetFrames: 0
					}
				],
				expressions: [
					{ type: 'expression', targetProperty: 'rotation', source: 'time * 20', enabled: true }
				]
			},
			swaying: {
				motionModifiers: [
					{
						version: 2,
						id: 'sway',
						type: 'sway',
						enabled: true,
						amplitude: 1,
						frequency: 0.5,
						phaseFrames: 0,
						seed: 1
					}
				]
			}
		} satisfies Record<'follower' | 'swaying', Partial<LegacyLiveMotionItem>>;
		project.timeline!.items = [
			leader,
			shape('follower', legacy.follower),
			shape('swaying', legacy.swaying)
		];

		const migrated = getMigrationsToApply(15, 16)[0]!.migrate(project);
		const items = migrated.timeline!.items;
		const at = (id: string, frame: number) =>
			resolveAnimatedItemAt(
				items.find((item) => item.id === id)!,
				frame
			).transform!;

		for (const item of items) {
			expect(item).not.toHaveProperty('propertyLinks');
			expect(item).not.toHaveProperty('expressions');
			expect(item).not.toHaveProperty('motionModifiers');
		}
		// The follower copies the leader's x (0 to 300 over 30 frames, then held).
		expect(at('follower', 15).x).toBeCloseTo(150, 2);
		expect(at('follower', 45).x).toBeCloseTo(300, 2);
		// rotation = time * 20 degrees, a straight line, so two keys are enough.
		expect(at('follower', 45).rotation).toBeCloseTo((45 / fps) * 20, 2);
		expect(items.find((item) => item.id === 'follower')!.keyframes?.rotation?.frames).toEqual([
			0, 59
		]);
		// Sway: 4 degrees * amplitude * sin(2 pi * frequency * time).
		for (const frame of [7, 20, 33]) {
			// Within the bake's 0.05 degree tolerance.
			expect(
				Math.abs(at('swaying', frame).rotation! - 4 * Math.sin(2 * Math.PI * 0.5 * (frame / fps)))
			).toBeLessThanOrEqual(0.05);
		}
	});
});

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

describe('easing compatibility', () => {
	// Pre-schema-15 curves, written out independently of the production code.
	const legacy = {
		'ease-in': (p: number) => p * p,
		'ease-out': (p: number) => p * (2 - p),
		'ease-in-out': (p: number) => (p < 0.5 ? 2 * p * p : -1 + (4 - 2 * p) * p)
	};

	function maxDifference(label: keyof typeof legacy, tolerance: number): number {
		const migrated = migrateLegacyEasing(label, null);
		let worst = 0;
		for (let step = 0; step <= 200; step++) {
			const p = step / 200;
			worst = Math.max(
				worst,
				Math.abs(evaluateEasing(p, migrated.easing, migrated.easingConfig) - legacy[label](p))
			);
		}
		expect(worst).toBeLessThan(tolerance);
		return worst;
	}

	describe('legacy easing migration', () => {
		it('keeps the old quadratic curves as custom beziers', () => {
			maxDifference('ease-in', 1e-5);
			maxDifference('ease-out', 1e-5);
			maxDifference('ease-in-out', 0.0035);
			expect(migrateLegacyEasing('ease-in', null).easing).toBe('cubic-bezier');
		});

		it('names stored beziers that are exactly a named curve', () => {
			expect(
				migrateLegacyEasing('ease-in', {
					type: 'cubic-bezier',
					bezier: { x1: 0.42, y1: 0, x2: 1, y2: 1 }
				})
			).toEqual({ easing: 'ease-in' });
			expect(
				migrateLegacyEasing('cubic-bezier', {
					type: 'cubic-bezier',
					bezier: { x1: 0.16, y1: 1, x2: 0.3, y2: 1 }
				})
			).toEqual({ easing: 'snappy' });
			expect(migrateLegacyEasing('cubic-bezier', null)).toEqual({ easing: 'smooth' });
		});

		it('keeps any other bezier or spring exactly', () => {
			const bezier = { x1: 0.7, y1: 0, x2: 0.84, y2: 0 };
			expect(migrateLegacyEasing('cubic-bezier', { type: 'cubic-bezier', bezier })).toEqual({
				easing: 'cubic-bezier',
				easingConfig: { type: 'cubic-bezier', bezier }
			});
			// The old config won over the label: a spring config under a bezier label stays a spring.
			const spring = { tension: 220, friction: 18, mass: 0.9 };
			expect(migrateLegacyEasing('cubic-bezier', { type: 'spring', spring })).toEqual({
				easing: 'spring',
				easingConfig: { type: 'spring', spring }
			});
			expect(migrateLegacyEasing('hold', null)).toEqual({ easing: 'hold' });
			expect(migrateLegacyEasing(undefined, null)).toEqual({ easing: 'linear' });
		});

		it('migrates every keyframe store in the project', () => {
			const item = {
				id: 'clip',
				trackId: 't',
				from: 0,
				durationInFrames: 30,
				label: '',
				type: 'video',
				keyframes: {
					opacity: {
						frames: [0, 10, 20],
						values: [0, 1, 0],
						easings: ['ease-in-out', 'hold', 'linear']
					}
				},
				speedRamp: [
					{ id: 's1', sourceFrame: 0, speed: 1, easing: 'ease-out' },
					{ id: 's2', sourceFrame: 20, speed: 2, easing: 'linear' }
				]
			};
			const stored = {
				timeline: { tracks: [], items: [item], compositions: [] },
				animationPresets: [
					{
						id: 'preset',
						name: 'Preset',
						sourceItemType: 'video',
						properties: [
							{
								property: 'opacity',
								keyframes: [{ id: 'k', frame: 0, value: 0, easing: 'ease-in' }]
							}
						],
						effects: [],
						sourceDurationInFrames: 30,
						createdAt: 0
					}
				]
			};
			// Saved projects arrive as JSON with the pre-15 easing labels.
			const project: Project = JSON.parse(JSON.stringify(stored));
			const migrated = migrateProjectEasings(project);
			const migratedItem = migrated.timeline!.items[0]!;
			expect(migratedItem.keyframes?.opacity?.easings).toEqual(['cubic-bezier', 'hold', 'linear']);
			expect(migratedItem.keyframes?.opacity?.easingConfigs?.[0]?.bezier).toBeDefined();
			expect(migratedItem.speedRamp?.[0]).toMatchObject({
				easing: 'cubic-bezier',
				easingConfig: { type: 'cubic-bezier' }
			});
			expect(migrated.animationPresets?.[0]?.properties[0]?.keyframes[0]?.easing).toBe(
				'cubic-bezier'
			);
		});
	});

	describe('named easing curves', () => {
		it('start at 0, end at 1 and hold until the next key', () => {
			for (const easing of ['linear', 'smooth', 'snappy', 'overshoot', 'bouncy-spring'] as const) {
				expect(evaluateEasing(0, easing)).toBe(0);
				expect(evaluateEasing(1, easing)).toBe(1);
			}
			expect(evaluateEasing(0.99, 'hold')).toBe(0);
			expect(evaluateEasing(0.5, 'smooth')).toBeCloseTo(0.5, 6);
			expect(evaluateEasing(0.5, 'ease-in')).toBeLessThan(0.5);
			expect(evaluateEasing(0.5, 'ease-out')).toBeGreaterThan(0.5);
		});

		it('lets springs overshoot more as they get bouncier', () => {
			const peak = (easing: 'gentle-spring' | 'bouncy-spring' | 'wobbly-spring') =>
				Math.max(...Array.from({ length: 101 }, (_, step) => evaluateEasing(step / 100, easing)));
			expect(peak('gentle-spring')).toBeLessThan(peak('bouncy-spring'));
			expect(peak('bouncy-spring')).toBeLessThan(peak('wobbly-spring'));
		});
	});
});
