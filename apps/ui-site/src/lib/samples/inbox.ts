import type { Samples } from './api.ts';
import { postOf, renditionID } from './posts.ts';
import {
	accountByID,
	accountOf,
	accounts,
	iso,
	logo,
	minutesAgo,
	postID,
	postSpecs,
	workspaceID,
	type Platform,
	type Schemas
} from './world.ts';

type Item = Schemas['EngagementItem'];
type Triage = NonNullable<Schemas['CommentTriage']['intent']>;

interface Remark {
	person: string;
	handle: string;
	platform: Platform;
	post: string;
	body: string;
	minutes: number;
	intent: Triage;
	read?: boolean;
	liked?: boolean;
	/** What the studio wrote back. */
	answer?: string;
	followUp?: boolean;
}

const remarks: Remark[] = [
	{
		person: 'Inês Couto',
		handle: 'inescouto.casa',
		platform: 'instagram',
		post: 'kiln-open',
		body: 'Do the cups fit under an espresso machine? Mine has about 9 cm of space.',
		minutes: 14,
		intent: 'question'
	},
	{
		person: 'Tomás Avelar',
		handle: 'tomas.avelar',
		platform: 'threads',
		post: 'handle-question',
		body: 'Three fingers. This is not up for debate.',
		minutes: 52,
		intent: 'feedback'
	},
	{
		person: 'Cafe Doca Nova',
		handle: 'docanova.cafe',
		platform: 'facebook',
		post: 'kiln-open',
		body: 'We open a second place in spring and would need about sixty of these. Could you do that by April?',
		minutes: 96,
		intent: 'lead'
	},
	{
		person: 'Greta Holm',
		handle: 'greta@craft.example',
		platform: 'mastodon',
		post: 'handle-question',
		body: 'Two, with the thumb on top. The third finger is there for moral support.',
		minutes: 210,
		intent: 'feedback'
	},
	{
		person: 'Noor Haddad',
		handle: 'noorprints.example',
		platform: 'bluesky',
		post: 'before-after',
		body: 'Is that copper carbonate or oxide? The pooling near the foot is beautiful.',
		minutes: 340,
		intent: 'question',
		read: true,
		followUp: true
	},
	{
		person: 'Rui Falcão',
		handle: 'ruifalcao',
		platform: 'instagram',
		post: 'evening-print',
		body: 'My parcel says delivered but it is not here. Order 1182.',
		minutes: 480,
		intent: 'support'
	},
	{
		person: 'Mila Sørensen',
		handle: 'mila.draws',
		platform: 'instagram',
		post: 'handle-question',
		body: 'I drink from the side without the handle, so I cannot vote.',
		minutes: 1150,
		intent: 'feedback',
		read: true,
		liked: true,
		answer: 'A third option we had not considered. Noted for the summer batch.'
	},
	{
		person: 'Pedro Nunes',
		handle: 'pedro.nunes.ceramica',
		platform: 'threads',
		post: 'price-note',
		body: 'Thank you for writing this down. I am sending it to everyone who asks me why my bowls cost what they cost.',
		minutes: 1700,
		intent: 'praise',
		read: true,
		liked: true
	},
	{
		person: 'Olga Brandt',
		handle: 'olga.brandt',
		platform: 'facebook',
		post: 'saturday-class',
		body: 'Are the classes also in English?',
		minutes: 2900,
		intent: 'question',
		read: true,
		answer: 'Yes, both. We switch halfway through most sentences anyway.'
	},
	{
		person: 'Greta Holm',
		handle: 'greta@craft.example',
		platform: 'mastodon',
		post: 'linocut-carving',
		body: 'The two new stars are my favourite part.',
		minutes: 4300,
		intent: 'praise',
		read: true
	}
];

