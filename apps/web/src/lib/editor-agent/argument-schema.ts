import { z, type ZodType } from 'zod';

export type ArgumentSchema = z.core.JSONSchema.BaseSchema;

/** JSON Schema for a command's arguments, without zod's safe-integer noise. */
export function agentArgumentSchema(args: ZodType | undefined): ArgumentSchema {
	if (!args) return { type: 'object', properties: {}, additionalProperties: false };
	const schema = z.toJSONSchema(args, { io: 'input', unrepresentable: 'any' });
	// SAFETY: dropping keys from a JSON Schema document leaves a JSON Schema document.
	return JSON.parse(
		JSON.stringify(schema, (key, value) => {
			if (key === '$schema') return undefined;
			if (
				(key === 'maximum' && value === Number.MAX_SAFE_INTEGER) ||
				(key === 'minimum' && value === Number.MIN_SAFE_INTEGER)
			)
				return undefined;
			return value;
		})
	) as ArgumentSchema;
}
