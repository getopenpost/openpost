import { timelineStore } from '../timeline/stores/timeline-store.svelte';
import { attachAudioSourceToMixer, setMixerMaster, setMixerTrackPreviewGain } from './audio-mixer';
import { getSharedPreviewAudioContext } from './preview-audio-graph';

interface PreviewAudioOutput {
	media: () => HTMLAudioElement | null;
	trackId: () => string;
	trackGain: () => number;
	sources: () => (AudioNode | null | undefined)[];
}

export function createPreviewAudioOutput(output: PreviewAudioOutput) {
	let mediaGain = $state.raw<GainNode | null>(null);

	$effect(() => {
		setMixerMaster(timelineStore.masterVolumeDb, timelineStore.masterMuted);
	});

	$effect(() => {
		setMixerTrackPreviewGain(output.trackId(), output.trackGain());
	});

	// A media element can have only one Web Audio source. Keep its lifetime
	// independent of track changes and processed or reverse source swaps.
	$effect(() => {
		const media = output.media();
		if (!media) return;
		let source: MediaElementAudioSourceNode;
		try {
			const context = getSharedPreviewAudioContext();
			if (!context) return;
			source = context.createMediaElementSource(media);
		} catch {
			// The layer retains native volume control when Web Audio is unavailable.
			return;
		}
		const gain = source.context.createGain();
		gain.gain.value = 0;
		media.volume = 1;
		source.connect(gain);
		mediaGain = gain;
		return () => {
			source.disconnect();
			gain.disconnect();
			mediaGain = null;
		};
	});

	$effect(() => {
		const trackId = output.trackId();
		const detach = [mediaGain, ...output.sources()].flatMap((source) =>
			source ? [attachAudioSourceToMixer(source, trackId)] : []
		);
		return () => detach.forEach((release) => release());
	});

	return {
		get mediaGain() {
			return mediaGain;
		}
	};
}
