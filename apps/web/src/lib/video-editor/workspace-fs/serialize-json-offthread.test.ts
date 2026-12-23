import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createBlankProject } from '../project/defaults';

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

beforeEach(() => {
	vi.resetModules();
	vi.useFakeTimers();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it('still encodes a project when the worker never answers', async () => {
	const terminate = vi.fn();
	vi.stubGlobal(
		'Worker',
		class {
			postMessage = vi.fn();
			terminate = terminate;
		}
	);
	const { serializeJsonOffthread } = await import('./serialize-json-offthread');
	const project = createBlankProject('Saved anyway');
	const save = serializeJsonOffthread(project);
	await vi.advanceTimersByTimeAsync(5000);
	expect(JSON.parse(text(await save))).toEqual(JSON.parse(JSON.stringify(project)));
	expect(terminate).toHaveBeenCalledOnce();
	// Later saves do not wait for a worker that is known to be stuck.
	expect(JSON.parse(text(await serializeJsonOffthread(project))).name).toBe('Saved anyway');
});

it('still encodes a project that the worker cannot receive', async () => {
	vi.stubGlobal(
		'Worker',
		class {
			postMessage() {
				throw new DOMException('Not cloneable', 'DataCloneError');
			}
			terminate() {}
		}
	);
	const { serializeJsonOffthread } = await import('./serialize-json-offthread');
	const project = createBlankProject('Not cloneable');
	expect(JSON.parse(text(await serializeJsonOffthread(project))).name).toBe('Not cloneable');
});