function itemOf(remark: Remark, index: number): Item {
	const post = postOf(postID(remark.post));
	const account = accountOf(remark.platform);
	const at = minutesAgo(remark.minutes);
	return {
		id: `sample-comment-${index}`,
		workspace_id: workspaceID,
		social_account_id: account.id,
		account_username: account.username,
		platform: remark.platform,
		kind: 'comment',
		author_name: remark.person,
		author_handle: remark.handle,
		author_avatar_url: '',
		author_remote_id: remark.handle,
		body: remark.body,
		attachments: [],
		created_at: at,
		remote_created_at: at,
		updated_at: at,
		last_seen_at: at,
		remote_id: `sample-remote-${index}`,
		parent_remote_id: '',
		conversation_remote_id: `sample-thread-${index}`,
		publication_id: post.id,
		publication_title: post.title,
		publication_excerpt: post.source_text,
		publication_thumbnail_url: post.media?.[0]?.url,
		rendition_id: renditionID(
			postSpecs.find(({ id }) => id === remark.post)!,
			remark.platform
		),
		provider_post_url: `${account.address}/${remark.post}`,
		is_ours: false,
		hidden: false,
		liked: remark.liked ?? false,
		can_reply: true,
		can_like: !remark.liked,
		can_unlike: remark.liked ?? false,
		can_hide: remark.platform !== 'mastodon',
		can_delete: false,
		...(remark.read && { read_at: at }),
		...(remark.followUp && { follow_up_at: at }),
		...(remark.answer && { replied_at: minutesAgo(remark.minutes - 20) }),
		triage: {
			intent: remark.intent,
			needs_reply: !remark.answer && !['praise', 'feedback'].includes(remark.intent),
			suspected_spam: false
		}
	};
}

let items = remarks.map(itemOf);
const answers = new Map(
	remarks.flatMap(({ answer }, index) => (answer ? [[items[index].id, [answer]] as const] : []))
);

function answerOf(item: Item, body: string, index: number): Item {
	const account = accountByID(item.social_account_id)!;
	return {
		...item,
		id: `${item.id}-answer-${index}`,
		remote_id: `${item.remote_id}-answer-${index}`,
		parent_remote_id: item.remote_id,
		author_name: 'Little Tram Studio',
		author_handle: account.username,
		author_avatar_url: logo,
		body,
		is_ours: true,
		liked: false,
		can_reply: false,
		can_like: false,
		can_unlike: false,
		can_hide: false,
		created_at: item.replied_at ?? item.created_at,
		remote_created_at: item.replied_at ?? item.created_at,
		triage: undefined
	};
}

const intents = new Map<string, Triage>([
	['leads', 'lead'],
	['questions', 'question'],
	['support', 'support']
]);

function find(query: URLSearchParams): Item[] {
	const words = (query.get('search') ?? '').toLowerCase();
	const triage = query.get('triage_filter') ?? '';
	const on = (name: string) => query.get(name) === 'true';
	return items.filter(
		(item) =>
			(query.get('kind') ?? 'comment') === 'comment' &&
			Boolean(item.archived_at) === on('archived') &&
			(!query.get('platform') || item.platform === query.get('platform')) &&
			(!query.get('account_id') || item.social_account_id === query.get('account_id')) &&
			(!query.get('publication_id') || item.publication_id === query.get('publication_id')) &&
			(!on('unread_only') || !item.read_at) &&
			(!on('follow_up_only') || Boolean(item.follow_up_at)) &&
			(!intents.has(triage) || item.triage?.intent === intents.get(triage)) &&
			(triage !== 'needs_reply' || item.triage?.needs_reply) &&
			triage !== 'suspected_spam' &&
			(!words || `${item.author_name} ${item.body}`.toLowerCase().includes(words))
	);
}

const conversation = (
	name: string,
	handle: string,
	platform: Platform,
	text: string,
	minutes: number,
	unread = 0
): Schemas['Conversation'] => ({
	id: `sample-chat-${handle}`,
	workspace_id: workspaceID,
	social_account_id: accountOf(platform).id,
	platform,
	counterpart_name: name,
	counterpart_handle: handle,
	counterpart_avatar_url: '',
	counterpart_remote_id: handle,
	created_at: minutesAgo(minutes + 90),
	updated_at: minutesAgo(minutes),
	last_message_at: minutesAgo(minutes),
	last_message_preview: text,
	last_remote_message_id: `${handle}-last`,
	remote_conversation_id: handle,
	unread_count: unread,
	...(!unread && { read_at: minutesAgo(minutes - 1) })
});

