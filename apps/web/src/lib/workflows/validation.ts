import { stepLocations } from './operations';
import { referenceTokens, referenceParts } from './reference-path';
/* oxlint-disable anti-slop/no-runtime-typeof -- This form validator checks arbitrary user-authored JSON literals before publishing or testing a workflow. */
import type { Definition, Value, WorkflowData } from './api';
import { createAvailableReferences } from './catalog';
import { stepFields, type FieldSpec, type Reference } from './fields';
import { m } from '#lib/paraglide/messages.js';
export type Issue = { node: string; field: string; message: string };
export function referenceExists(reference: string, references: Reference[]): boolean {
	const parts = referenceParts(reference);
	if (!parts || parts.length < 2) return false;
	return references.some((item) => {
		const candidate = referenceParts(item.value);
		return (
			candidate &&
			(item.dynamic || candidate.length === parts.length) &&
			candidate.every((key, i) => parts[i] === key)
		);
	});
}
function missingValue(value: Value | undefined): boolean {
	return (
		!value?.reference &&
		(value?.literal === undefined ||
			value.literal === null ||
			(typeof value.literal === 'string' && !value.literal.trim()))
	);
}
function bindingIssue(value: Value | undefined, references: Reference[], required = false): string {
	if (required && missingValue(value)) return m.common_this_field_is_required();
	if (value?.reference && !referenceExists(value.reference, references))
		return m.workflows_invalid_variable({ reference: value.reference });
	if (value?.literal && typeof value.literal === 'object') {
		for (const child of Object.values(value.literal)) {
			const issue = bindingIssue({ literal: child }, references);
			if (issue) return issue;
		}
	}
	if (typeof value?.literal !== 'string') return '';
	return interpolationIssue(value.literal, references);
}

function interpolationIssue(text: string, references: Reference[]): string {
	const pattern = referenceTokens();
	const rest = text.replace(pattern, '');
	if (rest.includes('{{') || rest.includes('}}')) return m.workflows_invalid_syntax();
	for (const token of text.matchAll(pattern))
		if (!referenceExists(token[1], references))
			return m.workflows_invalid_variable({ reference: token[1] });
	return '';
}
export function workflowIssues(definition: Definition, sourceData?: WorkflowData[string]): Issue[] {
	const issues: Issue[] = [];
	const referencesForStep = createAvailableReferences(definition.steps ?? [], sourceData);
	const source = definition.source;
	const requiredSource =
		source.kind === 'github_release'
			? 'repository'
			: source.kind === 'interval'
				? 'interval_minutes'
				: '';
	if (source.kind === 'comment_received') {
		if (!source.account_ids?.length)
			issues.push({
				node: 'source',
				field: 'account_ids',
				message: m.common_this_field_is_required()
			});
		if (
			source.post_scope === 'selected' &&
			!source.rendition_ids?.length &&
			!source.post_ids?.length
		)
			issues.push({
				node: 'source',
				field: 'post_ids',
				message: m.common_this_field_is_required()
			});
		if (
			!Number.isInteger(source.daily_limit) ||
			Number(source.daily_limit) < 1 ||
			Number(source.daily_limit) > 1000
		)
			issues.push({
				node: 'source',
				field: 'daily_limit',
				message: m.workflows_comment_daily_limit()
			});
	}
	if (source.kind === 'rss') {
		const message = feedURLIssue(source.url);
		if (message) issues.push({ node: 'source', field: 'url', message });
	}
	if (requiredSource && !source[requiredSource])
		issues.push({
			node: 'source',
			field: requiredSource,
			message: m.common_this_field_is_required()
		});
	if (
		source.kind === 'interval' &&
		(!Number.isInteger(source.interval_minutes) ||
			Number(source.interval_minutes) < 5 ||
			Number(source.interval_minutes) > 43200)
	)
		issues.push({
			node: 'source',
			field: 'interval_minutes',
			message: m.workflows_interval_help()
		});
	if (
		source.kind === 'github_release' &&
		source.repository &&
		!/^[\w.-]+\/[\w.-]+$/.test(source.repository)
	)
		issues.push({ node: 'source', field: 'repository', message: m.workflows_repository_help() });
	for (const { step } of stepLocations(definition.steps)) {
		const references = referencesForStep(step.id);
		if (step.kind === 'ai_router') {
			if (step.routes?.some((route) => !route.label.trim() || !route.description.trim()))
				issues.push({ node: step.id, field: 'routes', message: m.workflows_route_configure() });
			if (step.fallback === 'review' && source.kind !== 'comment_received')
				issues.push({
					node: step.id,
					field: 'fallback',
					message: m.workflows_route_review_trigger()
				});
			if (step.fallback === 'fallback_branch') {
				if (!step.fallback_steps?.length)
					issues.push({
						node: step.id,
						field: 'fallback',
						message: m.workflows_route_fallback_empty()
					});
				for (const { step: child } of stepLocations(step.fallback_steps)) {
					if (
						['http_request', 'schedule', 'reply'].includes(child.kind) ||
						(['comment_reply', 'private_comment_reply'].includes(child.kind) &&
							child.inputs.delivery?.literal === 'automatic')
					)
						issues.push({
							node: child.id,
							field: 'delivery',
							message: m.workflows_route_review_only()
						});
				}
			}
		}
		if (
			(step.kind === 'create_draft' && !step.inputs?.source_publication_id) ||
			step.kind === 'build_draft'
		) {
			const message = draftDestinationIssue(step.inputs ?? {});
			if (message) issues.push({ node: step.id, field: 'account_ids', message });
		}
		for (const field of stepFields(step.kind, step.inputs)) {
			const message = fieldIssue(field, step.inputs?.[field.key], references);
			if (message) issues.push({ node: step.id, field: field.key, message });
		}
	}
	return issues;
}
export function resolveDisplay(reference: string, data: WorkflowData): Value['literal'] {
	let value: Value['literal'] = data;
	const parts = referenceParts(reference);
	if (!parts) return undefined;
	for (const part of parts) {
		if (
			!value ||
			typeof value !== 'object' ||
			['__proto__', 'constructor', 'prototype'].includes(part)
		)
			return undefined;
		value = Object.entries(value).find(([key]) => key === part)?.[1];
	}
	return value;
}

