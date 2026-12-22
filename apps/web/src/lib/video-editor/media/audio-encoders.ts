import { canEncodeAudio, type AudioCodec } from 'mediabunny';

let aacEncoder: Promise<void> | undefined;

/** Loads the bundled AAC encoder where the browser has none, such as Chrome on Linux. */
export async function ensureAudioEncoder(codec: AudioCodec): Promise<void> {
	if (codec !== 'aac' || (await canEncodeAudio('aac').catch(() => false))) return;
	aacEncoder ??= import('@mediabunny/aac-encoder')
		.then(({ registerAacEncoder }) => registerAacEncoder())
		.catch((error) => {
			aacEncoder = undefined;
			throw error;
		});
	await aacEncoder;
}
