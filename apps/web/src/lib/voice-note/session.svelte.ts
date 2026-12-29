import type {
	MicRecorderOptions,
	MicRecorderResult
} from '#lib/video-editor/recorder/mic-recorder.ts';
import type { KeptRecording, RecordingStore } from './recordings.ts';

/** A text field that takes what someone says. */
export interface VoiceSurface {
	/** The same field after a reload has the same name. */
	name: string;
	/** Puts the words at the caret and selects them. False when the field cannot take them now. */
	insert: (text: string) => boolean;
}

interface Recorder {
	start: (options: MicRecorderOptions) => Promise<void>;
	stop: () => Promise<MicRecorderResult>;
	cancel: () => void;
	elapsedMs: () => number;
}

export interface DownloadProgress {
	received: number;
	total: number;
}

export interface VoiceEngine {
	/** Whether the speech model is on this device, and its download size. */
	model: () => Promise<{ ready: boolean; bytes: number }>;
	/** The text of a recording. Empty when there are no words in it. */
	write: (
		audio: Blob,
		options: {
			/** How long the recording is. */
			seconds: number;
			signal: AbortSignal;
			onDownload: (progress: DownloadProgress) => void;
		}
	) => Promise<string>;
}

export interface VoiceDependencies {
	createRecorder: () => Recorder;
	engine: VoiceEngine;
	store: RecordingStore;
	owner: () => string;
}

export type VoicePhase =
	| 'idle'
	/** The browser is asking for the microphone. */
	| 'asking'
	| 'listening'
	/** The recording waits for someone to agree to the download. */
	| 'consent'
	| 'downloading'
	| 'writing'
	/** A recording from before a reload, or words whose field had gone. */
	| 'found'
	| 'blocked'
	| 'failed';

/** Phases that own the row: the words are being said or written right now. */
const LIVE: readonly VoicePhase[] = ['asking', 'listening', 'writing'];

/** How long a download may go without a byte. */
const STALLED_MS = 40_000;
/** Louder than a muted or broken microphone, quieter than a whisper. */
const HEARD_LEVEL = 0.012;
const LONGEST_SECONDS = 15 * 60;

export type VoiceFailure = 'silent' | 'download' | 'write' | 'microphone';

/**
 * One recording at a time, from the press to the saved text. The recording is in the browser's
 * storage from its first second and leaves when its text is saved or someone throws it away.
 */
export class VoiceSession {
	phase = $state<VoicePhase>('idle');
	seconds = $state(0);
	/** Download size in bytes, while someone decides. */
	bytes = $state(0);
	download = $state.raw<DownloadProgress>({ received: 0, total: 0 });
	failure = $state<VoiceFailure>('write');
	cause = $state.raw<unknown>();
	recording = $state.raw<KeptRecording>();
	readonly live = $derived(LIVE.includes(this.phase));
	/** The microphone's latest level, from 0 to 1. Read by the meter on each frame. */
	level = 0;

	private readonly deps: VoiceDependencies;
	private owner: string;
	private limit: ReturnType<typeof setTimeout> | undefined;
	private surface = $state.raw<VoiceSurface>();
	private readonly mounted: VoiceSurface[] = [];
	private recorder: Recorder | undefined;
	private release = () => {};
	private work: AbortController | undefined;
	private writes: Promise<void> = Promise.resolve();
	/** The sound itself, for a browser that cannot keep it. */
	private audio: Blob | undefined;
	private heard = false;
	/** Recordings whose text is in a field and not saved yet. */
	private landed: { surface: string; ids: string[] } | undefined;

	constructor(deps: VoiceDependencies) {
		this.deps = deps;
		this.owner = deps.owner();
	}

	/** Leave the previous owner's sound in local recovery, never in the next field. */
	syncOwner() {
		const owner = this.deps.owner();
		if (owner === this.owner) return;
		this.owner = owner;
		this.landed = undefined;
		this.reset();
	}

	belongsTo(surface: VoiceSurface): boolean {
		return this.surface === surface;
	}

	/** A field appeared. It takes over a recording whose own field has gone. */
	attach(surface: VoiceSurface) {
		this.syncOwner();
		this.mounted.push(surface);
		if (this.surface) return;
		if (this.phase !== 'idle') this.surface = surface;
		else void this.find(surface);
	}

