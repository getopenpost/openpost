/*
 * Command arguments as one line of TypeScript-like text. A model reads it as
 * well as JSON Schema, at about a tenth of the size.
 */
import type { ArgumentSchema } from '../argument-schema';

type Schema = ArgumentSchema | boolean;

/** Fields that always travel together, written once and referred to by name. */
const GROUPS = {
	Place: [
		'at',
		'margin',
		'x',
		'y',
		'width',
		'height',
		'grid',
		'below',
		'above',
		'right_of',
		'left_of',
		'gap',
		'fill_page',
		'rotation'
	],
	Look: ['opacity', 'blend_mode', 'drop_shadow', 'inner_shadow', 'border']
} as const;

/** Shorter types read better in place than behind a name. */
const LONG_TYPE = 50;

export interface Signatures {
	line: (schema: ArgumentSchema) => string;
	/** Definitions the lines refer to. */
	shared: () => string;
}

export function createSignatures(): Signatures {
	const names = new Map<string, string>();

	function named(name: string, text: string): string {
		const known = names.get(text);
		if (known) return known;
		const taken = new Set(names.values());
		let free = name;
		for (let count = 2; taken.has(free); count += 1) free = `${name}${count}`;
		names.set(text, free);
		return free;
	}

	function limits(schema: ArgumentSchema): string {
		const low = schema.minimum ?? schema.exclusiveMinimum;
		const high = schema.maximum ?? schema.exclusiveMaximum;
		if (low === undefined && high === undefined) return '';
		return ` ${low ?? ''}..${high ?? ''}`;
	}

	function fields(schema: ArgumentSchema): string {
		const properties = schema.properties ?? {};
		const required = new Set(schema.required);
		const written = (keys: readonly string[]) =>
			keys.map((key) => {
				const text = type(properties[key]);
				const short =
					text.length > LONG_TYPE && !text.endsWith('[]')
						? named(
								key.replace(/(^|_)(\w)/g, (_, __, letter: string) => letter.toUpperCase()),
								text
							)
						: text;
				return `${key}${required.has(key) ? '' : '?'}: ${short}`;
			});
		const groups = Object.entries(GROUPS).filter(([, keys]) =>
			keys.every((key) => properties[key] !== undefined && !required.has(key))
		);
		const grouped = new Set<string>(groups.flatMap(([, keys]) => keys));
		return `{${[
			...written(Object.keys(properties).filter((key) => !grouped.has(key))),
			...groups.map(([name, keys]) => `...${named(name, `{${written(keys).join(', ')}}`)}`)
		].join(', ')}}`;
	}

	function type(schema: Schema): string {
		if (schema === true || schema === false) return 'any';
		if (schema.const !== undefined) return JSON.stringify(schema.const);
		if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join('|');
		const choices = schema.anyOf ?? schema.oneOf;
		if (choices) return [...new Set(choices.map(type))].join(' | ');
		switch (schema.type) {
			case 'object':
				return schema.properties ? fields(schema) : 'object';
			case 'array': {
				// SAFETY: these schemas come from zod arrays, which describe one kind of item.
				const item = schema.items ? type(schema.items as Schema) : 'any';
				return /[ |]/.test(item) && !item.startsWith('{') ? `(${item})[]` : `${item}[]`;
			}
			case 'integer':
				return `int${limits(schema)}`;
			case 'number':
				return `number${limits(schema)}`;
			default:
				return [schema.type ?? 'any'].flat().join('|');
		}
	}

	return {
		line: type,
		shared: () => [...names].map(([text, name]) => `${name} = ${text}`).join('\n')
	};
}
