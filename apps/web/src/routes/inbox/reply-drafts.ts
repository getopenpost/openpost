import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import { z } from 'zod';
import { KeptMap, keptText } from '#lib/kept-map.svelte.ts';
import { pendingDrafts } from './pending-drafts.ts';
import type { SentReply } from './engagement/engagement-conversation.svelte';

const keepWords = (text: string) => Boolean(text.trim());

export const messageDrafts = pendingDrafts((workspace: string) => ({
	drafts: new KeptMap(workspace, 'messages:drafts', keptText, keepWords),
	sendErrors: new KeptMap(workspace, 'messages:not-sent', keptText),
	outgoing: new SvelteMap<string, { body: string; at: string }>(),
	uncertain: new SvelteSet<string>()
}));

const sentReply: z.ZodType<SentReply> = z.object({
	text: z.string(),
	jobId: z.string().optional(),
	platform: z.string().optional(),
	state: z.enum(['sending', 'sent', 'failed'])
});

export const engagementDrafts = pendingDrafts((workspace: string) => ({
	drafts: new KeptMap(workspace, 'engagement:replies', keptText, keepWords),
	sendErrors: new KeptMap(workspace, 'engagement:not-sent', keptText),
	// Watch a pending reply again after a reload so a refusal still brings its words back.
	sentReplies: new KeptMap(
		workspace,
		'engagement:sending',
		sentReply,
		(reply) => reply.state === 'sending'
	),
	recovered: new KeptMap(workspace, 'engagement:recovered', keptText),
	/** What an item waits for. Only a reply counts as sending. */
	busy: new SvelteMap<string, string>()
}));
