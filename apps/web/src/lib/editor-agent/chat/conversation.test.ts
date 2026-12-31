/* oxlint-disable anti-slop/no-unsafe-dictionary-type -- Operation arguments and results are the open JSON records of the MCP contract. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditorConversation, type ChatRequest } from './conversation.svelte.ts';
import type { ChatGenerator } from './generation';
import { ChatError, readChatAnswer, type ChatAnswer } from './stream';
import type { ChatCall, ChatEditor, ChatLoss, ChatTurn } from './types';

/** An editor whose project is a list of words, with the same receipts as the real ones. */
function wordEditor(words: string[] = ['old title']) {
	const undone: string[][] = [];
	const history: { id: string; before: string[] }[] = [];
	const ran: string[] = [];
	const state = { words, history, ran, running: 0, together: 0 };
	const revision = () => JSON.stringify(state.words);
	const change = (id: string, next: string[]) => {
		const before = revision();
		history.push({ id, before: state.words });
		state.words = next;
		return { status: 'committed', before_revision: before, after_revision: revision() };
	};
	const editor: ChatEditor = {
		kind: 'video',
		projectID: 'project',
		selection: () => ({ key: 'title', label: 'Title', kind: 'text' }),
		commands: async () => 'text.set: Replace words',
		facts: async (selected) => (selected ? 'Selected: Title' : 'Nothing is selected'),
		async run({ id, operation, arguments: args }: ChatCall) {
			ran.push(operation);
			if (operation === 'editor_history_undo') {
				const last = history.pop()!;
				undone.push(state.words);
				state.words = last.before;
				return { status: 'undone' };
			}
			if (operation === 'video_edit') {
				if (args.fail) throw new Error('That clip is locked');
				// SAFETY: the recorded edits below always send words as a list of strings.
				return change(id, args.words as string[]);
			}
			state.running += 1;
			state.together = Math.max(state.together, state.running);
			await Promise.resolve();
			state.running -= 1;
			return { words: state.words };
		},
		place: () => ({ item: 'title', frame: 12 }),
		reveal: vi.fn(),
		capture: () => async () => {
			throw new Error('No canvas here');
		},
		measure: () => {
			const total = state.words.length;
			return (): ChatLoss | null =>
				state.words.length < total / 2
					? { kind: 'time', removedSeconds: 90, totalSeconds: 120 }
					: null;
		},
		async undo(edits) {
			const ids = new Set(edits.map((edit) => edit.requestID));
			if (!ids.has(history.at(-1)?.id ?? '')) return 'changed';
			while (ids.has(history.at(-1)?.id ?? '')) state.words = history.pop()!.before;
			return 'undone';
		},
		standing: async (edits) =>
			history.some((entry) => edits.some((edit) => edit.requestID === entry.id))
				? 'applied'
				: 'undone',
		attach: async (file) => ({ id: 'media-1', name: file.name }),
		source: async (reference) => reference,
		destination: (wanted) => ({ frame: 12, ...wanted }),
		add: async (mediaIDs) => call('added', 'video_edit', { words: [...state.words, ...mediaIDs] })
	};
	return { editor, state, human: (next: string[]) => change('human', next) };
}

const call = (id: string, operation: string, args: Record<string, unknown> = {}): ChatCall => ({
	id,
	operation,
	arguments: args
});

function answer(content: string, calls: ChatCall[] = []): ChatAnswer {
	return {
		message: {
			role: 'assistant',
			content,
			...(calls.length && {
				tool_calls: calls.map(({ id, operation }) => ({ id, name: operation, arguments: '{}' }))
			})
		},
		calls,
		results: []
	};
}

