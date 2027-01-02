import type { components } from '#lib/api/types.js';
import { getLocaleTag } from '#lib/i18n.ts';
import { m } from '#lib/paraglide/messages.js';
import { namelessPerson } from '#lib/person-name.ts';
import { getPlatformName } from '#lib/utils.ts';

type Notification = components['schemas']['UserNotification'];
type NotificationAction = components['schemas']['NotificationAction'];
type NotificationSubject = components['schemas']['NotificationSubject'];

const ownershipKind = 'organization_ownership_nomination';
const ownershipReviewAction = 'ownership_transfer.review';

interface NotificationPresentation {
	title: string;
	body: string;
	actions: NotificationAction[];
}

interface SemanticNotificationPayload {
	kind?: string;
	organization_name?: string;
	state?: string;
	scheduled_at_risk?: boolean;
}

interface SemanticPayloadRecord {
	kind?: unknown;
	organization_name?: unknown;
	state?: unknown;
	scheduled_at_risk?: unknown;
}

/**
 * Says what happened, to which post and by whom. `stack` holds every notification the
 * row stands for, newest first. Without a subject the stored text is all there is.
 */
export function presentNotification(
	notification: Notification,
	stack: readonly Notification[] = [notification]
): NotificationPresentation {
	const actions = (notification.actions ?? []).map((action) =>
		action.label === 'Reconnect account'
			? { ...action, label: m.common_reconnect_account() }
			: action
	);
	if (notification.type !== 'ownership_transfer') {
		const described = notification.subject && describe(notification, notification.subject, stack);
		return {
			title: notification.title,
			body: notification.body,
			...described,
			actions
		};
	}
	const payload = parseSemanticPayload(notification.payload_json);
	if (payload.kind !== ownershipKind || !payload.organization_name) {
		return { title: notification.title, body: notification.body, actions };
	}
	return {
		title: m.notifications_ownership_transfer_title(),
		body: m.notifications_ownership_transfer_body({
			organization: payload.organization_name
		}),
		actions: actions.map((action) =>
			action.label === ownershipReviewAction
				? { ...action, label: m.notifications_ownership_transfer_review() }
				: action
		)
	};
}

type Description = Partial<Pick<NotificationPresentation, 'title' | 'body'>>;

function describe(
	notification: Notification,
	subject: NotificationSubject,
	stack: readonly Notification[]
): Description | undefined {
	const post = isolate(quote(subject.post_text));
	switch (notification.type) {
		case 'publish_failed':
			return post ? describeFailure(subject, post) : undefined;
		case 'post_published':
			return post
				? {
						title: m.notifications_post_live({ post }),
						body: networkList(subject, 'published') || notification.body
					}
				: undefined;
		case 'post_review':
			return post ? describeReview(notification, post) : undefined;
		case 'account_needs_attention':
			return subject.account && subject.platform
				? {
						title: m.notifications_reconnect({
							account: isolate(subject.account),
							platform: getPlatformName(subject.platform)
						}),
						body:
							post && parseSemanticPayload(notification.payload_json).scheduled_at_risk
								? m.notifications_reconnect_at_risk({ post })
								: m.notifications_reconnect_paused()
					}
				: undefined;
		case 'new_engagement':
			return subject.kind
				? {
						title: engagementTitle(subject, post, stack),
						body: subject.excerpt ?? ''
					}
				: undefined;
		case 'new_message':
			return subject.kind
				? {
						title:
							stack.length > 1
								? m.notifications_messaged_many({
										person: personName(subject),
										count: stack.length
									})
								: m.notifications_messaged({ person: personName(subject) }),
						body: subject.excerpt ?? ''
					}
				: undefined;
		case 'reply_failed': {
			if (!subject.kind) return undefined;
			const person = personName(subject);
			const message = subject.kind === 'message';
			if (parseSemanticPayload(notification.payload_json).state === 'unconfirmed') {
				return {
					title: message
						? m.notifications_message_unconfirmed({ person })
						: m.notifications_response_unconfirmed({ person }),
					body: m.notifications_check_before_resending()
				};
			}
			return {
				title: message
					? m.notifications_message_failed({ person })
					: m.notifications_response_failed({ person }),
				body: subject.excerpt ?? ''
			};
		}
	}
}

