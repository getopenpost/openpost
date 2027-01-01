/* oxlint-disable anti-slop/no-unsafe-dictionary-type, anti-slop/no-runtime-typeof -- Operation results are the open JSON records of the MCP contract. */
/*
 * One conversation with an open editor. The model answers through the server;
 * its operations run here, in the tab that shows them, and their results go
 * back with the next question.
 */
import { OpenPostQueryError } from '@openpost/query-catalog';
import { m } from '#lib/paraglide/messages.js';
import { isAbortError } from '#lib/errors.ts';
import { EditorAgentOperationError } from '../browser-relay';
import { readPicture, samePicture, thumbnail } from './pictures';
import { readWantedGeneration, type ChatGenerator } from './generation';
import { ChatError, type ChatAnswer } from './stream';
import type {
	ChatAttachment,
	ChatCall,
	ChatEditor,
	ChatLoss,
	ChatQuestion,
	ChatStep,
	ChatTurn,
	ChatUndo,
	WireMessage
} from './types';

/** The server stops after as many answers. */
const MAX_ANSWERS = 12;
/** Earlier requests the model still reads, in words only. */
const REMEMBERED_TURNS = 10;
const JOB_WAIT_MS = 35_000;
const JOB_CHECK_MS = 700;
const GENERATION_CHECK_MS = 4_000;

const EDITS = new Set(['video_edit', 'image_edit', 'library_apply']);
const READS = new Set([
	'editor_context',
	'timeline_inspect',
	'item_inspect',
	'transcript_inspect',
	'review_inspect',
	'media_library',
	'media_search',
	'media_inspect',
	'image_inspect',
	'library_search',
	'library_inspect',
	'scene_search',
	'scene_inspect',
	'export_status'
]);
/** Cuts and sound look the same in a still picture. */
const UNSEEN =
	/^(speech|audio|gap|marker|review|track|range|multicam|sync|clip\.(split|trim|move|speed|delete|remove|ripple))/;

export interface ChatRequest {
	turnID: string;
	messages: WireMessage[];
	context: string;
	commands: string;
}

export interface ConversationOptions {
	editor: ChatEditor;
	/** Asks the server for the model's next answer. */
	ask: (
		request: ChatRequest,
		onText: (text: string) => void,
		signal: AbortSignal
	) => Promise<ChatAnswer>;
	/** Makes new media. Without it the model has no tool for that. */
	generator?: ChatGenerator;
	/** Earlier turns of this project. */
	turns?: ChatTurn[];
	onChange?: (turns: ChatTurn[]) => void;
	/** Runs after an answer changed the saved rules or styles. */
	onPreferences?: () => void;
}

interface PendingQuestion extends ChatQuestion {
	answer: (text: string) => void;
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
	return new Promise((resolve) => {
		const done = () => {
			clearTimeout(timer);
			signal.removeEventListener('abort', done);
			resolve();
		};
		const timer = setTimeout(done, ms);
		signal.addEventListener('abort', done, { once: true });
	});
}

