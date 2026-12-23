import { auth } from '#lib/stores/auth.ts';
import { workspaceCtx } from '#lib/stores/workspace.svelte.ts';
import { MicRecorder } from '#lib/video-editor/recorder/mic-recorder.ts';
import { localVoiceEngine } from './engine.ts';
import { recordingStore } from './recordings.ts';
import { VoiceSession } from './session.svelte.ts';

/** The browser has one microphone, so the app has one session. */
export const voice = new VoiceSession({
	createRecorder: () => new MicRecorder(),
	engine: localVoiceEngine,
	store: recordingStore,
	owner: () => `${auth.captureIdentity()?.userID ?? ''}:${workspaceCtx.currentWorkspace?.id ?? ''}`
});