	/** A field went away. Listening goes on only when a new field takes over at once. */
	detach(surface: VoiceSurface, wordsAreSafe: boolean) {
		const index = this.mounted.indexOf(surface);
		if (index !== -1) this.mounted.splice(index, 1);
		if (wordsAreSafe && this.landed?.surface === surface.name) this.saved(surface);
		if (this.surface !== surface) return;
		this.surface = undefined;
		setTimeout(() => {
			if (this.surface) return;
			if (this.phase === 'asking' || this.phase === 'blocked') this.discard();
			else if (this.phase === 'listening') void this.stop();
			// The words go to the field that is still there, or wait for the next one.
			if (this.phase !== 'idle') this.surface = this.mounted.at(-1);
		});
	}

	async start(surface: VoiceSurface) {
		this.syncOwner();
		if (this.phase !== 'idle' && this.phase !== 'blocked' && this.phase !== 'failed') return;
		this.surface = surface;
		if (this.recording) return;
		this.phase = 'asking';
		this.seconds = 0;
		this.level = 0;
		this.heard = false;
		this.audio = undefined;
		const recorder = this.deps.createRecorder();
		this.recorder = recorder;
		const id = crypto.randomUUID();
		const early: Blob[] = [];
		// The length goes along, so a recording that was cut off can still say how long it is.
		const store = (chunk: Blob) => {
			const change = { mimeType: chunk.type, seconds: recorder.elapsedMs() / 1000 };
			this.keep(() => this.deps.store.append(id, chunk));
			this.keep(() => this.deps.store.update(id, change));
		};
		try {
			await recorder.start({
				autoGainControl: true,
				onLevel: (level) => {
					if (this.recorder !== recorder) return;
					this.level = level;
					if (level > HEARD_LEVEL) this.heard = true;
					this.seconds = Math.floor(recorder.elapsedMs() / 1000);
					if (this.seconds >= LONGEST_SECONDS) void this.stop();
				},
				onChunk: (chunk) => {
					if (this.recording?.id === id) store(chunk);
					else if (this.recorder === recorder) early.push(chunk);
				},
				onInterrupted: () => {
					if (this.recorder === recorder) void this.stop();
				}
			});
		} catch (cause) {
			if (this.recorder !== recorder) return;
			this.recorder = undefined;
			this.cause = cause;
			this.failure = 'microphone';
			const name = cause instanceof Error ? cause.name : '';
			this.phase = name === 'NotAllowedError' || name === 'SecurityError' ? 'blocked' : 'failed';
			return;
		}
		// Thrown away while the browser was still asking.
		if (this.recorder !== recorder) return recorder.cancel();
		if (this.owner !== this.deps.owner()) return this.syncOwner();
		const recording: KeptRecording = {
			id,
			owner: this.owner,
			mimeType: '',
			startedAt: Date.now(),
			seconds: 0
		};
		this.recording = recording;
		this.phase = 'listening';
		// Meter callbacks pause with animation frames when the tab is hidden.
		this.limit = setTimeout(() => void this.stop(), LONGEST_SECONDS * 1000);
		this.release = this.deps.store.hold(id);
		this.keep(() => this.deps.store.add(recording));
		for (const chunk of early) store(chunk);
	}

	async stop() {
		const { recorder, recording } = this;
		if (this.phase !== 'listening' || !recorder || !recording) return;
		clearTimeout(this.limit);
		this.phase = 'writing';
		this.recorder = undefined;
		try {
			const { blob, mimeType, durationMs } = await recorder.stop();
			this.syncOwner();
			if (this.recording !== recording) return;
			this.audio = blob;
			const change = { mimeType, seconds: durationMs / 1000 };
			this.recording = { ...recording, ...change };
			this.keep(() => this.deps.store.update(recording.id, change));
			if (!this.heard) return this.fail('silent');
		} catch (cause) {
			if (this.recording === recording) this.fail('write', cause);
			return;
		}
		await this.write();
	}