export const conversations = [
	conversation(
		'Joana Lima',
		'joanalima.studio',
		'instagram',
		'Could I pick up the order on Saturday instead?',
		33,
		1
	),
	conversation(
		'Cafe Doca Nova',
		'docanova.cafe',
		'facebook',
		'Sent you our opening dates. No rush before Monday.',
		105,
		1
	),
	conversation(
		'Noor Haddad',
		'noorprints.example',
		'bluesky',
		'Happy to swap a print for a cup, if you still do that.',
		1500
	)
];

const direct = (
	{ id, counterpart_handle }: Schemas['Conversation'],
	body: string,
	created_at: string,
	outgoing = false
): Schemas['DirectMessage'] => ({
	id: `${id}-${created_at}`,
	workspace_id: workspaceID,
	conversation_id: id,
	remote_message_id: `${id}-${created_at}`,
	author_remote_id: outgoing ? workspaceID : counterpart_handle,
	direction: outgoing ? 'outbound' : 'inbound',
	body,
	attachments_json: '[]',
	send_status: outgoing ? 'sent' : '',
	error_message: '',
	created_at,
	updated_at: created_at
});
const chatOf = (id: string) => conversations.find((chat) => chat.id === id)!;
let messages = conversations.map((chat) =>
	direct(chat, chat.last_message_preview, chat.last_message_at!)
);

const unread = () => items.filter((item) => !item.read_at && !item.archived_at).length;
export const waitingComments = () => items.filter((item) => item.triage?.needs_reply);

export const inboxSamples: Samples = {
	'/inbox/summary': {
		get: () => ({
			unread_comments: unread(),
			unread_conversations: conversations.filter((chat) => chat.unread_count).length
		})
	},
	'/inbox/changes': {
		// The real address answers when something happens. Here nothing does, so it stays quiet.
		get: async ({ query, signal }) => {
			if (query.get('cursor')) {
				await new Promise<void>((resolve, reject) => {
					const timer = setTimeout(() => {
						signal.removeEventListener('abort', cancel);
						resolve();
					}, 25_000);
					function cancel() {
						clearTimeout(timer);
						reject(signal.reason);
					}
					signal.addEventListener('abort', cancel, { once: true });
				});
			}
			return { changes: [], conversations: [], messages: [], cursor: '1', reset: false };
		}
	},
	'/inbox/activity': { post: null },
	'/engagement': {
		get: ({ query }) => {
			const found = find(query);
			return { items: found, total: found.length, sync_states: [], triage_enabled: true };
		}
	},
	'/engagement/refresh': { post: { queued: accounts.length, status: 'queued' } },
	'/engagement/triage': { get: { available: true, enabled: true } },
	'/engagement/{item_id}': {
		get: ({ params }) => {
			const item = items.find(({ id }) => id === params.item_id)!;
			const replies = (answers.get(item.id) ?? []).map((body, index) =>
				answerOf(item, body, index)
			);
			return { item, parents: [], replies };
		}
	},
	'/engagement/{id}/automation': { get: [] },
	'/engagement/state': {
		post: async ({ json }) => {
			const body = await json<Schemas['SetEngagementStateInputBody']>();
			const stamp = iso(new Date());
			const set = (value: boolean | undefined, before: string | undefined) =>
				value === undefined ? before : value ? stamp : undefined;
			items = items.map((item) =>
				body.ids?.includes(item.id)
					? {
							...item,
							read_at: set(body.read, item.read_at),
							archived_at: set(body.archived, item.archived_at),
							follow_up_at: set(body.follow_up, item.follow_up_at)
						}
					: item
			);
			return null;
		}
	},
	'/messages': {
		get: { items: conversations, total: conversations.length, sync_states: [] }
	},
	'/messages/{conversation_id}': {
		get: ({ params }) => ({
			conversation: chatOf(params.conversation_id),
			items: messages.filter((message) => message.conversation_id === params.conversation_id)
		})
	},
	'/messages/{conversation_id}/state': { post: null },
	'/messages/{conversation_id}/send': {
		post: async ({ params, json }) => {
			const { message } = await json<Schemas['SendMessageInputBody']>();
			const sent = direct(chatOf(params.conversation_id), message, iso(new Date()), true);
			messages = [...messages, sent];
			return sent;
		}
	},
	'/messages/refresh': { post: { queued: accounts.length, status: 'queued' } },
	'/people/regulars': { get: { items: [] } },
	'/people/person': { get: {} }
};