function describeFailure(subject: NotificationSubject, post: string): Description {
	const failed = (subject.destinations ?? []).filter(({ status }) => status === 'failed');
	if (failed.length === 0) {
		return subject.post_status === 'published'
			? {
					title: m.notifications_post_live({ post }),
					body: m.notifications_post_recovered()
				}
			: { title: m.notifications_post_failed_somewhere({ post }), body: '' };
	}
	const reasons = new Set(failed.map(({ reason }) => reason ?? ''));
	return {
		title: m.notifications_post_failed({
			networks: networkList(subject, 'failed'),
			post
		}),
		body:
			reasons.size === 1
				? (failed[0].reason ?? '')
				: failed
						.filter(({ reason }) => reason)
						.map(({ platform, reason }) => `${getPlatformName(platform)}: ${reason}`)
						.join(' ')
	};
}

function describeReview(notification: Notification, post: string): Description | undefined {
	switch (parseSemanticPayload(notification.payload_json).state) {
		case 'pending':
			return { title: m.notifications_review_pending({ post }) };
		case 'approved':
			return { title: m.notifications_review_approved({ post }) };
		case 'changes_requested':
			return { title: m.notifications_review_changes({ post }) };
	}
}

function engagementTitle(
	subject: NotificationSubject,
	post: string,
	stack: readonly Notification[]
): string {
	const person = personName(subject);
	if (subject.kind === 'mention') return m.notifications_mentioned({ person });
	if (subject.kind === 'review') return m.notifications_reviewed({ person });
	if (!post) return m.notifications_replied_untitled({ person });
	const people = [...new Set(stack.map((item) => personName(item.subject)))];
	if (people.length === 1) return m.notifications_replied({ person, post });
	return people.length === 2
		? m.notifications_replied_two({ person, other: people[1], post })
		: m.notifications_replied_many({ person, count: people.length - 1, post });
}

function networkList(subject: NotificationSubject, status: 'published' | 'failed'): string {
	const names = (subject.destinations ?? [])
		.filter((destination) => destination.status === status)
		.map(({ platform }) => getPlatformName(platform));
	return new Intl.ListFormat(getLocaleTag(), { type: 'conjunction' }).format(new Set(names));
}

function personName(subject: NotificationSubject | undefined): string {
	if (subject?.person) return isolate(subject.person);
	return subject?.platform ? namelessPerson(subject.platform) : m.notifications_someone();
}

/** Enough of the post to know it by. A longer quote would push what happened out of sight. */
function quote(text = ''): string {
	const characters = Array.from(text);
	if (characters.length <= 48) return text;
	return `${characters
		.slice(0, 47)
		.join('')
		.replace(/[\s.,;:]+\S{0,12}$/u, '')}…`;
}

/** Keeps a name or quote in its own direction inside a sentence that runs the other way. */
function isolate(text: string | undefined): string {
	return text ? `\u2068${text}\u2069` : '';
}

function parseOptionalPayloadString(value: unknown): string | undefined {
	return typeof value === 'string' ? value : undefined;
}

function parseSemanticPayload(raw: string): SemanticNotificationPayload {
	try {
		const parsed: unknown = JSON.parse(raw);
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
		// SAFETY: The guard above proves JSON.parse returned a non-array object; the local
		// SemanticPayloadRecord keeps only the optional fields this parser accepts.
		const payload = parsed as SemanticPayloadRecord;
		return {
			kind: parseOptionalPayloadString(payload.kind),
			organization_name: parseOptionalPayloadString(payload.organization_name),
			state: parseOptionalPayloadString(payload.state),
			scheduled_at_risk: payload.scheduled_at_risk === true
		};
	} catch {
		return {};
	}
}

export function isSafeLocalNotificationHref(href: string | undefined): href is string {
	return Boolean(href?.startsWith('/') && !href.startsWith('//') && !href.includes('\\'));
}

/** Where opening the notification goes: its own link, or else its first link action. */
export function notificationHref(notification: Notification): string | undefined {
	const href =
		notification.href ||
		(notification.actions ?? []).find((action) => !action.operation && action.href)?.href;
	return isSafeLocalNotificationHref(href) ? href : undefined;
}