	/** Writes the recording down, or puts back words that are already written. */
	async write(agreed = false) {
		this.syncOwner();
		const recording = this.recording;
		if (!recording || this.work) return;
		const work = new AbortController();
		this.work = work;
		this.phase = 'writing';
		try {
			if (recording.text !== undefined) return this.land(recording.id, recording.text);
			const model = await this.deps.engine.model();
			this.syncOwner();
			if (work.signal.aborted) return;
			if (!model.ready && !agreed) {
				this.bytes = model.bytes;
				this.phase = 'consent';
				return;
			}
			const text = await this.transcribe(recording, work, model.ready ? 0 : model.bytes);
			this.syncOwner();
			if (work.signal.aborted) return;
			if (!text) return this.fail('silent');
			this.recording = { ...recording, text };
			this.keep(() => this.deps.store.update(recording.id, { text }));
			this.land(recording.id, text);
		} catch (cause) {
			if (work.signal.aborted) return;
			this.fail(this.downloadPending() ? 'download' : 'write', cause);
		} finally {
			if (this.work === work) this.work = undefined;
		}
	}

	private downloadPending() {
		return this.phase === 'downloading';
	}

	private async transcribe(recording: KeptRecording, work: AbortController, bytes: number) {
		const { signal } = work;
		await this.writes;
		signal.throwIfAborted();
		const audio = this.audio ?? (await this.deps.store.audio(recording));
		signal.throwIfAborted();
		let stalled: ReturnType<typeof setTimeout> | undefined;
		const clear = () => clearTimeout(stalled);
		// A connection can stay open without sending anything. Keep the sound for retry.
		const expectBytes = () => {
			clear();
			stalled = setTimeout(() => {
				if (this.work !== work) return;
				work.abort();
				this.work = undefined;
				this.fail('download');
			}, STALLED_MS);
		};
		if (bytes) {
			this.download = { received: 0, total: bytes };
			this.phase = 'downloading';
			expectBytes();
		}
		signal.addEventListener('abort', clear, { once: true });
		try {
			return await this.deps.engine.write(audio, {
				seconds: recording.seconds,
				signal,
				onDownload: ({ received, total }) => {
					if (this.work !== work || !this.downloadPending()) return;
					if (received >= total) {
						clear();
						this.phase = 'writing';
					} else if (received !== this.download.received) expectBytes();
					this.download = { received, total };
				}
			});
		} finally {
			signal.removeEventListener('abort', clear);
			clear();
		}
	}

	/** Throws away what is being said, waiting or written. */
	discard() {
		const id = this.recording?.id;
		this.reset();
		if (id) this.keep(() => this.deps.store.remove(id));
	}

	private reset() {
		clearTimeout(this.limit);
		this.work?.abort();
		this.work = undefined;
		const recorder = this.recorder;
		this.recorder = undefined;
		recorder?.cancel();
		this.settle();
	}

	/** The field's text is saved, so its recordings have done their work. */
	saved(surface: VoiceSurface) {
		if (this.landed?.surface !== surface.name) return;
		const { ids } = this.landed;
		this.landed = undefined;
		for (const id of ids) this.keep(() => this.deps.store.remove(id));
	}

	private async find(surface: VoiceSurface) {
		const owner = this.owner;
		const waiting = await this.deps.store.waiting(owner).catch(() => []);
		if (owner !== this.deps.owner() || !this.mounted.includes(surface)) return;
		// Cut off before its first second, so there is no sound to write down.
		for (const { id, seconds } of waiting)
			if (!seconds) this.keep(() => this.deps.store.remove(id));
		const recording = waiting.find(({ seconds }) => seconds);
		if (!recording || this.phase !== 'idle' || this.landed?.ids.includes(recording.id)) return;
		this.surface = surface;
		this.release = this.deps.store.hold(recording.id);
		this.audio = undefined;
		this.recording = recording;
		this.phase = 'found';
	}

	private land(id: string, text: string) {
		const surface = this.surface;
		if (!surface?.insert(text)) {
			this.phase = 'found';
			return;
		}
		this.settle();
		// The field hears about its new text first, so "saved" is about these words.
		const owner = this.owner;
		setTimeout(() => {
			if (owner !== this.deps.owner()) return;
			const ids = this.landed?.surface === surface.name ? this.landed.ids : [];
			this.landed = { surface: surface.name, ids: [...ids, id] };
		});
	}

	private fail(failure: VoiceFailure, cause?: unknown) {
		this.failure = failure;
		this.cause = cause;
		this.phase = 'failed';
	}

	private settle() {
		this.release();
		this.release = () => {};
		this.audio = undefined;
		this.recording = undefined;
		this.surface = undefined;
		this.phase = 'idle';
	}

	/** Storage work runs in order. Without storage the recording still works, from memory. */
	private keep(task: () => Promise<void>) {
		this.writes = this.writes.then(task).catch(() => undefined);
	}
}
