/* oxlint-disable anti-slop/require-safety-comment-for-type-assertion -- Huma owns the request and stream schemas. */
import { client } from '#lib/api/client.ts';
import type { components } from '#lib/api/types.js';
import { ChatError, readChatAnswer } from './stream';
import type { ConversationOptions } from './conversation.svelte';

type AssistantBody = components['schemas']['EditorAssistantInputBody'];

/** Asks the server for one model answer over the conversation so far. */
export function askServer(target: {
	workspaceID: string;
	projectID: string;
	kind: 'video' | 'image';
	/** The connected session, which lets the server search this editor's commands. */
	sessionID: () => string | null;
	style: () => { id: string; version: number };
}): ConversationOptions['ask'] {
	return async (request, onText, signal) => {
		const style = target.style();
		let answer;
		try {
			answer = await client.POST('/editor-agent/assistant', {
				parseAs: 'stream',
				signal,
				body: {
					workspace_id: target.workspaceID,
					project_id: target.projectID,
					editor_kind: target.kind,
					session_id: target.sessionID() ?? '',
					turn_id: request.turnID,
					commands: request.commands,
					context: request.context,
					style_id: style.id,
					style_version: style.version,
					messages: request.messages as AssistantBody['messages']
				}
			});
		} catch (error) {
			if (signal.aborted) throw error;
			throw new ChatError('offline');
		}
		if (answer.error || !answer.data) {
			const status = answer.response?.status;
			if (status === 403 || status === 401) throw new ChatError('unavailable');
			throw new ChatError(status === 400 ? 'too_long' : 'failed');
		}
		try {
			return await readChatAnswer(answer.data, onText);
		} catch (error) {
			if (signal.aborted || error instanceof ChatError) throw error;
			throw new ChatError('offline');
		}
	};
}
