import { expect, it } from 'vitest';
import { getGpuEffectDefaultParams, gpuEffectMoves } from './registry';

function moves(id: string, params: Record<string, number> = {}): boolean {
	return gpuEffectMoves(id, { ...getGpuEffectDefaultParams(id), ...params });
}

it('knows which effects change on their own over a still picture', () => {
	expect(moves('gpu-scanlines', { speed: 1 })).toBe(true);
	expect(moves('gpu-grain')).toBe(true);
	expect(moves('gpu-vhs')).toBe(true);
	expect(moves('gpu-hue-shift', { flow: 1 })).toBe(true);
	expect(moves('gpu-hue-shift', { flow: 0 })).toBe(false);
	expect(moves('gpu-curves')).toBe(false);
	expect(moves('gpu-gaussian-blur')).toBe(false);
});
