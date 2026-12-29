import { expect, it, vi, describe } from 'vitest';
import { readFile } from 'node:fs/promises';
import { renderVideoEdit } from './editor';
import { probeVideo } from './prepare';
import {
	createStreamingOutputTarget,
	createStreamingWritableLifecycle,
	type StreamingFileWritable
} from './stream-target';
import type { StreamTargetChunk } from 'mediabunny';

describe('cancelling an edit', () => {
	it('removes the empty partial when opening its writable fails', async () => {
		const removeEntry = vi.fn(async () => {});
		const directory = {
			getDirectoryHandle: async () => directory,
			getFileHandle: async () => ({
				createWritable: async () => {
					throw new Error('quota');
				}
			}),
			removeEntry,
			async *entries() {}
		};
		vi.stubGlobal('navigator', { storage: { getDirectory: async () => directory } });
		await expect(createStreamingOutputTarget()).rejects.toThrow('quota');
		expect(removeEntry).toHaveBeenCalledWith(expect.stringMatching(/^render-.*\.partial$/));
	});

	it('honors cancellation before inspecting a video file', async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(
			probeVideo(new File([], 'cancelled.mp4', { type: 'video/mp4' }), controller.signal)
		).rejects.toMatchObject({ name: 'AbortError' });
	});

	it.each(['inspect', 'edit'] as const)(
		'cancels %s while the source read is pending',
		async (operation) => {
			const entered = Promise.withResolvers<void>();
			const release = Promise.withResolvers<void>();
			class DelayedBlob extends Blob {
				override stream(): ReadableStream<Uint8Array<ArrayBuffer>> {
					const source = super.arrayBuffer();
					let cancelled = false;
					return new ReadableStream({
						async start(controller) {
							entered.resolve();
							await release.promise;
							const bytes = await source;
							if (cancelled) return;
							controller.enqueue(new Uint8Array(bytes));
							controller.close();
						},
						cancel() {
							cancelled = true;
						}
					});
				}
			}
			class DelayedFile extends File {
				override slice(start?: number, end?: number, type?: string): Blob {
					return new DelayedBlob([super.slice(start, end, type)]);
				}
			}
			const fixture = await readFile(
				new URL(
					'../../../../../tests/app/fixtures/product-screenshots/study-sos-demo.mp4',
					import.meta.url
				)
			);
			const source = new DelayedFile([new Uint8Array(fixture)], 'video.mp4', {
				type: 'video/mp4'
			});
			const controller = new AbortController();
			let outcome: Error | 'completed' | undefined;
			const work =
				operation === 'inspect'
					? probeVideo(source, controller.signal)
					: renderVideoEdit(
							source,
							{
								version: 1,
								trim: { startSeconds: 0, endSeconds: 1 },
								crop: null
							},
							() => undefined,
							controller.signal
						);
			const settled = work.then(
				() => {
					outcome = 'completed';
				},
				(error: Error) => {
					outcome = error;
				}
			);
			try {
				await entered.promise;
				controller.abort();
				await expect.poll(() => outcome).toMatchObject({ name: 'AbortError' });
			} finally {
				release.resolve();
				await settled;
			}
		}
	);

	it('releases streaming output without an unhandled error when an active edit is cancelled', async () => {
		const abort = vi.fn(async () => undefined);
		const removeEntry = vi.fn(async () => undefined);
		const directory = {
			getDirectoryHandle: async () => directory,
			getFileHandle: async () => ({
				createWritable: async () => ({
					write: async () => undefined,
					close: async () => undefined,
					abort
				})
			}),
			removeEntry,
			async *entries() {}
		};
		vi.stubGlobal('navigator', {
			storage: { getDirectory: async () => directory }
		});
		try {
			const source = new File(
				[
					new Uint8Array(
						await readFile(
							new URL(
								'../../../../../tests/app/fixtures/product-screenshots/study-sos-demo.mp4',
								import.meta.url
							)
						)
					)
				],
				'video.mp4',
				{ type: 'video/mp4' }
			);
			const controller = new AbortController();
			await expect(
				renderVideoEdit(
					source,
					{ version: 1, trim: { startSeconds: 0, endSeconds: 1 }, crop: null },
					() => controller.abort(),
					controller.signal
				)
			).rejects.toMatchObject({ name: 'AbortError' });
			expect(abort).toHaveBeenCalledOnce();
			expect(removeEntry).toHaveBeenCalledOnce();
			await new Promise((resolve) => setTimeout(resolve, 0));
		} finally {
			vi.unstubAllGlobals();
		}
	});
});