/** Plays recorded answers in order and keeps what the server was sent. */
function recorded(answers: (ChatAnswer | Error)[]) {
	const sent: ChatRequest[] = [];
	return {
		sent,
		ask: async (request: ChatRequest, onText: (text: string) => void, signal: AbortSignal) => {
			sent.push({ ...request, messages: structuredClone(request.messages) });
			signal.throwIfAborted();
			const next = answers.shift();
			if (!next) throw new Error('The recording ended');
			if (next instanceof Error) throw next;
			if (next.message.content) onText(next.message.content);
			return next;
		}
	};
}

describe('a conversation with an open editor', () => {
	it('keeps the new question and request when cleared project facts arrive late', async () => {
		const { editor } = wordEditor();
		const old = Promise.withResolvers<string>();
		vi.spyOn(editor, 'facts').mockReturnValueOnce(old.promise);
		const { ask, sent } = recorded([
			answer('', [call('q', 'ask', { question: 'Which logo?' })]),
			answer('Done.')
		]);
		const chat = new EditorConversation({ editor, ask });
		const previous = chat.send('Old request');
		chat.clear();
		const next = chat.send('Add the logo');
		await vi.waitFor(() => expect(chat.question?.text).toBe('Which logo?'));
		old.resolve('Old context');
		await previous;
		expect(chat.question?.text).toBe('Which logo?');
		chat.question!.answer('Blue');
		await next;
		expect(sent[1]?.messages[0]?.content).toBe('Add the logo');
		expect(sent[1]?.context).toBe('Selected: Title');
	});

	it('does not replay the previous request when the new context cannot load', async () => {
		const { editor } = wordEditor();
		const { ask, sent } = recorded([answer('Done.')]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('First');
		vi.spyOn(editor, 'facts').mockRejectedValueOnce(new Error('Unavailable'));
		await chat.send('Second');
		expect(chat.canRetry(chat.turns[1]!)).toBe(false);
		await chat.retry();
		expect(sent).toHaveLength(1);
	});

	it('does not apply an approved cut after Stop, even in the same tick', async () => {
		const { editor, state } = wordEditor(['a', 'b', 'c']);
		const { ask } = recorded([answer('', [call('cut', 'video_edit', { words: ['a'] })])]);
		const chat = new EditorConversation({ editor, ask });
		const done = chat.send('Keep the intro');
		await vi.waitFor(() => expect(chat.question?.choices[0]).toBe('Go ahead'));
		chat.question!.answer('Go ahead');
		chat.stop();
		await done;
		expect(state.words).toEqual(['a', 'b', 'c']);
		expect(chat.turns[0]?.state).toBe('stopped');
	});

	it('ignores a second answer to an earlier question', async () => {
		const { editor } = wordEditor();
		const { ask } = recorded([
			answer('', [call('a', 'ask', { question: 'One?' }), call('b', 'ask', { question: 'Two?' })]),
			answer('Done.')
		]);
		const chat = new EditorConversation({ editor, ask });
		const done = chat.send('Ask twice');
		await vi.waitFor(() => expect(chat.question?.text).toBe('One?'));
		const first = chat.question!;
		first.answer('Yes');
		await vi.waitFor(() => expect(chat.question?.text).toBe('Two?'));
		first.answer('No');
		expect(chat.question?.text).toBe('Two?');
		chat.stop();
		await done;
	});

	it('plays a request in Portuguese: edit, result to the model, answer, undo', async () => {
		const { editor, state } = wordEditor();
		const { ask, sent } = recorded([
			answer('Vou mudar o título.', [
				call('c1', 'video_edit', { summary: 'Título mudado', words: ['título novo'] })
			]),
			answer('O título está mudado.')
		]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('Muda este título', { selected: true });

		const [turn] = chat.turns;
		expect(turn).toMatchObject({ reply: 'O título está mudado.', state: 'done' });
		expect(turn!.steps).toMatchObject([
			{ label: 'Título mudado', state: 'done', place: { item: 'title', frame: 12 } }
		]);
		expect(state.words).toEqual(['título novo']);
		expect(sent[0]!.context).toContain('Selected: Title');
		expect(sent[1]!.turnID).toBe(sent[0]!.turnID);
		expect(sent[1]!.messages.map((message) => message.role)).toEqual(['user', 'assistant', 'tool']);
		expect(sent[1]!.messages[2]).toMatchObject({
			tool_call_id: 'c1',
			content: expect.stringContaining('committed')
		});

		expect(await chat.undo(turn!)).toBe('undone');
		expect(state.words).toEqual(['old title']);
		expect(chat.turns[0]!.undone).toBe(true);
	});

	it('marks a request undone when the assistant takes it back', async () => {
		const { editor, state } = wordEditor();
		const { ask } = recorded([
			answer('', [call('c1', 'video_edit', { summary: 'New title', words: ['new title'] })]),
			answer('Done.'),
			answer('', [call('c2', 'editor_history_undo')]),
			answer('I took it back.')
		]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('Change the title');
		await chat.send('That is wrong, undo it');

		expect(state.words).toEqual(['old title']);
		expect(chat.turns).toMatchObject([{ undone: true }, { reply: 'I took it back.' }]);
	});

	it('does not undo over a later human edit', async () => {
		const { editor, state, human } = wordEditor();
		const { ask } = recorded([
			answer('', [call('c1', 'video_edit', { summary: 'New title', words: ['agent'] })]),
			answer('Done.')
		]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('Change it');
		human(['mine']);
		expect(await chat.undo(chat.turns[0]!)).toBe('changed');
		expect(state.words).toEqual(['mine']);
		expect(chat.turns[0]!.undone).toBeFalsy();
	});

	it('waits for a tapped or typed answer to a question', async () => {
		const { editor } = wordEditor();
		const { ask, sent } = recorded([
			answer('', [call('q', 'ask', { question: 'Which logo?', choices: ['Dark', 'Light'] })]),
			answer('I used the light one.')
		]);
		const chat = new EditorConversation({ editor, ask });
		const done = chat.send('Add the logo');
		await vi.waitFor(() => expect(chat.question?.choices).toEqual(['Dark', 'Light']));
		await chat.send('Light');
		await done;
		expect(sent[1]!.messages.at(-1)).toMatchObject({ role: 'tool', content: 'Light' });
		expect(chat.turns).toHaveLength(1);
		expect(chat.question).toBeNull();
	});

	it.each([
		{ said: 'Keep everything', left: 5, steps: 0 },
		{ said: 'Go ahead', left: 1, steps: 1 }
	])('asks before removing most of the video: $said', async ({ said, left, steps }) => {
		const { editor, state } = wordEditor(['a', 'b', 'c', 'd', 'e']);
		const { ask, sent } = recorded([
			answer('', [call('c1', 'video_edit', { summary: 'Kept the intro', words: ['a'] })]),
			answer('Done.')
		]);
		const chat = new EditorConversation({ editor, ask });
		const done = chat.send('Keep only the intro');
		await vi.waitFor(() => expect(chat.question?.text).toContain('1:30 of 2:00'));
		expect(state.words).toHaveLength(5);
		chat.question!.answer(said);
		await done;
		expect(state.words).toHaveLength(left);
		expect(chat.turns[0]!.steps).toHaveLength(steps);
		expect(chat.turns[0]!.edits).toHaveLength(steps);
		if (!steps) expect(sent[1]!.messages.at(-1)!.content).toContain('Nothing changed');
	});

	it('stops at once and keeps finished steps', async () => {
		const { editor, state } = wordEditor();
		let waiting = false;
		const first = recorded([
			answer('', [call('c1', 'video_edit', { summary: 'New title', words: ['agent'] })])
		]);
		const chat = new EditorConversation({
			editor,
			ask: (request, onText, signal) => {
				if (first.sent.length === 0) return first.ask(request, onText, signal);
				waiting = true;
				return new Promise((_, reject) =>
					signal.addEventListener('abort', () => reject(signal.reason))
				);
			}
		});
		const done = chat.send('Change it');
		await vi.waitFor(() => expect(waiting).toBe(true));
		expect(chat.busy).toBe(true);
		chat.stop();
		await done;
		expect(chat.busy).toBe(false);
		expect(chat.turns[0]).toMatchObject({ state: 'stopped', steps: [{ state: 'done' }] });
		expect(state.words).toEqual(['agent']);
		expect(await chat.undo(chat.turns[0]!)).toBe('undone');
	});

	it('goes on after an error in the middle without repeating the edit', async () => {
		const { editor, state } = wordEditor();
		const { ask, sent } = recorded([
			answer('', [call('c1', 'video_edit', { summary: 'New title', words: ['agent'] })]),
			new ChatError('offline'),
			answer('Done.')
		]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('Change it');
		expect(chat.turns[0]).toMatchObject({ state: 'failed', problem: 'offline' });
		expect(chat.canRetry(chat.turns[0]!)).toBe(true);
		await chat.retry();
		expect(chat.turns[0]).toMatchObject({ state: 'done', reply: 'Done.' });
		expect(state.history).toHaveLength(1);
		// The server records each try on its own.
		expect(sent[2]!.turnID).not.toBe(sent[1]!.turnID);
	});

	it('tells the model why an edit was refused and changes nothing', async () => {
		const { editor, state } = wordEditor();
		const { ask, sent } = recorded([
			answer('', [call('c1', 'video_edit', { summary: 'New title', fail: true })]),
			answer('That clip is locked. Unlock it and ask again.')
		]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('Change it');
		expect(sent[1]!.messages.at(-1)!.content).toContain('That clip is locked');
		expect(chat.turns[0]).toMatchObject({ state: 'done', steps: [{ state: 'failed' }], edits: [] });
		expect(state.words).toEqual(['old title']);
	});

	it('runs neighbouring reads together', async () => {
		const { editor, state } = wordEditor();
		const { ask, sent } = recorded([
			answer('', [call('a', 'timeline_inspect'), call('b', 'transcript_inspect')]),
			answer('It has one title.')
		]);
		const chat = new EditorConversation({ editor, ask });
		await chat.send('What is in here?');
		expect(state.together).toBe(2);
		expect(sent[1]!.messages.slice(-2).map((message) => message.tool_call_id)).toEqual(['a', 'b']);
		expect(chat.turns[0]!.steps).toEqual([]);
	});

	it('remembers earlier requests in words, also after a reload', async () => {
		const { editor } = wordEditor();
		let kept: ChatTurn[] = [];
		const before = new EditorConversation({
			editor,
			ask: recorded([
				answer('', [call('c1', 'video_edit', { summary: 'New title', words: ['agent'] })]),
				answer('Done.')
			]).ask,
			onChange: (turns) => (kept = turns)
		});
		await before.send('Change the title');

		const { ask, sent } = recorded([answer('You are welcome.')]);
		const after = new EditorConversation({
			editor,
			ask,
			turns: [...kept, { ...kept[0]!, id: 'cut', state: 'working' }]
		});
		expect(after.turns.at(-1)!.state).toBe('stopped');
		await after.send('Thanks');
		expect(sent[0]!.messages[0]).toMatchObject({ role: 'user', content: 'Change the title' });
		expect(sent[0]!.messages[1]!.content).toContain('[Done: New title]');
		expect(sent[0]!.messages.at(-1)!.content).toBe('Thanks');
	});
});

describe('the answer stream', () => {
	it('stops at the terminal event and releases the stream', async () => {
		const source = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(
					new TextEncoder().encode('{"type":"done"}\n{"type":"text","text":"late"}\n')
				);
				controller.close();
			}
		});
		const onText = vi.fn();
		await readChatAnswer(source, onText);
		expect(source.locked).toBe(false);
		expect(onText).not.toHaveBeenCalled();
	});

	const stream = (text: string, size = 7) =>
		new ReadableStream<Uint8Array>({
			start(controller) {
				const bytes = new TextEncoder().encode(text);
				for (let at = 0; at < bytes.length; at += size)
					controller.enqueue(bytes.slice(at, at + size));
				controller.close();
			}
		});
	const lines = (...events: object[]) => events.map((event) => JSON.stringify(event)).join('\n');

	it('gives words as they arrive, split anywhere, then the calls', async () => {
		const words: string[] = [];
		const read = await readChatAnswer(
			stream(
				lines(
					{ type: 'started' },
					{ type: 'heartbeat' },
					{ type: 'text', text: 'Título ' },
					{ type: 'text', text: 'maior' },
					{
						type: 'message',
						message: { role: 'assistant', content: 'Título maior' },
						calls: [call('a', 'ask')]
					},
					{ type: 'result', call_id: 'b', operation: 'search_operations', result: '[]' },
					{ type: 'done', next: 'tools' }
				)
			),
			(text) => words.push(text)
		);
		expect(words).toEqual(['Título ', 'maior']);
		expect(read.calls).toHaveLength(1);
		expect(read.results).toEqual([
			{ call_id: 'b', operation: 'search_operations', result: '[]', failed: false }
		]);
	});

	it.each([
		{ problem: 'failed', events: [{ type: 'started' }, { type: 'error', status: 502 }] },
		{ problem: 'offline', events: [{ type: 'started' }, { type: 'text', text: 'Half' }] }
	])('reports $problem', async ({ problem, events }) => {
		await expect(readChatAnswer(stream(lines(...events)), () => {})).rejects.toMatchObject({
			problem
		});
	});
});

/** A provider that answers when the test says so. */
function maker(ended: ChatGenerator['ended']) {
	const generator: ChatGenerator = {
		price: vi.fn(async () => ({
			request: { workspace_id: 'ws', model: 'sample', mode: 'write', prompt: 'Rain' },
			costMicrousd: 150_000,
			question: 'Generate with Sample for about $0.15?',
			detail: 'Rain'
		})),
		start: vi.fn(async () => 'run-1'),
		ended: vi.fn(ended)
	};
	return generator;
}

const finished = (result_media_ids: string[], error_message = '') => ({
	id: 'run-1',
	workspace_id: 'ws',
	model: 'sample',
	model_name: 'Sample',
	mode: 'write',
	type: 'video',
	prompt: 'Rain',
	inputs: {},
	options: {},
	state: result_media_ids.length ? ('completed' as const) : ('failed' as const),
	error_message,
	result_media_ids,
	cost_microusd: null,
	created_at: '',
	updated_at: ''
});

const make = (id = 'make') =>
	call(id, 'generate_media', { summary: 'Rain on glass', model: 'sample', mode: 'write' });

describe('new media in a conversation', () => {
	beforeEach(() => void vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }));
	afterEach(() => void vi.useRealTimers());

	it('starts nothing until the person agrees to the price', async () => {
		const { editor, state } = wordEditor();
		const generator = maker(async () => finished(['clip']));
		const { ask, sent } = recorded([answer('', [make()]), answer('All right.')]);
		const chat = new EditorConversation({ editor, ask, generator });
		const done = chat.send('Add some rain');
		await vi.waitFor(() => expect(chat.question?.text).toContain('$0.15'));
		expect(generator.start).not.toHaveBeenCalled();
		// Words are not a yes: they go back to the model, which prices again.
		await chat.send('yes, but longer');
		await done;
		expect(generator.start).not.toHaveBeenCalled();
		expect(sent[1]?.messages.at(-1)?.content).toContain('yes, but longer');
		expect(state.words).toEqual(['old title']);
	});

	it('goes on after the request, then adds the result as an edit to undo', async () => {
		const { editor, state } = wordEditor();
		const waits = [null, null, finished(['clip'])];
		const generator = maker(async () => waits.shift() ?? null);
		const { ask, sent } = recorded([
			answer('', [make()]),
			answer('It is being made.'),
			answer('Yes.')
		]);
		const saved: ChatTurn[][] = [];
		const chat = new EditorConversation({
			editor,
			ask,
			generator,
			onChange: (turns) => saved.push(turns)
		});
		const done = chat.send('Add some rain');
		await vi.waitFor(() => expect(chat.question).not.toBeNull());
		chat.question!.answer(chat.question!.choices[0]!);
		await done;
		expect(chat.turns[0]).toMatchObject({ state: 'done', reply: 'It is being made.' });
		expect(chat.turns[0]?.steps[0]).toMatchObject({ label: 'Rain on glass', state: 'running' });
		await chat.send('Is it there yet?');
		expect(JSON.stringify(sent.at(-1)?.messages)).toContain('Still being made: Rain on glass');

		await vi.advanceTimersByTimeAsync(13_000);
		expect(state.words).toEqual(['old title', 'clip']);
		expect(chat.turns[0]?.steps[0]).toMatchObject({ state: 'done' });
		expect(saved.at(-1)?.[0]?.edits).toHaveLength(1);
		expect(await chat.undo(chat.turns[0]!)).toBe('undone');
		expect(state.words).toEqual(['old title']);
		expect(generator.start).toHaveBeenCalledTimes(1);
	});

	it('finds a generation again after a reload and says why one failed', async () => {
		const { editor, state } = wordEditor();
		const kept: ChatTurn = {
			id: 'turn',
			request: 'Add some rain',
			files: [],
			reply: 'It is being made.',
			steps: [
				{
					id: 'make',
					label: 'Rain on glass',
					state: 'running',
					making: { run: 'run-1', destination: { frame: 12 } }
				}
			],
			edits: [],
			state: 'done'
		};
		const generator = maker(async () => finished([], 'The model could not make this.'));
		const chat = new EditorConversation({
			editor,
			ask: recorded([]).ask,
			generator,
			turns: [kept]
		});
		await vi.advanceTimersByTimeAsync(4_000);
		expect(chat.turns[0]?.steps[0]).toMatchObject({
			state: 'failed',
			problem: 'The model could not make this.'
		});
		expect(state.words).toEqual(['old title']);
	});

	it('starts a new request only after a finished result is in the project', async () => {
		const { editor, state } = wordEditor();
		const placing = Promise.withResolvers<void>();
		const add = editor.add;
		vi.spyOn(editor, 'add').mockImplementation(async (...args) => {
			await placing.promise;
			return add(...args);
		});
		const facts = vi.spyOn(editor, 'facts');
		const generator = maker(async () => finished(['clip']));
		const { ask } = recorded([
			answer('', [make()]),
			answer('It is being made.'),
			answer('', [call('edit', 'video_edit', { words: ['new title', 'clip'] })]),
			answer('Done.')
		]);
		const chat = new EditorConversation({ editor, ask, generator });
		const done = chat.send('Add some rain');
		await vi.waitFor(() => expect(chat.question).not.toBeNull());
		chat.question!.answer(chat.question!.choices[0]!);
		await done;
		await vi.advanceTimersByTimeAsync(5_000);
		expect(editor.add).toHaveBeenCalledTimes(1);
		const next = chat.send('Change the title');
		await vi.advanceTimersByTimeAsync(2_000);
		expect(facts).toHaveBeenCalledTimes(1);
		placing.resolve();
		await vi.advanceTimersByTimeAsync(2_000);
		await next;
		expect(chat.turns[0]?.steps[0]).toMatchObject({ state: 'done' });
		expect(state.words).toEqual(['new title', 'clip']);
	});

	it('leaves the result in Media when the conversation is cleared or the project closes', async () => {
		for (const leave of ['clear', 'close'] as const) {
			const { editor, state } = wordEditor();
			const generator = maker(async () => finished(['clip']));
			const { ask } = recorded([answer('', [make()]), answer('It is being made.')]);
			const chat = new EditorConversation({ editor, ask, generator });
			const done = chat.send('Add some rain');
			await vi.waitFor(() => expect(chat.question).not.toBeNull());
			chat.question!.answer(chat.question!.choices[0]!);
			await done;
			chat[leave]();
			await vi.advanceTimersByTimeAsync(10_000);
			expect(state.words).toEqual(['old title']);
		}
	});

	it('imports nothing when the conversation is cleared while it asks for the result', async () => {
		const { editor } = wordEditor();
		const result = Promise.withResolvers<ReturnType<typeof finished>>();
		const generator = maker(() => result.promise);
		const add = vi.spyOn(editor, 'add');
		const { ask } = recorded([answer('', [make()]), answer('It is being made.')]);
		const chat = new EditorConversation({ editor, ask, generator });
		const done = chat.send('Add some rain');
		await vi.waitFor(() => expect(chat.question).not.toBeNull());
		chat.question!.answer(chat.question!.choices[0]!);
		await done;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(generator.ended).toHaveBeenCalledOnce();
		chat.clear();
		result.resolve(finished(['clip']));
		await vi.advanceTimersByTimeAsync(10_000);
		expect(add).not.toHaveBeenCalled();
	});

	it('cancels an import that is still running when the conversation is cleared', async () => {
		const { editor, state } = wordEditor();
		const generator = maker(async () => finished(['clip']));
		const add = vi.spyOn(editor, 'add').mockImplementation(
			(_ids, _destination, signal) =>
				new Promise((_resolve, reject) => {
					signal.addEventListener('abort', () => reject(signal.reason));
				})
		);
		const { ask } = recorded([answer('', [make()]), answer('It is being made.'), answer('Hello.')]);
		const chat = new EditorConversation({ editor, ask, generator });
		const done = chat.send('Add some rain');
		await vi.waitFor(() => expect(chat.question).not.toBeNull());
		chat.question!.answer(chat.question!.choices[0]!);
		await done;
		await vi.advanceTimersByTimeAsync(10_000);
		expect(add).toHaveBeenCalledOnce();
		expect(chat.turns[0]?.steps[0]).toMatchObject({ state: 'running' });
		chat.clear();
		void chat.send('Say hello');
		await vi.advanceTimersByTimeAsync(2_000);
		expect(chat.turns).toMatchObject([{ request: 'Say hello', reply: 'Hello.', state: 'done' }]);
		expect(state.words).toEqual(['old title']);
	});

	it('drops the question about a finished result when the conversation is cleared', async () => {
		const { editor, state } = wordEditor();
		const generator = maker(async () => finished(['clip']));
		vi.spyOn(editor, 'add').mockResolvedValue(call('added', 'video_edit', { words: [] }));
		const { ask, sent } = recorded([
			answer('', [make()]),
			answer('It is being made.'),
			answer('Hello.')
		]);
		const chat = new EditorConversation({ editor, ask, generator });
		const done = chat.send('Add some rain');
		await vi.waitFor(() => expect(chat.question).not.toBeNull());
		chat.question!.answer(chat.question!.choices[0]!);
		await done;
		await vi.advanceTimersByTimeAsync(10_000);
		const pending = chat.question!;
		expect(pending.choices).toHaveLength(2);
		chat.clear();
		expect(chat.question).toBeNull();
		pending.answer(pending.choices[0]!);
		const next = chat.send('Say hello');
		await vi.advanceTimersByTimeAsync(2_000);
		await next;
		expect(sent).toHaveLength(3);
		expect(chat.turns).toMatchObject([{ request: 'Say hello', reply: 'Hello.', state: 'done' }]);
		expect(state.words).toEqual(['old title']);
	});
});
