import {
	imageConversions,
	imageFormats,
	mediaTools,
	mediaConversionTools,
	type MediaToolSlug
} from '@openpost/social-images';
import { mediaConversionGuide } from './_media-conversion-guides';

const localPrivacy =
	'Images stay on your device and never upload. Download your result before leaving this page; browser memory and format limits still apply.';
const freeAnswer = {
	question: 'Is it free without an account?',
	answer: 'Yes. No signup, no watermark, and no fee. Your browser handles the file locally.'
};
interface ToolGuide {
	steps: string[];
	sections: { title: string; paragraphs: string[] }[];
	questions?: { question: string; answer: string }[];
	privacy?: string;
}
interface ToolGuides {
	[slug: string]: ToolGuide;
}
const guides: ToolGuides = {
	'background-remover': {
		steps: [
			'Choose, drop, or paste an image.',
			'Wait for the local model to remove the background.',
			'Check the cutout and download the PNG.'
		],
		sections: [
			{
				title: 'Your cutout keeps the original pixel dimensions',
				paragraphs: [
					'The model detects edges on a working copy, then applies that mask to your full-size image for product shots, avatars, or thumbnails. It keeps your original dimensions without inventing missing detail.',
					'Fine hair, glass, and low-contrast edges may still need cleanup, so check the cutout on both light and dark backgrounds. Large files require more device memory.'
				]
			}
		],
		privacy:
			'Your image stays on your device and runs locally. The browser downloads the background-removal model on first use, which takes time and bandwidth.',
		questions: [
			{
				question: 'Why does the first image take longer?',
				answer:
					'Your browser downloads the model before processing the first file. Later runs reuse the cached model; keep the tab open while it works.'
			}
		]
	},
	'image-color-picker': {
		steps: [
			'Open or paste an image.',
			'Click a pixel or enter coordinates.',
			'Copy HEX, RGB, HSL, or a palette swatch.'
		],
		sections: [
			{
				title: 'Sampling reads the exact image pixel in HEX, RGB, or HSL',
				paragraphs: [
					'Sample a product photo, screenshot, or brand asset and copy its HEX, RGB, or HSL value straight into your design. Sampling reads the pixel inside the image rather than the page behind it.',
					'The extracted palette summarizes dominant tones from a smaller analysis copy, so it leaves out rare pixels. Transparent pixels are reported separately from visible color.'
				]
			}
		],
		questions: [
			{
				question: 'Can I pick a color outside the browser?',
				answer:
					'If your browser supports the screen eyedropper, launch it directly. Otherwise, take a screenshot and paste it here.'
			}
		]
	},
	'paste-image': {
		steps: [
			'Copy a screenshot or image and paste it here.',
			'Let the full-resolution PNG download.',
			'Use the preview to re-download as JPEG or WebP.'
		],
		sections: [
			{
				title: 'Your clipboard saves at full resolution as a local file',
				paragraphs: [
					'Save a copied image straight to disk without opening an editor. The download matches the exact pixel dimensions on your clipboard; if another app already shrank the image before copying, those lost pixels can’t be restored.',
					'PNG keeps transparency, JPEG fills transparent areas with a solid background, and WebP keeps transparency with adjustable quality. Nothing is hosted or turned into a public link.'
				]
			}
		]
	},
	'logo-maker': {
		steps: [
			'Pick an icon or start from a preset.',
			'Adjust colors, size, rotation, and background.',
			'Download PNG for posts or SVG for scaling.'
		],
		sections: [
			{
				title: 'Export a quick icon mark as PNG or scalable SVG',
				paragraphs: [
					'Build an icon mark for a side project, avatar, or social profile by tuning icon color, size, rotation, outline, background, and corner shape.',
					'Download PNG for social posts or SVG when you need sharp scaling at any size. Library icons are shared artwork rather than exclusive trademarks, so check whether a shared icon fits your business before committing to it.'
				]
			}
		]
	},
	'quick-cut': {
		steps: [
			'Open Quick trim and pick local video files.',
			'Mark sections to cut out along keyframes.',
			'Export without re-encoding or watermarks.'
		],
		privacy:
			'Quick trim runs inside the OpenPost Video Editor with no account required. Projects and source files stay in your chosen folder, and export tells you whether it can skip re-encoding and why.',
		sections: [
			{
				title: 'Quick trim cuts on keyframes so compatible video skips re-encoding',
				paragraphs: [
					'Quick trim opens the Video Editor preconfigured for fast cuts: clips line up back to back, cuts snap to keyframes, and compatible formats copy the original stream instead of recompressing.',
					'Switch to the full Video Editor when you need captions, overlays, effects, or multiple tracks. Because lossless cuts depend on keyframes and format compatibility, the boundary can shift slightly from the exact frame you picked, so watch the export.'
				]
			}
		]
	},
	'image-converter': {
		steps: [
			'Choose, drop, or paste a PNG, JPEG, or WebP.',
			'Pick an output format and quality.',
			'Download the file at original dimensions.'
		],
		sections: [
			{
				title: 'Pick PNG for transparency, JPEG for photos, or WebP for smaller files',
				paragraphs: [
					'PNG works best for transparent graphics and crisp screenshots, JPEG suits photos that don’t need transparency, and WebP shrinks file size while supporting transparency.',
					'Converting can’t recover detail lost in an earlier JPEG export, and JPEG or lossy WebP will alter pixels. This tool converts single still images only and doesn’t handle animated files.'
				]
			}
		]
	}
};

