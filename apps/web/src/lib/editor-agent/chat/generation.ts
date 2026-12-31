/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Operation arguments are the open JSON records of the MCP contract. */
/** Makes media for the Assistant with the workspace key. Nothing starts before the person has seen the price. */
import {
	mediaQueryKeys,
	OpenPostQueryError,
	type MediaGenerationModel,
	type MediaGenerationRun
} from '@openpost/query-catalog';
import { z } from 'zod';
import { isAbortError } from '#lib/errors.ts';
import { getLocaleTag } from '#lib/i18n.ts';
import {
	fieldLabel,
	formatMicrousd,
	isActive,
	optionValueSchema
} from '#lib/media-generation/form.ts';
import { readFinishedNotice } from '#lib/post-builder/finished-work.ts';
import { m } from '#lib/paraglide/messages.js';
import { queryClient } from '#lib/query/client.ts';
import {
	createMediaGeneration,
	estimateMediaGeneration,
	mediaGenerationModelsQuery,
	readMediaGeneration,
	type MediaGenerationRequest
} from '#lib/query/media-generation.ts';
import type { ChatEditor } from './types';

const wanted = z.object({
	model: z.string(),
	mode: z.string(),
	prompt: z.string().default(''),
	inputs: z.record(z.string(), z.array(z.string())).default({}),
	options: z.record(z.string(), optionValueSchema).default({}),
	place: z
		.object({
			after_item: z.string().optional(),
			frame: z.number().int().min(0).optional(),
			page_id: z.string().optional(),
			layer_id: z.string().optional(),
			background: z.boolean().optional()
		})
		.default({})
});
export type WantedGeneration = z.infer<typeof wanted>;

export interface PricedGeneration {
	request: MediaGenerationRequest;
	costMicrousd: number;
	/** The question that shows the price, and what is bought. */
	question: string;
	detail: string;
}

export interface ChatGenerator {
	price: (
		args: Record<string, unknown>,
		editor: ChatEditor,
		signal: AbortSignal
	) => Promise<PricedGeneration>;
	/** Starts the priced request. Repeating it with the same key pays once. */
	start: (priced: PricedGeneration, key: string) => Promise<string>;
	/** The run once it has ended, or null while it is being made. */
	ended: (run: string, signal: AbortSignal) => Promise<MediaGenerationRun | null>;
}

export function readWantedGeneration(args: Record<string, unknown>): WantedGeneration {
	return wanted.parse(args);
}

function describe(request: MediaGenerationRequest, model: MediaGenerationModel | undefined) {
	const mode = model?.modes.find((entry) => entry.id === request.mode);
	const options = Object.entries(request.options ?? {}).map(
		([name, value]) => `${fieldLabel(name)}: ${String(value)}`
	);
	return [request.prompt, [mode?.label, ...options].filter(Boolean).join(' · ')]
		.filter(Boolean)
		.join('\n');
}

export function createChatGenerator(workspaceId: string, actorId: () => string): ChatGenerator {
	return {
		async price(args, editor, signal) {
			const { model: id, mode: modeId, prompt, inputs, options } = readWantedGeneration(args);
			const models = await queryClient.query(mediaGenerationModelsQuery(workspaceId));
			const model = models.find((entry) => entry.id === id);
			const mode = model?.modes.find((entry) => entry.id === modeId);
			if (!mode) throw new Error('No such model or mode. Read them with list_generation_models.');
			const files: Record<string, string[]> = {};
			for (const [name, references] of Object.entries(inputs)) {
				const input = mode.inputs.find((entry) => entry.name === name);
				if (!input) throw new Error(`This mode takes no input named ${name}`);
				files[name] = [];
				for (const reference of references) {
					signal.throwIfAborted();
					files[name].push(await editor.source(reference, { maxSeconds: input.max_seconds }));
				}
			}
			const request: MediaGenerationRequest = {
				workspace_id: workspaceId,
				model: id,
				mode: modeId,
				prompt: prompt.trim(),
				inputs: files,
				options
			};
			const costMicrousd = await estimateMediaGeneration(request, signal);
			return {
				request,
				costMicrousd,
				question: m.editor_chat_generate_confirm({
					model: model?.name ?? id,
					price: formatMicrousd(costMicrousd, getLocaleTag())
				}),
				detail: describe(request, model)
			};
		},
		async start({ request }, key) {
			const actor = actorId();
			try {
				return (await createMediaGeneration(request, actor, key)).id;
			} catch (error) {
				if (error instanceof OpenPostQueryError && (error.status ?? 500) < 500) throw error;
				// The key belongs to the account that said yes. Another one would pay again.
				if (isAbortError(error) || actorId() !== actor) throw error;
				// The answer was lost, so the generation may have started. The key finds it again.
				try {
					return (await createMediaGeneration(request, actor, key)).id;
				} catch {
					throw new Error(
						'No answer came back, so it may have started. Ask the person to look in Media before another try.'
					);
				}
			}
		},
		async ended(id, signal) {
			const run = await readMediaGeneration(id, signal);
			if (isActive(run)) return null;
			void queryClient.invalidateQueries({ queryKey: mediaQueryKeys.lists(workspaceId) });
			if (!document.hidden) readFinishedNotice(workspaceId, run);
			return run;
		}
	};
}