function lossText(loss: ChatLoss): string {
	if (loss.kind === 'pages')
		return m.editor_chat_confirm_pages({ removed: loss.removed, total: loss.total });
	const clock = (seconds: number) =>
		`${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
	return m.editor_chat_confirm_time({
		removed: clock(loss.removedSeconds),
		total: clock(loss.totalSeconds)
	});
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- The model wrote it.
function stepLabel(summary: unknown): string {
	return typeof summary === 'string' && summary.trim() ? summary.trim() : m.editor_chat_step_edit();
}

export class EditorConversation {
	turns = $state<ChatTurn[]>([]);
	question = $state<PendingQuestion | null>(null);
	/** Reading or thinking, while nothing new is on screen. */
	thinking = $state(false);
	readonly busy = $derived(this.turns.at(-1)?.state === 'working');

	#options: ConversationOptions;
	#stop: AbortController | null = null;
	/** Ends when the project closes or the chat is cleared. Generations go on and stay in Media. */
	#open = new AbortController();
	/** The current request in full, kept to try again after a lost connection. */
	#wire: WireMessage[] = [];
	#context = '';
	#adding = false;

	constructor(options: ConversationOptions) {
		this.#options = options;
		// A reload ends whatever was running; the finished steps stay.
		this.turns = (options.turns ?? []).map((turn) =>
			turn.state === 'working' ? { ...turn, state: 'stopped' } : turn
		);
		for (const turn of this.turns)
			for (const step of turn.steps)
				if (step.making && step.state === 'running') void this.#follow(turn, step);
	}

	get lastRequest(): string {
		return this.turns.at(-1)?.request ?? '';
	}

	async send(
		request: string,
		options: { attachments?: readonly ChatAttachment[]; selected?: boolean } = {}
	): Promise<void> {
		const text = request.trim();
		if (this.question) {
			if (text) this.question.answer(text);
			return;
		}
		if (this.busy || !text) return;
		this.#wire = [];
		this.#context = '';
		const attachments = options.attachments ?? [];
		const history = this.#history();
		this.turns.push({
			id: crypto.randomUUID(),
			request: text,
			files: attachments.map((file) => file.name),
			reply: '',
			steps: [],
			edits: [],
			state: 'working'
		});
		await this.#work(this.turns.at(-1)!, async (signal) => {
			const facts = await this.#options.editor.facts(options.selected !== false);
			signal.throwIfAborted();
			this.#context = [
				facts,
				...attachments.map(
					(file) =>
						`Attached to this request, already in the project: ${file.name} (media ${file.id})`
				)
			].join('\n');
			this.#wire = [
				...history,
				{
					role: 'user',
					content: text,
					images: attachments.flatMap((file) => (file.picture ? [file.picture] : [])).slice(0, 4)
				}
			];
		});
	}

	/** Goes on where a failed request stopped. */
	async retry(): Promise<void> {
		const turn = this.turns.at(-1);
		if (!turn || !this.canRetry(turn)) return;
		turn.state = 'working';
		turn.problem = undefined;
		await this.#work(turn);
	}

	canRetry(turn: ChatTurn): boolean {
		return turn.state === 'failed' && turn === this.turns.at(-1) && this.#wire.length > 0;
	}

	/** Ends the request at once. An edit already in the editor stays. */
	stop(): void {
		this.#stop?.abort();
	}

	/** The project closes: ends the request and leaves what is being made to Media. */
	close(): void {
		this.stop();
		this.#open.abort();
	}

	clear(): void {
		this.close();
		this.#open = new AbortController();
		this.#stop = null;
		this.thinking = false;
		this.turns = [];
		this.#wire = [];
		this.#context = '';
		this.#save();
	}

	async undo(turn: ChatTurn): Promise<ChatUndo> {
		const outcome = turn.undone ? 'already' : await this.#options.editor.undo(turn.edits);
		if (outcome === 'undone' || outcome === 'already') turn.undone = true;
		this.#save();
		return outcome;
	}

	/** The assistant can undo an earlier request itself, whose Undo then has nothing left to do. */
	async #markUndone(signal: AbortSignal): Promise<void> {
		for (const turn of this.turns) {
			const standing = turn.edits.length ? await this.#options.editor.standing(turn.edits) : 'gone';
			signal.throwIfAborted();
			if (standing !== 'gone') turn.undone = standing === 'undone';
		}
	}

	#save(): void {
		this.#options.onChange?.($state.snapshot(this.turns));
	}

	#history(): WireMessage[] {
		return this.turns.slice(-REMEMBERED_TURNS).flatMap((turn): WireMessage[] => {
			const done = turn.steps.filter((step) => step.state === 'done').map((step) => step.label);
			const making = turn.steps.filter((step) => step.making && step.state !== 'done');
			const notes = [
				turn.reply,
				...making.map((step) =>
					step.state === 'running'
						? `[Still being made: ${step.label}]`
						: `[Not made: ${step.label}. ${step.problem ?? ''}]`
				),
				done.length
					? `[Done: ${done.join('; ')}${turn.undone ? '. This was undone afterwards' : ''}]`
					: '',
				turn.state === 'stopped' ? '[The person stopped this request]' : ''
			].filter(Boolean);
			return [
				{ role: 'user', content: turn.request },
				{ role: 'assistant', content: notes.join('\n') || '[No answer]' }
			];
		});
	}

	async #work(turn: ChatTurn, prepare?: (signal: AbortSignal) => Promise<void>): Promise<void> {
		const stop = new AbortController();
		this.#stop = stop;
		this.thinking = true;
		this.#save();
		try {
			// Something finished is just being added, and two edits at once would collide.
			while (this.#adding && !stop.signal.aborted) await pause(JOB_CHECK_MS, stop.signal);
			stop.signal.throwIfAborted();
			await prepare?.(stop.signal);
			stop.signal.throwIfAborted();
			await this.#answers(turn, stop.signal);
			stop.signal.throwIfAborted();
			turn.state = 'done';
		} catch (error) {
			if (stop.signal.aborted || isAbortError(error)) turn.state = 'stopped';
			else {
				turn.state = 'failed';
				turn.problem = error instanceof ChatError ? error.problem : 'failed';
			}
		} finally {
			for (const step of turn.steps)
				if (step.state === 'running' && !step.making) step.state = 'failed';
			if (this.#stop === stop) {
				this.#stop = null;
				this.question = null;
				this.thinking = false;
				if (turn.state !== 'failed') {
					this.#wire = [];
					this.#context = '';
				}
				this.#save();
			}
		}
	}

	async #answers(turn: ChatTurn, signal: AbortSignal): Promise<void> {
		const commands = await this.#options.editor.commands();
		// A second try is a request of its own for the server's records.
		const turnID = crypto.randomUUID();
		for (let count = 0; count < MAX_ANSWERS; count += 1) {
			signal.throwIfAborted();
			this.thinking = true;
			// Words between two edits make room for the next ones.
			let fresh = true;
			const answer = await this.#options.ask(
				{ turnID, messages: this.#wire, context: this.#context, commands },
				(text) => {
					if (signal.aborted || this.#stop?.signal !== signal) return;
					if (fresh) turn.reply = '';
					fresh = false;
					this.thinking = false;
					turn.reply += text;
				},
				signal
			);
			signal.throwIfAborted();
			if (answer.message.content) turn.reply = answer.message.content;
			if (answer.calls.length === 0 && answer.results.length === 0) {
				this.#wire = [...this.#wire, answer.message];
				return;
			}
			const results = await this.#run(turn, answer, signal);
			signal.throwIfAborted();
			this.#wire = [...this.#wire, answer.message, ...results];
			this.#save();
		}
	}

	async #run(turn: ChatTurn, answer: ChatAnswer, signal: AbortSignal): Promise<WireMessage[]> {
		const results: WireMessage[] = [];
		for (const { call_id, operation, result, failed } of answer.results) {
			results.push({
				role: 'tool',
				tool_call_id: call_id,
				content: failed ? `Error: ${result}` : result
			});
			if (failed || !/^(preferences|style)_(set|remove|save|archive)$/.test(operation)) continue;
			turn.steps.push({ id: call_id, label: m.editor_chat_step_preferences(), state: 'done' });
			this.#options.onPreferences?.();
		}
		for (let index = 0; index < answer.calls.length;) {
			signal.throwIfAborted();
			// Reading changes nothing, so neighbouring reads run together.
			const end = answer.calls.findIndex((call, at) => at >= index && !READS.has(call.operation));
			const batch =
				end === index
					? answer.calls.slice(index, index + 1)
					: answer.calls.slice(index, end < 0 ? undefined : end);
			results.push(...(await Promise.all(batch.map((call) => this.#call(turn, call, signal)))));
			index += batch.length;
		}
		return results;
	}

	async #call(turn: ChatTurn, call: ChatCall, signal: AbortSignal): Promise<WireMessage> {
		const reply = (content: string, images?: string[]): WireMessage => ({
			role: 'tool',
			tool_call_id: call.id,
			content,
			...(images?.length && { images })
		});
		try {
			if (call.operation === 'ask') {
				const { question, choices } = call.arguments;
				return reply(
					await this.#question(
						{
							text: typeof question === 'string' ? question : '',
							choices: Array.isArray(choices) ? choices.map(String) : []
						},
						signal
					)
				);
			}
			if (EDITS.has(call.operation)) return await this.#edit(turn, call, signal, reply);
			if (call.operation === 'estimate_generation' || call.operation === 'generate_media')
				return reply(JSON.stringify(await this.#generate(turn, call, signal)));
			this.thinking = true;
			// The chat models read pictures and text, so sound stays as its measured facts.
			const {
				image_base64,
				audio_base64: _audio,
				mime_type: _type,
				...result
			} = await this.#settled(call, signal);
			if (call.operation === 'editor_history_undo' || call.operation === 'editor_history_redo')
				await this.#markUndone(signal);
			if (call.operation === 'export_start')
				turn.steps.push({ id: call.id, label: m.editor_chat_step_export(), state: 'done' });
			return reply(
				JSON.stringify(result),
				typeof image_base64 === 'string' ? [image_base64] : undefined
			);
		} catch (error) {
			if (signal.aborted) throw error;
			return reply(`Error: ${this.#reason(error)}`);
		}
	}

	// oxlint-disable-next-line anti-slop/no-unknown-parameters -- Caught exceptions are untyped; this narrows them.
	#reason(error: unknown): string {
		if (error instanceof EditorAgentOperationError) return `${error.code}: ${error.message}`;
		return error instanceof Error ? error.message : 'The editor could not do this';
	}

	/** Repeats a call while the job it started is still running, for a while. */
	async #settled(call: ChatCall, signal: AbortSignal): Promise<Record<string, unknown>> {
		const until = performance.now() + JOB_WAIT_MS;
		for (;;) {
			const result = await this.#options.editor.run(call);
			signal.throwIfAborted();
			const repeats = ['audio_analyze', 'media_overview', 'media_parts', 'export_status'].includes(
				call.operation
			);
			if (!repeats || result.status !== 'running' || performance.now() > until) return result;
			await pause(JOB_CHECK_MS, signal);
			signal.throwIfAborted();
		}
	}

	#question(question: ChatQuestion, signal: AbortSignal): Promise<string> {
		signal.throwIfAborted();
		return new Promise((resolve, reject) => {
			const stopped = () => {
				this.question = null;
				reject(signal.reason);
			};
			signal.addEventListener('abort', stopped, { once: true });
			this.thinking = false;
			const answer = (text: string) => {
				if (this.question?.answer !== answer) return;
				signal.removeEventListener('abort', stopped);
				this.question = null;
				resolve(text);
			};
			this.question = { ...question, answer };
		});
	}

	/** Prices a generation and, once the person agrees, starts it. It goes on after the request. */
	async #generate(
		turn: ChatTurn,
		call: ChatCall,
		signal: AbortSignal
	): Promise<Record<string, unknown>> {
		const { editor, generator } = this.#options;
		if (!generator) throw new Error('This editor cannot generate media');
		const { summary, ...args } = call.arguments;
		const priced = await generator.price(args, editor, signal);
		signal.throwIfAborted();
		if (call.operation === 'estimate_generation')
			return { cost_usd: priced.costMicrousd / 1_000_000 };
		const destination = editor.destination(readWantedGeneration(args).place);
		const yes = m.common_generate();
		const said = await this.#question(
			{
				text: priced.question,
				detail: priced.detail,
				choices: [yes, m.editor_chat_generate_no()]
			},
			signal
		);
		signal.throwIfAborted();
		if (said !== yes)
			return { status: 'not_started', person_answered: said, note: 'Nothing was made or paid.' };
		this.thinking = true;
		const run = await generator.start(priced, crypto.randomUUID());
		turn.steps.push({
			id: call.id,
			label: stepLabel(summary),
			state: 'running',
			making: { run, destination }
		});
		void this.#follow(turn, turn.steps.at(-1)!);
		this.#save();
		return {
			status: 'being_made',
			note: 'It takes seconds for a picture and minutes for a video, and adds itself to the project when ready.'
		};
	}

	/** Waits for a generation, then adds it as one edit of the request that asked for it. */
	async #follow(turn: ChatTurn, step: ChatStep): Promise<void> {
		const { generator, editor } = this.#options;
		const { signal } = this.#open;
		const making = step.making;
		if (!generator || !making) return;
		// A cleared conversation no longer changes the project.
		const wanted = () => !signal.aborted && this.turns.some((entry) => entry.id === turn.id);
		const fail = (problem: string) => {
			step.state = 'failed';
			step.problem = problem;
			this.#save();
		};
		let run: Awaited<ReturnType<ChatGenerator['ended']>> = null;
		while (!run) {
			await pause(GENERATION_CHECK_MS, signal);
			if (!wanted()) return;
			try {
				run = await generator.ended(making.run, signal);
			} catch (error) {
				// Signed out or gone is final. Anything else may pass.
				if (!(error instanceof OpenPostQueryError) || (error.status ?? 500) >= 500) continue;
				return fail(m.editor_chat_generation_lost());
			}
		}
		if (!wanted()) return;
		if (!run.result_media_ids.length) return fail(run.error_message);
		// Two edits at once would each read a project the other is changing.
		while (this.busy || this.#adding) {
			await pause(JOB_CHECK_MS, signal);
			if (!wanted()) return;
		}
		this.#adding = true;
		try {
			const call = await editor.add(run.result_media_ids, making.destination, signal);
			if (!wanted()) return;
			await this.#edit(turn, call, signal, () => ({ role: 'tool', content: '' }), step);
			turn.undone = undefined;
			this.#save();
		} catch {
			if (wanted()) fail(m.editor_chat_generation_not_added());
		} finally {
			this.#adding = false;
		}
	}

	async #edit(
		turn: ChatTurn,
		call: ChatCall,
		signal: AbortSignal,
		reply: (content: string, images?: string[]) => WireMessage,
		waiting?: ChatStep
	): Promise<WireMessage> {
		const { editor } = this.#options;
		const { summary, ...args } = call.arguments;
		if (!waiting) turn.steps.push({ id: call.id, label: stepLabel(summary), state: 'running' });
		const step = waiting ?? turn.steps.at(-1)!;
		this.thinking = false;
		// The id tells the edit apart in the editor's history.
		let request: ChatCall = { ...call, id: crypto.randomUUID(), arguments: args };
		const before = editor.capture();
		const measure = editor.measure();
		let result: Record<string, unknown>;
		try {
			result = await editor.run(request);
			const loss = measure();
			if (loss) {
				await editor.run({
					...request,
					id: crypto.randomUUID(),
					operation: 'editor_history_undo',
					arguments: { expected_revision: result.after_revision }
				});
				// Undone until the person agrees, so the step must not read as done.
				turn.steps.splice(turn.steps.indexOf(step), 1);
				const yes = m.editor_chat_confirm_yes();
				const said = await this.#question(
					{ text: lossText(loss), choices: [yes, m.editor_chat_confirm_no()] },
					signal
				);
				signal.throwIfAborted();
				if (said !== yes) {
					return reply(`Nothing changed. The person was asked first and answered: ${said}`);
				}
				turn.steps.push(step);
				request = {
					...request,
					id: crypto.randomUUID(),
					arguments: { ...args, expected_revision: result.before_revision }
				};
				result = await editor.run(request);
			}
		} catch (error) {
			step.state = 'failed';
			throw error;
		}
		if (result.before_revision === result.after_revision) {
			turn.steps.splice(turn.steps.indexOf(step), 1);
			return reply(JSON.stringify(result));
		}
		step.state = 'done';
		step.place = editor.place(request, result);
		turn.edits.push({
			requestID: request.id,
			before: String(result.before_revision ?? ''),
			after: String(result.after_revision ?? '')
		});
		if (signal.aborted) return reply('');
		this.#save();
		const { image_base64, mime_type: _type, ...receipt } = result;
		const seen =
			typeof image_base64 === 'string'
				? image_base64
				: await this.#picture(step, request, before, editor.capture());
		return reply(JSON.stringify(receipt), seen ? [seen] : undefined);
	}

	/** Draws the change for the person and returns the result for the model. */
	async #picture(
		step: ChatStep,
		call: ChatCall,
		before: ReturnType<ChatEditor['capture']>,
		after: ReturnType<ChatEditor['capture']>
	): Promise<string | null> {
		try {
			const result = await after(step.place);
			const kinds = Array.isArray(call.arguments.actions)
				? call.arguments.actions.map((action: { kind?: string } | null) => action?.kind ?? '')
				: [];
			if (kinds.some((kind) => !UNSEEN.test(kind))) {
				const source = await before(step.place).catch(() => null);
				if (!source || !(await samePicture(source, result))) {
					const [old, now] = await Promise.all([source && thumbnail(source), thumbnail(result)]);
					step.before = old ?? undefined;
					step.after = now;
				}
			}
			return await readPicture(result);
		} catch {
			// The edit stands without a picture; the model can still ask for a preview.
			return null;
		}
	}
}