const articleEntries = mediaTools.map((tool) => {
	const mediaTool = mediaConversionTools.find((item) => item.slug === tool.slug);
	const conversion = imageConversions.find((item) => item.slug === tool.slug);
	const input = imageFormats.find((format) => format.id === conversion?.input);
	const output = imageFormats.find((format) => format.id === conversion?.output);
	const guide: (typeof guides)[string] = mediaTool
		? mediaConversionGuide(mediaTool)
		: conversion && input && output
			? {
					steps: [
						`Choose, drop, or paste a ${input.name} image.`,
						`Check the ${output.name} preview and settings.`,
						`Download the ${output.name} at original dimensions.`
					],
					sections: [
						{
							title: `When to convert ${input.name} to ${output.name}`,
							paragraphs: [
								output.id === 'png'
									? `Pick PNG for lossless screenshots, transparency, and wide app support. Converting ${input.name} to PNG keeps the decoded pixels, though files grow larger and earlier compression loss can’t be undone.`
									: output.id === 'jpeg'
										? `Pick JPEG for photos that need universal compatibility. Because JPEG drops transparency, choose a matte color for transparent areas first; lower quality shrinks the file and can introduce artifacts.`
										: `Pick WebP for smaller web files with optional transparency. Check the preview at your chosen quality, and fall back to PNG or JPEG if an older app rejects WebP.`,
								`Output keeps the original width and height for one still image at a time. Animation, camera metadata, and some embedded color profiles aren’t preserved, so keep your source file if you need them.`
							]
						}
					]
				}
			: guides[tool.slug];
	return [
		tool.slug,
		{
			title: tool.name,
			description: tool.description,
			privacy: guide.privacy ?? localPrivacy,
			steps: guide.steps,
			sections: guide.sections,
			questions: [freeAnswer, ...(guide.questions ?? [])]
		}
	];
});
export const mediaArticles =
	// SAFETY: mediaTools enumerates every MediaToolSlug and each entry retains its exact slug.
	Object.fromEntries(articleEntries) as Record<
		MediaToolSlug,
		{
			title: string;
			description: string;
			privacy: string;
			steps: string[];
			sections: { title: string; paragraphs: string[] }[];
			questions: { question: string; answer: string }[];
		}
	>;
