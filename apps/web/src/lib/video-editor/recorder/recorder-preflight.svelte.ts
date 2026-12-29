/**
 * Live camera, microphone and screen before a recording starts, so people see
 * and hear what they are about to record. `take` hands the open streams to the
 * recorder, which then owns them.
 */

import { startMicLevelMeter } from './mic-recorder';
import { blockedBy } from './permission-help';
import { mapRecorderError } from './record-mime';
import {
	requestCameraStream,
	requestMicrophoneStream,
	requestScreenStream,
	type RecorderKind,
	type RecorderPreviewStreams,
	type RecorderStartOptions
} from './recorder.svelte';

type PreflightState =
	| 'off'
	| 'asking'
	| 'live'
	/** The person closed the screen picker, or the browser never opened it. */
	| 'dismissed'
	| 'blocked'
	| 'blocked-by-system'
	| 'missing'
	| 'busy'
	| 'failed';

const KINDS: readonly RecorderKind[] = ['screen', 'camera', 'microphone'];
/** Below this level a working microphone is effectively silent. */
const HEARD_LEVEL = 0.02;
const SILENCE_HINT_MS = 5000;

function failedState(kind: RecorderKind, cause: unknown): PreflightState {
	switch (mapRecorderError(cause)) {
		case 'permission-denied':
			if (blockedBy(cause) === 'system') return 'blocked-by-system';
			return kind === 'screen' ? 'dismissed' : 'blocked';
		case 'no-device':
			return 'missing';
		case 'device-busy':
			return 'busy';
		default:
			return 'failed';
	}
}

export class RecorderPreflight {
	streams = $state.raw<Record<RecorderKind, MediaStream | null>>({
		screen: null,
		camera: null,
		microphone: null
	});
	states = $state<Record<RecorderKind, PreflightState>>({
		screen: 'off',
		camera: 'off',
		microphone: 'off'
	});
	micLevel = $state(0);
	/** True once the microphone has been open for a while without picking anything up. */
	micSilent = $state(false);

	#requests = { screen: 0, camera: 0, microphone: 0 } satisfies Record<RecorderKind, number>;
	#stopMeter: (() => void) | null = null;
	#silenceTimer: ReturnType<typeof setTimeout> | null = null;

	/** Opens a source, replacing the one already open. Resolves to whether it is live. */
	async open(kind: RecorderKind, options: RecorderStartOptions): Promise<boolean> {
		const request = ++this.#requests[kind];
		// The current screen stays visible while the browser asks for another one.
		if (kind !== 'screen') this.#stop(kind);
		const previous = this.states[kind];
		this.states[kind] = 'asking';
		try {
			const stream = await openStream(kind, options);
			if (request !== this.#requests[kind]) {
				for (const track of stream.getTracks()) track.stop();
				return false;
			}
			this.#stop(kind);
			this.streams = { ...this.streams, [kind]: stream };
			this.states[kind] = 'live';
			stream.getTracks()[0]?.addEventListener('ended', () => {
				if (this.streams[kind] === stream) this.close(kind);
			});
			if (kind === 'microphone') this.#listen(stream);
			return true;
		} catch (cause) {
			if (request !== this.#requests[kind]) return false;
			const failure = failedState(kind, cause);
			const keep = failure === 'dismissed' && previous === 'live' && this.streams[kind] !== null;
			if (!keep) this.#stop(kind);
			this.states[kind] = keep ? 'live' : failure;
			return keep;
		}
	}

	close(kind: RecorderKind): void {
		this.#requests[kind] += 1;
		this.#stop(kind);
		this.states[kind] = 'off';
	}

	closeAll(): void {
		for (const kind of KINDS) this.close(kind);
	}

	/** Hands over the open streams without stopping them. */
	take(): RecorderPreviewStreams {
		const taken = this.streams;
		this.#stopListening();
		this.streams = { screen: null, camera: null, microphone: null };
		for (const kind of KINDS) {
			this.#requests[kind] += 1;
			this.states[kind] = 'off';
		}
		return taken;
	}

	#stop(kind: RecorderKind): void {
		if (kind === 'microphone') this.#stopListening();
		const stream = this.streams[kind];
		if (!stream) return;
		this.streams = { ...this.streams, [kind]: null };
		for (const track of stream.getTracks()) track.stop();
	}

	#listen(stream: MediaStream): void {
		this.#stopListening();
		let heard = false;
		this.#stopMeter = startMicLevelMeter(stream, (level) => {
			this.micLevel = level;
			if (heard) return;
			if (level < HEARD_LEVEL) {
				this.#silenceTimer ??= setTimeout(() => (this.micSilent = true), SILENCE_HINT_MS);
				return;
			}
			heard = true;
			this.micSilent = false;
			if (this.#silenceTimer) clearTimeout(this.#silenceTimer);
			this.#silenceTimer = null;
		});
	}

	#stopListening(): void {
		this.#stopMeter?.();
		this.#stopMeter = null;
		if (this.#silenceTimer) clearTimeout(this.#silenceTimer);
		this.#silenceTimer = null;
		this.micLevel = 0;
		this.micSilent = false;
	}
}

/** Whether the browser already allows a device, so opening it will not raise a prompt. */
export async function deviceAllowed(kind: 'camera' | 'microphone'): Promise<boolean> {
	try {
		// SAFETY: Both names are in the Permissions specification; older engines reject them and land below.
		const status = await navigator.permissions.query({ name: kind as PermissionName });
		return status.state === 'granted';
	} catch {
		return false;
	}
}

async function openStream(kind: RecorderKind, options: RecorderStartOptions): Promise<MediaStream> {
	if (kind === 'screen') return requestScreenStream(options);
	const request = kind === 'camera' ? requestCameraStream : requestMicrophoneStream;
	return (await request(options)).stream;
}
