import {
	screenshotTemplateDetailOptions,
	type ScreenshotDesignList
} from '@openpost/query-catalog';
import { memeGeneratorAPI, memePreviewDataURL } from '#lib/meme-generator/api.ts';
import { queryClient } from '#lib/query/client.ts';
import { screenshotTemplateAPI } from '#lib/query/screenshot-templates.ts';
import { previewScreenshot } from './api';
import { memeInput } from './meme';

type SavedDesign = Pick<NonNullable<ScreenshotDesignList['designs']>[number], 'id' | 'revision'>;

const MAX_PICTURES = 80;
const pictures = new Map<string, Promise<string>>();
/** Renders run one after the other, so a full page of designs never crowds out an open editor. */
let queue: Promise<unknown> = Promise.resolve();

/** What a saved screenshot or meme looks like now, as an image URL. */
export function designPicture(workspaceId: string, design: SavedDesign): Promise<string> {
	const key = `${workspaceId}:${design.id}:${design.revision}`;
	const known = pictures.get(key);
	if (known) return known;
	const picture = queue.then(async () => {
		const { document } = await queryClient.fetchQuery(
			screenshotTemplateDetailOptions(screenshotTemplateAPI, workspaceId, design.id)
		);
		if (!document.meme) return (await previewScreenshot(workspaceId, document, 1)).url;
		return memePreviewDataURL(
			await memeGeneratorAPI.preview({ ...memeInput(workspaceId, document.meme), format: 'webp' })
		);
	});
	queue = picture.catch(() => pictures.delete(key));
	pictures.set(key, picture);
	if (pictures.size > MAX_PICTURES) {
		const [oldest] = pictures.keys();
		if (oldest) pictures.delete(oldest);
	}
	return picture;
}
