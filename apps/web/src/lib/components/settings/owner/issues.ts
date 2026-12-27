import { m } from '#lib/paraglide/messages.js';
import { getLocaleTag } from '#lib/i18n.ts';
import type { components } from '#lib/api/types.js';

export type Issue = components['schemas']['OwnerIssue'];

export function priorities() {
	return [
		{ value: 'urgent', label: m.owner_inbox_urgent() },
		{ value: 'high', label: m.common_high() },
		{ value: 'normal', label: m.owner_inbox_normal() },
		{ value: 'low', label: m.owner_inbox_low() }
	] as const;
}

export function states() {
	return [
		{ value: 'open', label: m.owner_issues_open() },
		{ value: 'acknowledged', label: m.owner_issues_acknowledged() },
		{ value: 'watching', label: m.owner_issues_watching() },
		{ value: 'resolved', label: m.owner_inbox_resolved() }
	] as const;
}

export function sources() {
	return [
		{ value: 'diagnostic', label: m.settings_instance_plan_self_hosted() },
		{ value: 'cloud', label: m.owner_issues_cloud() },
		{ value: 'github', label: m.owner_issues_github() },
		{ value: 'posthog', label: m.owner_issues_posthog() },
		{ value: 'manual', label: m.owner_issues_manual() }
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