describe('writing the output', () => {
	interface Deferred<T> {
		promise: Promise<T>;
		resolve(value: T): void;
		reject(reason: Error): void;
	}

	function deferred<T = void>(): Deferred<T> {
		let resolve!: (value: T) => void;
		let reject!: (reason: Error) => void;
		const promise = new Promise<T>((nextResolve, nextReject) => {
			resolve = nextResolve;
			reject = nextReject;
		});
		return { promise, resolve, reject };
	}

	function createWritable(overrides: Partial<StreamingFileWritable> = {}): StreamingFileWritable {
		return {
			write: vi.fn(async () => undefined),
			close: vi.fn(async () => undefined),
			abort: vi.fn(async () => undefined),
			...overrides
		};
	}

	function chunk(position = 0) {
		return {
			type: 'write',
			position,
			data: new Uint8Array([1, 2, 3])
		} satisfies StreamTargetChunk;
	}

	describe('streaming writable lifecycle', () => {
		it('does not deliver a file cancelled while reading the closed output', async () => {
			const controller = new AbortController();
			const stored = deferred<File>();
			const lifecycle = createStreamingWritableLifecycle(
				createWritable(),
				() => stored.promise,
				async () => {},
				controller.signal
			);
			await lifecycle.writable.getWriter().close();
			const result = lifecycle.file('export.webm', 'video/webm');
			await Promise.resolve();
			controller.abort();
			stored.resolve(new File(['ready'], 'video.webm'));
			await expect(result).rejects.toMatchObject({ name: 'AbortError' });
		});

		it('waits for close before exposing the completed file', async () => {
			const close = deferred();
			const stored = new File(['done'], 'stored.webm', { type: 'video/webm' });
			const writable = createWritable({ close: vi.fn(() => close.promise) });
			const lifecycle = createStreamingWritableLifecycle(
				writable,
				async () => stored,
				async () => undefined
			);
			const writer = lifecycle.writable.getWriter();
			await writer.write(chunk());
			const closePromise = writer.close();
			let exposed = false;
			const filePromise = lifecycle.file('export.webm', 'video/webm').then((file) => {
				exposed = true;
				return file;
			});
			await Promise.resolve();
			expect(exposed).toBe(false);
			close.resolve();
			await closePromise;
			const file = await filePromise;
			expect(await file.text()).toBe('done');
			expect(file.type).toBe('video/webm');
			expect(writable.abort).not.toHaveBeenCalled();
		});

		it('aborts once and preserves the write failure', async () => {
			const failure = new Error('write failed');
			const writable = createWritable({
				write: vi.fn(async () => Promise.reject(failure))
			});
			const lifecycle = createStreamingWritableLifecycle(
				writable,
				async () => new File(['partial'], 'partial.webm'),
				async () => undefined
			);
			const writer = lifecycle.writable.getWriter();
			await expect(writer.write(chunk())).rejects.toBe(failure);
			await expect(lifecycle.file('export.webm', 'video/webm')).rejects.toBe(failure);
			expect(writable.abort).toHaveBeenCalledTimes(1);
		});

		it('does not hang when cancellation races a pending write', async () => {
			const write = deferred();
			const writeStarted = deferred();
			const abort = deferred();
			const controller = new AbortController();
			const writable = createWritable({
				write: vi.fn(async () => {
					writeStarted.resolve();
					await write.promise;
				}),
				abort: vi.fn(() => abort.promise)
			});
			const lifecycle = createStreamingWritableLifecycle(
				writable,
				async () => new File(['partial'], 'partial.webm'),
				async () => undefined,
				controller.signal
			);
			const writer = lifecycle.writable.getWriter();
			const writePromise = writer.write(chunk());
			await writeStarted.promise;
			controller.abort(new DOMException('cancelled', 'AbortError'));
			const fileResult = lifecycle.file('export.webm', 'video/webm').then(
				() => null,
				(error: Error) => error
			);
			abort.resolve();
			write.resolve();
			await expect(writePromise).resolves.toBeUndefined();
			expect(await fileResult).toMatchObject({ name: 'AbortError' });
			expect(writable.abort).toHaveBeenCalledTimes(1);
		});
	});
});