export function fieldIssue(
	field: FieldSpec,
	value: Value | undefined,
	references: Reference[]
): string {
	if (field.code)
		return field.required && !String(value?.literal ?? '').trim()
			? m.common_this_field_is_required()
			: '';
	if (field.json && typeof value?.literal === 'string' && value.literal.trim()) {
		try {
			value = { ...value, literal: JSON.parse(value.literal) };
		} catch {
			return m.workflows_invalid_json();
		}
	}
	const issue = bindingIssue(value, references, field.required);
	if (issue) return issue;
	if (value?.reference || value?.literal === undefined || value.literal === '') return '';
	if (field.numeric) return numberIssue(value.literal, field.min, field.max);
	if (field.key === 'url') return urlIssue(value.literal);
	return '';
}

function numberIssue(value: Value['literal'], min = 0, max = Number.MAX_SAFE_INTEGER): string {
	const number = Number(value);
	return !Number.isFinite(number) || number < min || number > max
		? m.workflows_invalid_number({ min, max })
		: '';
}

function urlIssue(value: Value['literal']): string {
	if (typeof value !== 'string' || value.includes('{{')) return '';
	try {
		const url = new URL(value);
		if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password)
			return m.workflows_invalid_url();
	} catch {
		return m.workflows_invalid_url();
	}
	return '';
}

export function feedURLIssue(value: string | undefined): string {
	if (!value?.trim()) return m.common_this_field_is_required();
	const authority = value.match(/^https?:\/\/([^/?#]*)/i)?.[1];
	if (!authority || authority.includes('@') || value !== value.trim())
		return m.workflows_invalid_url();
	try {
		const url = new URL(value);
		if (!url.hostname) return m.workflows_invalid_url();
	} catch {
		return m.workflows_invalid_url();
	}
	return '';
}

export function draftDestinationIssue(inputs: Record<string, Value>): string {
	if (inputs.account_ids?.reference || inputs.social_set_id?.reference) return '';
	const set = inputs.social_set_id?.literal;
	if (typeof set === 'string' && set.trim()) return '';
	const accounts = inputs.account_ids?.literal;
	if (Array.isArray(accounts) && accounts.some((id) => typeof id === 'string' && id.trim()))
		return '';
	return m.compose_ai_destinations_required();
}
