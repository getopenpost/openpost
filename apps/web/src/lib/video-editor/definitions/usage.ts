/* Finds and rewrites the definition references clips and transitions store. */
import { parseEffectKeyframeProperty } from '../effects/effect-keyframes';
import type { Project, TimelineItem, TimelineTransition } from '../project/types';
import { definitionReference, isDefinitionReference, type CustomDefinition } from './types';

interface Sequence {
	items: readonly TimelineItem[];
	transitions?: readonly TimelineTransition[];
}

export function referencesIn(sequences: Iterable<Sequence>): Set<string> {
	const references = new Set<string>();
	for (const { items, transitions } of sequences) {
		for (const { effects } of items)
			for (const { effectId } of effects ?? [])
				if (isDefinitionReference(effectId)) references.add(effectId);
		for (const { presentation } of transitions ?? [])
			if (presentation && isDefinitionReference(presentation)) references.add(presentation);
	}
	return references;
}

export function projectReferences({ timeline }: Pick<Project, 'timeline'>): Set<string> {
	return timeline ? referencesIn([timeline, ...(timeline.compositions ?? [])]) : new Set();
}

/** The definitions a project shows somewhere; what renders it needs no others. */
export function definitionsInUse(
	definitions: readonly CustomDefinition[] | undefined,
	project: Pick<Project, 'timeline'>
): CustomDefinition[] | undefined {
	if (!definitions?.length) return undefined;
	const used = projectReferences(project);
	return definitions.filter((definition) => used.has(definitionReference(definition)));
}

/** One item with other references, its keyframes moved along; the same item when nothing changes. */
export function itemWithReferences(
	item: TimelineItem,
	next: ReadonlyMap<string, string>
): TimelineItem {
	if (!item.effects?.some(({ effectId }) => next.has(effectId))) return item;
	const keyframes =
		item.keyframes &&
		Object.fromEntries(
			Object.entries(item.keyframes).map(([property, track]) => {
				const parsed = parseEffectKeyframeProperty(property);
				const type = parsed && next.get(parsed.effectType);
				return [type ? `effect:${type}:${parsed.effectId}:${parsed.paramName}` : property, track];
			})
		);
	return {
		...item,
		effects: item.effects.map((effect) => ({
			...effect,
			effectId: next.get(effect.effectId) ?? effect.effectId
		})),
		...(keyframes && { keyframes })
	};
}

export function transitionWithReferences(
	transition: TimelineTransition,
	next: ReadonlyMap<string, string>
): TimelineTransition {
	const presentation = transition.presentation && next.get(transition.presentation);
	return presentation ? { ...transition, presentation } : transition;
}

export function projectWithReferences(
	project: Project,
	next: ReadonlyMap<string, string>
): Project {
	const { timeline } = project;
	if (!timeline || next.size === 0) return project;
	return {
		...project,
		timeline: {
			...timeline,
			items: timeline.items.map((item) => itemWithReferences(item, next)),
			transitions: timeline.transitions?.map((entry) => transitionWithReferences(entry, next)),
			compositions: timeline.compositions?.map((composition) => ({
				...composition,
				items: composition.items.map((item) => itemWithReferences(item, next)),
				transitions: composition.transitions.map((entry) => transitionWithReferences(entry, next))
			}))
		}
	};
}
