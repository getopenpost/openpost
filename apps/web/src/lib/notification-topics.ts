import { m } from '#lib/paraglide/messages.js';
import type { components } from '#lib/api/types.js';
import type { ThemeIconRole } from '@openpost/ui/themes/index';
import type { ProtectedIconRole } from '@openpost/ui/themes/icons/index';

export type NotificationTopicDefinition = components['schemas']['TopicDefinition'];
export type NotificationEmailFrequency = 'off' | 'immediate' | 'daily';

const notificationPresentation = {
	post_review: {
		label: m.notifications_event_post_review,
		icon: { kind: 'theme', role: 'feedback' }
	},
	post_published: {
		label: m.common_post_published,
		icon: { kind: 'protected', role: 'success' }
	},
	publish_failed: {
		label: m.notifications_event_publish_failed,
		icon: { kind: 'protected', role: 'error' }
	},
	account_needs_attention: {
		label: m.notifications_event_account_needs_attention,
		icon: { kind: 'theme', role: 'user' }
	},
	workflow_approval: {
		label: m.notifications_event_workflow_approval,
		icon: { kind: 'theme', role: 'feedback' }
	},
	workflow_failed: {
		label: m.notifications_event_workflow_failed,
		icon: { kind: 'protected', role: 'error' }
	},
	ai_work_finished: {
		label: m.notifications_event_ai_work_finished,
		icon: { kind: 'theme', role: 'sparkles' }
	},
	copy_needs_decision: {
		label: m.notifications_event_copy_needs_decision,
		icon: { kind: 'theme', role: 'feedback' }
	},
	new_engagement: {
		label: m.notifications_event_new_engagement,
		icon: { kind: 'theme', role: 'feedback' }
	},
	new_message: {
		label: m.notifications_event_new_message,
		icon: { kind: 'theme', role: 'mail' }
	},
	reply_failed: {
		label: m.notifications_event_reply_failed,
		icon: { kind: 'theme', role: 'reply' }
	},
	workspace_invite: {
		label: m.common_workspace_invitation,
		icon: { kind: 'theme', role: 'growth' }
	},
	ownership_transfer: {
		label: m.notifications_event_ownership_transfer,
		icon: { kind: 'theme', role: 'growth' }
	},
	security_action: {
		label: m.notifications_event_security_action,
		icon: { kind: 'theme', role: 'notification' }
	},
	access_changed: {
		label: m.notifications_event_access_changed,
		icon: { kind: 'theme', role: 'notification' }
	},
	critical_billing: {
		label: m.notifications_event_critical_billing,
		icon: { kind: 'theme', role: 'notification' }
	}
} as const;

type KnownNotificationTopic = keyof typeof notificationPresentation;

export function notificationTopicGroups(definitions: NotificationTopicDefinition[]) {
	const groups = new Map<string, NotificationTopicDefinition[]>();
	for (const definition of definitions) {
		groups.set(definition.group, [...(groups.get(definition.group) ?? []), definition]);
	}
	return [...groups].map(([id, topics]) => ({ id, label: groupLabel(id), topics }));
}

export function notificationTopicEmailFrequencies(
	definition: NotificationTopicDefinition
): NotificationEmailFrequency[] {
	return (definition.email_frequencies ?? []).filter(
		(frequency): frequency is NotificationEmailFrequency =>
			frequency === 'off' || frequency === 'immediate' || frequency === 'daily'
	);
}

function groupLabel(group: string): string {
	if (group === 'publishing') return m.notifications_group_publishing();
	if (group === 'conversations') return m.notifications_group_conversations();
	if (group === 'workspace') return m.settings_workspace();
	if (group === 'account') return m.notifications_group_account();
	return m.notifications_type_unknown();
}

export function notificationTopicLabel(type: string): string {
	return isKnownNotificationTopic(type)
		? notificationPresentation[type].label()
		: m.notifications_type_unknown();
}

export type NotificationTopicIcon =
	| { kind: 'theme'; role: ThemeIconRole }
	| { kind: 'protected'; role: ProtectedIconRole };

export function notificationTopicIcon(type: string): NotificationTopicIcon {
	return isKnownNotificationTopic(type)
		? notificationPresentation[type].icon
		: { kind: 'theme', role: 'notification' };
}

export type NotificationTone = 'error' | 'warning' | 'success' | 'neutral';

const TONES = new Map<string, NotificationTone>([
	['publish_failed', 'error'],
	['reply_failed', 'error'],
	['workflow_failed', 'error'],
	['account_needs_attention', 'warning'],
	['critical_billing', 'warning'],
	['post_published', 'success']
]);

/** How loudly a notification's icon reads: failures stand out from routine news. */
export function notificationTopicTone(type: string): NotificationTone {
	return TONES.get(type) ?? 'neutral';
}

export function isKnownNotificationTopic(type: string): type is KnownNotificationTopic {
	return type in notificationPresentation;
}
