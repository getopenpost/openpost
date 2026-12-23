/**
 * The microphones on the page, last one on top. Small on purpose: pages load it with their text
 * fields, and the recorder only after a press.
 */
const toggles: (() => void)[] = [];

export function registerMicrophone(toggle: () => void): () => void {
	toggles.push(toggle);
	return () => void toggles.splice(toggles.indexOf(toggle), 1);
}

/** Presses the microphone of the field in front. False when the page has none. */
export function toggleMicrophone(): boolean {
	const toggle = toggles.at(-1);
	toggle?.();
	return Boolean(toggle);
}

export function canRecordVoice(): boolean {
	return (
		typeof globalThis.navigator?.mediaDevices?.getUserMedia === 'function' &&
		'MediaRecorder' in globalThis &&
		'Worker' in globalThis &&
		'WebAssembly' in globalThis
	);
}
