/*
 * Compiles a shader and times test frames in a context of its own, which is
 * thrown away. A shader that upsets the driver cannot take the editor's
 * preview with it.
 */
import { m } from '#lib/paraglide/messages.js';
import { explainCompileLog } from './glsl-check';
import { parameterUniforms } from './parameters';
import type { CheckedShaderDefinition } from './schema';
import { fragmentSource } from './shader-source';
import { ShaderCompileError, TransitionShaderRunner } from './transition-shader';
import type { DefinitionProblem } from './types';

const WIDTH = 320;
const HEIGHT = 180;
/** A full HD frame has 36 times the pixels, so this is about two seconds for each one. */
const MAX_TEST_FRAME_MS = 60;
const MOMENTS = [0.5, 0.25, 0.75] as const;
const TRIES_PER_MOMENT = 3;

export type ShaderVerdict =
	| { ok: true; milliseconds: number }
	| { ok: false; problems: DefinitionProblem[] };

function testPicture(from: string, to: string): OffscreenCanvas {
	const canvas = new OffscreenCanvas(WIDTH, HEIGHT);
	const context = canvas.getContext('2d')!;
	const gradient = context.createLinearGradient(0, 0, WIDTH, HEIGHT);
	gradient.addColorStop(0, from);
	gradient.addColorStop(1, to);
	context.fillStyle = gradient;
	context.fillRect(0, 0, WIDTH, HEIGHT);
	return canvas;
}

const verdicts = new Map<string, ShaderVerdict>();

export function vetShader(definition: CheckedShaderDefinition): ShaderVerdict {
	const source = fragmentSource(definition);
	const known = verdicts.get(source);
	if (known) return known;
	const verdict = runTest(definition, source);
	verdicts.set(source, verdict);
	return verdict;
}

function runTest(definition: CheckedShaderDefinition, source: string): ShaderVerdict {
	let runner: TransitionShaderRunner;
	try {
		runner = new TransitionShaderRunner();
	} catch {
		return {
			ok: false,
			problems: [{ message: m.video_editor_definition_error_no_webgl() }]
		};
	}
	try {
		const from = testPicture('#203a72', '#f0b35a');
		const to = testPicture('#7a2f4b', '#9fe0c8');
		const uniformsFor = (progress: number) => ({
			...parameterUniforms(definition.parameters, {}),
			op_progress: progress,
			op_time: progress * 2,
			op_width: WIDTH,
			op_height: HEIGHT
		});
		// The first frame also compiles, which happens once and does not slow playback.
		runner.draw(source, from, to, WIDTH, HEIGHT, uniformsFor(MOMENTS[0]));
		runner.finish();
		let slowest = 0;
		for (const progress of MOMENTS) {
			const uniforms = uniformsFor(progress);
			// Judge each moment by its quickest try so a busy computer does not refuse a good shader.
			let best = Number.POSITIVE_INFINITY;
			for (let attempt = 0; attempt < TRIES_PER_MOMENT; attempt++) {
				const start = performance.now();
				runner.draw(source, from, to, WIDTH, HEIGHT, uniforms);
				runner.finish();
				const elapsed = performance.now() - start;
				if (elapsed > MAX_TEST_FRAME_MS * 20) throw new Error('slow');
				if (elapsed < best) best = elapsed;
				if (best <= MAX_TEST_FRAME_MS) break;
			}
			if (best > MAX_TEST_FRAME_MS) {
				return {
					ok: false,
					problems: [{ message: m.video_editor_definition_error_slow() }]
				};
			}
			if (best > slowest) slowest = best;
		}
		return { ok: true, milliseconds: slowest };
	} catch (error) {
		return {
			ok: false,
			problems:
				error instanceof ShaderCompileError
					? explainCompileLog(error.log)
					: [{ message: m.video_editor_definition_error_slow() }]
		};
	} finally {
		runner.dispose();
	}
}
