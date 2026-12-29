import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MicRecorderOptions } from '#lib/video-editor/recorder/mic-recorder.ts';
import type { KeptRecording, RecordingStore } from './recordings.ts';
import { VoiceSession, type VoiceEngine } from './session.svelte.ts';

const OWNER = 'person:workspace';

/** What this browser remembers. It outlives a session, as it outlives a page. */
class Browser implements RecordingStore {
	recordings = new Map<string, KeptRecording>();
	chunks = new Map<string, string[]>();
	held = new Set<string>();
	add = async (recording: KeptRecording) => void this.recordings.set(recording.id, recording);
	append = async (id: string, chunk: Blob) =>
		void this.chunks.set(id, [...(this.chunks.get(id) ?? []), await chunk.text()]);
	update = async (id: string, change: Partial<KeptRecording>) => {
		const current = this.recordings.get(id);
		if (current) this.recordings.set(id, { ...current, ...change });
	};
	audio = async ({ id }: KeptRecording) => new Blob(this.chunks.get(id) ?? []);
	waiting = async (owner: string) =>
		[...this.recordings.values()].filter(
			(recording) => recording.owner === owner && !this.held.has(recording.id)
		);
	remove = async (id: string) => {
		this.recordings.delete(id);
		this.chunks.delete(id);
	};
	hold = (id: string) => {
		this.held.add(id);
		return () => void this.held.delete(id);
	};
}

class FakeRecorder {
	options: MicRecorderOptions = {};
	cancelled = false;
	private said: string[] = [];
	constructor(private readonly permission: Promise<void> = Promise.resolve()) {}
	start = async (options: MicRecorderOptions) => {
		await this.permission;
		this.options = options;
	};
	hear(words: string) {
		this.said.push(words);
		this.options.onLevel?.(0.3);
		this.options.onChunk?.(new Blob([words]));
	}
	stop = async () => ({
		blob: new Blob(this.said),
		mimeType: 'audio/webm',
		durationMs: this.said.length * 1000
	});
	cancel = () => void (this.cancelled = true);
	elapsedMs = () => this.said.length * 1000;
}

function field(name = 'composer') {
	const landed: string[] = [];
	return {
		name,
		landed,
		insert(text: string) {
			landed.push(text);
			return true;
		}
	};
}

/** Writes back what the recording says, once the model is there. */
function engine(options: { ready: boolean }) {
	const calls = { downloads: 0, finish: () => {}, fail: () => {} };
	const voice: VoiceEngine = {
		model: async () => ({ ready: options.ready, bytes: 200 }),
		write: async (audio, { signal, onDownload }) => {
			if (!options.ready) {
				calls.downloads += 1;
				onDownload({ received: 50, total: 200 });
				await new Promise<void>((resolve, reject) => {
					calls.finish = resolve;
					calls.fail = () => reject(new Error('Failed to fetch'));
					signal.addEventListener('abort', () => reject(new DOMException('', 'AbortError')));
				});
				options.ready = true;
				onDownload({ received: 200, total: 200 });
			}
			return audio.text();
		}
	};
	return { voice, calls };
}

let browser: Browser;
let recorders: FakeRecorder[];
let permission: Promise<void> | undefined;

function session(voice: VoiceEngine, owner = () => OWNER) {
	return new VoiceSession({
		createRecorder: () => {
			const recorder = new FakeRecorder(permission);
			recorders.push(recorder);
			return recorder;
		},
		engine: voice,
		store: browser,
		owner
	});
}
const settled = () => vi.advanceTimersByTimeAsync(5);

beforeEach(() => {
	vi.useFakeTimers();
	browser = new Browser();
	recorders = [];
	permission = undefined;
});
afterEach(() => vi.useRealTimers());

