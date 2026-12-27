export { priorityOptions as priorities } from './inbox.ts';
import { m } from '#lib/paraglide/messages.js';
import { getLocaleTag } from '#lib/i18n.ts';
import type { components } from '#lib/api/types.js';

export type Issue = components['schemas']['OwnerIssue'];

export function states() {
	return [
		{ value: 'open', icon: 'inbox', label: m.owner_issues_open() },
		{ value: 'acknowledged', icon: 'eye', label: m.owner_issues_acknowledged() },
		{ value: 'watching', icon: 'notification', label: m.owner_issues_watching() },
		{ value: 'resolved', icon: 'check', label: m.owner_inbox_resolved() }
	] as const;
}

export function sources() {
	return [
		{ value: 'diagnostic', icon: 'devices', label: m.settings_instance_plan_self_hosted() },
		{ value: 'cloud', icon: 'workspace', label: m.owner_issues_cloud() },
		{ value: 'github', icon: 'github', label: m.owner_issues_github() },
		{ value: 'posthog', icon: 'analytics', label: m.owner_issues_posthog() },
		{ value: 'manual', icon: 'edit', label: m.owner_issues_manual() }
	] as const;
}

export function sourceLabel(issue: Issue) {
	if (issue.source === 'feedback') {
		if (issue.category === 'bug') return m.feedback_category_bug();
		if (issue.category === 'idea') return m.feedback_category_idea();
		if (issue.category === 'question') return m.common_question();
		return m.review_feedback();
	}
	return sources().find((item) => item.value === issue.source)?.label ?? issue.source;
}

export function number(value: number) {
	return value.toLocaleString(getLocaleTag());
}
