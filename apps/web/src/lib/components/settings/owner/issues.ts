export { priorityOptions as priorities } from './inbox.ts';
import { m } from '#lib/paraglide/messages.js';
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
		{ value: 'diagnostic', icon: 'devices', label: m.founder_diagnostics() },
		{ value: 'browser', icon: 'code', label: m.owner_issues_browser() },
		{ value: 'unverified', icon: 'help', label: m.owner_issues_unverified() },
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

/** What an issue's impact counts: people, unless only machines reported it. */
export function impactLabel(issue: Issue) {
	if (issue.source === 'diagnostic' || issue.source === 'browser')
		return m.owner_issues_installations();
	if (issue.source === 'unverified') return m.owner_issues_networks();
	return m.owner_issues_impact();
}