describe('VoiceSession', () => {
	it('stops at the recording limit even without another meter frame', async () => {
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		await voice.start(composer);
		recorders[0].hear('Done.');
		await vi.advanceTimersByTimeAsync(15 * 60 * 1000);
		expect(voice.phase).toBe('idle');
		expect(composer.landed).toEqual(['Done.']);
	});

	it('ignores a discarded stop and interruption after a new recording starts', async () => {
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		await voice.start(composer);
		recorders[0].hear('Never send this.');
		const stopping = voice.stop();
		voice.discard();
		await voice.start(composer);
		await stopping;
		recorders[1].hear('Only this.');
		recorders[0].options.onInterrupted?.();
		await settled();
		expect(voice.phase).toBe('listening');
		await voice.stop();
		expect(composer.landed).toEqual(['Only this.']);
	});

	it('releases the microphone if permission arrives in another workspace', async () => {
		let owner = OWNER;
		const voice = session(engine({ ready: true }).voice, () => owner);
		const starting = voice.start(field());
		owner = 'person:other';
		await starting;
		expect(recorders[0].cancelled).toBe(true);
		expect(voice.phase).toBe('idle');
	});

	it('keeps speech for its original workspace when a download finishes elsewhere', async () => {
		let owner = OWNER;
		const { voice: local, calls } = engine({ ready: false });
		const voice = session(local, () => owner);
		const composer = field();
		await voice.start(composer);
		recorders[0].hear('Private notes.');
		await voice.stop();
		const writing = voice.write(true);
		await settled();
		owner = 'person:other';
		calls.finish();
		await writing;
		expect(composer.landed).toEqual([]);
		expect(voice.phase).toBe('idle');
		expect(await browser.waiting(OWNER)).toHaveLength(1);
	});

	it('leaves transcription retryable if the engine aborts independently', async () => {
		const local = engine({ ready: true }).voice;
		const voice = session({
			...local,
			write: async () => {
				throw new DOMException('', 'AbortError');
			}
		});
		const composer = field();
		await voice.start(composer);
		recorders[0].hear('Try again.');
		await voice.stop();
		expect([voice.phase, voice.failure]).toEqual(['failed', 'write']);
	});

	it('puts the words in the field and forgets the sound once the text is saved', async () => {
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		voice.attach(composer);
		await voice.start(composer);
		recorders[0].hear('Fresh out of the kiln.');
		await voice.stop();
		await settled();
		expect(composer.landed).toEqual(['Fresh out of the kiln.']);
		expect(voice.phase).toBe('idle');
		expect(browser.recordings.size).toBe(1);
		voice.saved(composer);
		await settled();
		expect(browser.recordings.size).toBe(0);
		expect(browser.chunks.size).toBe(0);
	});

	it('asks before the first download and keeps the recording while it runs', async () => {
		const { voice: local, calls } = engine({ ready: false });
		const voice = session(local);
		const composer = field();
		voice.attach(composer);
		await voice.start(composer);
		recorders[0].hear('Worth waiting for.');
		await voice.stop();
		expect(voice.phase).toBe('consent');
		expect(voice.bytes).toBe(200);
		expect(calls.downloads).toBe(0);
		const writing = voice.write(true);
		await settled();
		expect(voice.phase).toBe('downloading');
		expect(voice.download).toEqual({ received: 50, total: 200 });
		expect(browser.recordings.size).toBe(1);
		calls.finish();
		await writing;
		expect(composer.landed).toEqual(['Worth waiting for.']);

		// The model is here now, so the second recording is written at once.
		await voice.start(composer);
		recorders[1].hear('And again.');
		await voice.stop();
		expect(composer.landed).toEqual(['Worth waiting for.', 'And again.']);
		await settled();
		voice.saved(composer);
		await settled();
		expect(browser.recordings.size).toBe(0);
	});

	it('writes the same recording after a failed download', async () => {
		const { voice: local, calls } = engine({ ready: false });
		const voice = session(local);
		const composer = field();
		voice.attach(composer);
		await voice.start(composer);
		recorders[0].hear('Still here.');
		await voice.stop();
		const first = voice.write(true);
		await settled();
		calls.fail();
		await first;
		expect([voice.phase, voice.failure]).toEqual(['failed', 'download']);
		const second = voice.write(true);
		await settled();
		calls.finish();
		await second;
		expect(composer.landed).toEqual(['Still here.']);
	});

	it('gives up on a download that stops arriving, and keeps the recording', async () => {
		const voice = session(engine({ ready: false }).voice);
		const composer = field();
		voice.attach(composer);
		await voice.start(composer);
		recorders[0].hear('Still here.');
		await voice.stop();
		void voice.write(true);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(voice.phase).toBe('downloading');
		await vi.advanceTimersByTimeAsync(30_000);
		expect([voice.phase, voice.failure]).toEqual(['failed', 'download']);
		expect(browser.recordings.size).toBe(1);
	});

	it('offers an unfinished recording after a reload', async () => {
		const before = session(engine({ ready: true }).voice);
		const old = field();
		before.attach(old);
		await before.start(old);
		recorders[0].hear('Said before ');
		recorders[0].hear('the crash.');
		await settled();
		browser.held.clear();

		const after = session(engine({ ready: true }).voice);
		const composer = field();
		after.attach(composer);
		await settled();
		expect(after.phase).toBe('found');
		expect(after.recording?.seconds).toBe(2);
		await after.write();
		expect(composer.landed).toEqual(['Said before the crash.']);
	});

	it('forgets a recording that was cut off before it had any sound', async () => {
		const before = session(engine({ ready: true }).voice);
		await before.start(field());
		await settled();
		browser.held.clear();

		const after = session(engine({ ready: true }).voice);
		after.attach(field());
		await settled();
		expect(after.phase).toBe('idle');
		expect(browser.recordings.size).toBe(0);
	});

	it('does not offer what another tab is still recording', async () => {
		const other = session(engine({ ready: true }).voice);
		const theirs = field();
		await other.start(theirs);
		await settled();
		const here = session(engine({ ready: true }).voice);
		here.attach(field());
		await settled();
		expect(here.phase).toBe('idle');
	});

	it('says when the microphone is blocked and starts after it is allowed', async () => {
		permission = Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		await voice.start(composer);
		expect(voice.phase).toBe('blocked');
		expect(browser.recordings.size).toBe(0);
		permission = undefined;
		await voice.start(composer);
		expect(voice.phase).toBe('listening');
	});

	it('throws a recording away, also while the browser is still asking', async () => {
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		await voice.start(composer);
		recorders[0].hear('Never mind.');
		voice.discard();
		await settled();
		expect(recorders[0].cancelled).toBe(true);
		expect([voice.phase, browser.recordings.size]).toEqual(['idle', 0]);

		let allow = () => {};
		permission = new Promise((resolve) => (allow = resolve));
		const starting = voice.start(composer);
		voice.discard();
		allow();
		await starting;
		expect(recorders[1].cancelled).toBe(true);
		expect(voice.phase).toBe('idle');
		expect(composer.landed).toEqual([]);
	});

	it('hands the words to the field that is there when the first one closes', async () => {
		const voice = session(engine({ ready: true }).voice);
		const page = field('capture');
		const dialog = field('quick-note');
		voice.attach(page);
		voice.attach(dialog);
		await voice.start(dialog);
		recorders[0].hear('Closed too soon.');
		voice.detach(dialog, false);
		await settled();
		expect(dialog.landed).toEqual([]);
		expect(page.landed).toEqual(['Closed too soon.']);
	});

	it('finishes by itself when the microphone goes away', async () => {
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		await voice.start(composer);
		recorders[0].hear('Then the phone rang.');
		recorders[0].options.onInterrupted?.();
		await settled();
		expect(composer.landed).toEqual(['Then the phone rang.']);
	});

	it('does not write down a microphone that heard nothing', async () => {
		const voice = session(engine({ ready: true }).voice);
		const composer = field();
		await voice.start(composer);
		recorders[0].options.onLevel?.(0);
		await voice.stop();
		expect([voice.phase, voice.failure]).toEqual(['failed', 'silent']);
		expect(composer.landed).toEqual([]);
	});
});
