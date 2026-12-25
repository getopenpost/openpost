/*
 * Reads a shader someone else may have written and refuses what could hang a
 * graphics card before any driver sees it. Loops need constant bounds, and the
 * work per pixel (tokens times loop steps, through every call) has a ceiling.
 * What passes here is still compiled and timed in a throwaway context.
 */
import { m } from '#lib/paraglide/messages.js';
import type { DefinitionProblem } from './types';

export const MAX_SHADER_LENGTH = 16_384;
/** Tokens run per pixel, and pictures read per pixel. */
const MAX_OPERATIONS = 60_000;
const MAX_SAMPLES = 256;
const MAX_ARRAY = 256;

interface Token {
	text: string;
	line: number;
}

interface Constant {
	value: number;
	integer: boolean;
}

interface FunctionCost {
	operations: number;
	samples: number;
	writesArguments: boolean;
}

const TOKEN =
	/(\d+\.?\d*(?:[eE][+-]?\d+)?[fFuU]?|\.\d+(?:[eE][+-]?\d+)?[fF]?)|([A-Za-z_]\w*)|(\+\+|--|<<=|>>=|[-+*/%&|^=<>!]=|&&|\|\||\^\^|<<|>>|[-+*/%&|^~!<>=?:;,.(){}[\]])|(\S)/g;
const ASSIGNMENTS = new Set([
	...['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='],
	...['++', '--']
]);
const TYPES = /^(?:void|float|int|uint|bool|[iub]?vec[234]|mat[234](?:x[234])?)$/;
const PICTURE_READS = new Set(['getColor', 'getFromColor', 'getToColor']);
/** Keywords and names that would reach past what a definition may use. */
const REFUSED =
	/^(?:uniform|attribute|varying|layout|discard|struct|buffer|shared|centroid|flat|smooth|precision|invariant|main|(?:[iu]?sampler|image)\w*|texture\w*|texelFetch\w*|gl_(?!FragCoord$)\w*|op[A-Z_]\w*|uInputTex|fragColor|vUv)$/;

/** Names a setting cannot take. */
const RESERVED_NAMES = new Set([
	...['progress', 'ratio', 'time', 'resolution', 'uv', 'transition', 'effect'],
	...['getColor', 'getFromColor', 'getToColor', 'const', 'in', 'out', 'inout', 'if', 'else', 'for'],
	...['return', 'break', 'continue', 'switch', 'case', 'default', 'true', 'false', 'while', 'do'],
	...[
		'highp',
		'mediump',
		'lowp',
		'sample',
		'patch',
		'filter',
		'input',
		'output',
		'common',
		'active'
	]
]);

export function shaderNameIsAllowed(name: string): boolean {
	return (
		/^[A-Za-z][A-Za-z0-9_]{0,31}$/.test(name) &&
		!name.includes('__') &&
		!RESERVED_NAMES.has(name) &&
		!TYPES.test(name) &&
		!REFUSED.test(name)
	);
}

class Refusal extends Error {
	constructor(
		message: string,
		readonly line: number
	) {
		super(message);
	}
}

/** Comments become spaces, so every line keeps its number. */
export function withoutComments(source: string): string {
	return source.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (comment) =>
		comment.replace(/[^\n]/g, ' ')
	);
}

function tokenize(source: string): Token[] {
	const tokens: Token[] = [];
	source.split('\n').forEach((text, index) => {
		for (const match of text.matchAll(TOKEN)) {
			if (match[4] !== undefined)
				throw new Refusal(
					m.video_editor_definition_error_character({ character: match[4] }),
					index + 1
				);
			tokens.push({ text: match[0], line: index + 1 });
		}
	});
	return tokens;
}

/** `#define NAME <number>` is the only directive: macros could hide loops from this check. */
function readDirectives(source: string, constants: Map<string, Constant>): string {
	const withoutPrecision = source
		.replace(/#ifdef\s+GL_ES\s*\n([\s\S]*?)#endif[^\n]*/g, (block, body: string) =>
			/^\s*(?:precision\s+\w+\s+\w+\s*;\s*)*$/.test(body) ? block.replace(/[^\n]/g, ' ') : block
		)
		.replace(/^\s*precision\s+(?:lowp|mediump|highp)\s+(?:float|int)\s*;/gm, (line) =>
			line.replace(/[^\n]/g, ' ')
		);
	return withoutPrecision
		.split('\n')
		.map((line, index) => {
			if (!line.includes('#')) return line;
			const define =
				/^\s*#define\s+([A-Za-z_]\w*)\s+(-?[\d.]+(?:[eE][+-]?\d+)?|\([-+*/\d.eE()\s]+\))\s*$/.exec(
					line
				);
			const value = define && evaluate(tokenize(define[2]!), constants);
			if (!define || !value || !shaderNameIsAllowed(define[1]!) || constants.has(define[1]!))
				throw new Refusal(m.video_editor_definition_error_directive(), index + 1);
			constants.set(define[1]!, value);
			return line;
		})
		.join('\n');
}

/** Value of a constant expression, with whole-number division like the shader's; null otherwise. */
function evaluate(tokens: readonly Token[], constants: ReadonlyMap<string, Constant>) {
	let position = 0;
	const peek = () => tokens[position]?.text;
	function primary(): Constant | null {
		const text = tokens[position++]?.text;
		if (text === undefined) return null;
		if (text === '-' || text === '+') {
			const value = primary();
			return value && { ...value, value: text === '-' ? -value.value : value.value };
		}
		if (text === '(' || text === 'float' || text === 'int') {
			if (text !== '(' && tokens[position++]?.text !== '(') return null;
			const value = sum();
			if (tokens[position++]?.text !== ')' || !value) return null;
			if (text === 'float') return { ...value, integer: false };
			return text === 'int' ? { value: Math.trunc(value.value), integer: true } : value;
		}
		if (/^[\d.]/.test(text)) {
			if (/[uU]$/.test(text)) return null;
			return { value: Number.parseFloat(text), integer: /^\d+$/.test(text) };
		}
		return constants.get(text) ?? null;
	}
	function chain(next: () => Constant | null, operators: string): Constant | null {
		let left = next();
		while (left && peek() !== undefined && operators.includes(peek()!)) {
			const operator = tokens[position++]!.text;
			const right = next();
			if (!right) return null;
			const integer: boolean = left.integer && right.integer;
			const value =
				operator === '+'
					? left.value + right.value
					: operator === '-'
						? left.value - right.value
						: operator === '*'
							? left.value * right.value
							: left.value / right.value;
			left = { value: integer ? Math.trunc(value) : value, integer };
		}
		return left;
	}
	const product = () => chain(primary, '*/');
	const sum = (): Constant | null => chain(product, '+-');
	const result = sum();
	return result && position === tokens.length && Number.isFinite(result.value) ? result : null;
}

class Checker {
	private position = 0;
	private readonly functions = new Map<string, FunctionCost>();
	private operations = 0;
	private samples = 0;
	private readonly loopNames: string[] = [];

	constructor(
		private readonly tokens: Token[],
		private readonly constants: Map<string, Constant>
	) {
		this.collectConstants();
	}

	/** Constants with one declaration that nothing shadows or writes. */
	private collectConstants(): void {
		for (let i = 0; i < this.tokens.length; i++) {
			if (this.tokens[i]!.text !== 'const') continue;
			const name = this.tokens[i + 2]?.text ?? '';
			if (this.tokens[i + 3]?.text !== '=') continue;
			const end = this.tokens.findIndex((token, index) => index > i && token.text === ';');
			const value = evaluate(this.tokens.slice(i + 4, end), this.constants);
			const writes = this.tokens.filter(
				(token, index) =>
					token.text === name &&
					(TYPES.test(this.tokens[index - 1]?.text ?? '') ||
						ASSIGNMENTS.has(this.tokens[index + 1]?.text ?? '') ||
						['++', '--'].includes(this.tokens[index - 1]?.text ?? ''))
			);
			if (value && writes.length === 1)
				this.constants.set(name, {
					...value,
					integer: this.tokens[i + 1]?.text === 'int' || value.integer
				});
		}
	}

	private get line(): number {
		return (this.tokens[this.position] ?? this.tokens.at(-1))?.line ?? 1;
	}

	private peek(offset = 0): string | undefined {
		return this.tokens[this.position + offset]?.text;
	}

	private expect(text: string): void {
		if (this.peek() !== text)
			throw new Refusal(m.video_editor_definition_error_expected({ text }), this.line);
		this.position++;
	}

	/** The tokens inside the bracket that opens here; the position moves past its end. */
	private group(open: string, close: string): Token[] {
		this.expect(open);
		const start = this.position;
		for (let depth = 1; ; this.position++) {
			const text = this.peek();
			if (text === undefined)
				throw new Refusal(m.video_editor_definition_error_expected({ text: close }), this.line);
			if (text === open) depth++;
			if (text === close && --depth === 0) break;
		}
		return this.tokens.slice(start, this.position++);
	}

	check(entry: string): void {
		this.checkWords();
		while (this.position < this.tokens.length) this.topLevel();
		const cost = this.functions.get(entry);
		if (!cost) throw new Refusal(m.video_editor_definition_error_entry({ name: entry }), 1);
		if (cost.samples > MAX_SAMPLES || cost.operations > MAX_OPERATIONS)
			throw new Refusal(m.video_editor_definition_error_too_heavy(), 1);
	}

	private checkWords(): void {
		this.tokens.forEach((token, index) => {
			if (token.text === 'while' || token.text === 'do')
				throw new Refusal(m.video_editor_definition_error_while(), token.line);
			if (REFUSED.test(token.text))
				throw new Refusal(m.video_editor_definition_error_name({ name: token.text }), token.line);
			if (token.text !== '[') return;
			const end = this.tokens.findIndex((next, at) => at > index && next.text === ']');
			const size = evaluate(this.tokens.slice(index + 1, end), this.constants);
			if (size && size.value > MAX_ARRAY)
				throw new Refusal(m.video_editor_definition_error_array({ max: MAX_ARRAY }), token.line);
		});
	}

	private topLevel(): void {
		const start = this.position;
		while (this.position < this.tokens.length && !['(', ';', '=', '{'].includes(this.peek()!))
			this.position++;
		const name = this.tokens[this.position - 1]?.text ?? '';
		if (this.peek() !== '(' || this.position - start < 2) {
			if (this.peek() === '{')
				throw new Refusal(m.video_editor_definition_error_expected({ text: ';' }), this.line);
			this.expression([';']);
			this.position++;
			return;
		}
		const parameters = this.group('(', ')');
		// A call to something declared here and written later would hide its cost.
		if (this.peek() === ';')
			throw new Refusal(m.video_editor_definition_error_prototype({ name }), this.line);
		const outer = [this.operations, this.samples] as const;
		[this.operations, this.samples] = [0, 0];
		this.statement(1);
		const known = this.functions.get(name);
		this.functions.set(name, {
			operations: Math.max(this.operations, known?.operations ?? 0),
			samples: Math.max(this.samples, known?.samples ?? 0),
			writesArguments:
				known?.writesArguments === true ||
				parameters.some(({ text }) => text === 'out' || text === 'inout')
		});
		[this.operations, this.samples] = outer;
	}

	private statement(weight: number): void {
		switch (this.peek()) {
			case undefined:
				throw new Refusal(m.video_editor_definition_error_expected({ text: '}' }), this.line);
			case '{':
				this.position++;
				while (this.peek() !== '}') this.statement(weight);
				this.position++;
				return;
			case 'for':
				this.loop(weight);
				return;
			case 'if':
			case 'switch':
				this.position++;
				this.expect('(');
				this.expression([')'], weight);
				this.position++;
				this.statement(weight);
				if (this.peek() === 'else') {
					this.position++;
					this.statement(weight);
				}
				return;
			default:
				this.expression([';'], weight);
				this.position++;
		}
	}

	/** Counts tokens up to an end mark at this level and watches what they write. */
	private expression(ends: readonly string[], weight = 1): void {
		for (let depth = 0; ; this.position++) {
			const text = this.peek();
			if (
				text === undefined ||
				(depth === 0 && (text === '}' || text === '{') && !ends.includes(text))
			)
				throw new Refusal(m.video_editor_definition_error_expected({ text: ends[0]! }), this.line);
			if (depth === 0 && ends.includes(text)) return;
			if ('([{'.includes(text)) depth++;
			if (')]}'.includes(text)) depth--;
			this.operations += weight;
			this.guardLoopName(text);
			if (this.peek(1) !== '(') continue;
			if (PICTURE_READS.has(text)) this.samples += weight;
			const called = this.functions.get(text);
			if (!called) continue;
			this.operations += weight * called.operations;
			this.samples += weight * called.samples;
			if (called.writesArguments) this.guardWrittenArguments();
			if (this.operations > MAX_OPERATIONS || this.samples > MAX_SAMPLES)
				throw new Refusal(m.video_editor_definition_error_too_heavy(), this.line);
		}
	}

	private guardLoopName(text: string): void {
		if (!this.loopNames.includes(text)) return;
		if (ASSIGNMENTS.has(this.peek(1) ?? '') || ['++', '--'].includes(this.peek(-1) ?? ''))
			throw new Refusal(m.video_editor_definition_error_loop_write({ name: text }), this.line);
	}

	private guardWrittenArguments(): void {
		for (let at = 2, depth = 1; depth > 0 && this.peek(at) !== undefined; at++) {
			const text = this.peek(at)!;
			if (text === '(') depth++;
			if (text === ')') depth--;
			if (this.loopNames.includes(text) || this.constants.has(text))
				throw new Refusal(m.video_editor_definition_error_loop_write({ name: text }), this.line);
		}
	}

	private loop(weight: number): void {
		const { line } = this;
		this.position++;
		const parts: Token[][] = [[]];
		for (const token of this.group('(', ')')) {
			if (token.text === ';') parts.push([]);
			else parts.at(-1)!.push(token);
		}
		const steps = this.loopSteps(parts);
		if (steps === null) throw new Refusal(m.video_editor_definition_error_loop(), line);
		this.loopNames.push(parts[0]![1]!.text);
		this.statement(weight * Math.max(1, steps));
		this.loopNames.pop();
		if (this.operations > MAX_OPERATIONS || this.samples > MAX_SAMPLES)
			throw new Refusal(m.video_editor_definition_error_too_heavy(), line);
	}

	/** How often a loop with constant bounds runs, or null when that cannot be known. */
	private loopSteps([start, condition, step, ...rest]: Token[][]): number | null {
		if (!start || !condition || !step || rest.length > 0) return null;
		const [type, name, equals] = start.map(({ text }) => text);
		if ((type !== 'int' && type !== 'float') || !name || equals !== '=') return null;
		const from = evaluate(start.slice(3), this.constants);
		const comparison = condition[1]?.text ?? '';
		if (condition[0]?.text !== name || !['<', '<=', '>', '>='].includes(comparison)) return null;
		const to = evaluate(condition.slice(2), this.constants);
		const words = step.map(({ text }) => text);
		let by: Constant | null = null;
		if (words.length === 2 && words.includes(name)) {
			if (words.includes('++')) by = { value: 1, integer: true };
			if (words.includes('--')) by = { value: -1, integer: true };
		} else if (words[0] === name && (words[1] === '+=' || words[1] === '-=')) {
			by = evaluate(step.slice(2), this.constants);
			if (by && words[1] === '-=') by = { ...by, value: -by.value };
		}
		if (!from || !to || !by || by.value === 0) return null;
		if (by.value > 0 !== comparison.startsWith('<')) return null;
		// A step too small for the numbers it is added to never moves the loop on.
		const largest = Math.max(Math.abs(from.value), Math.abs(to.value));
		if (Math.fround(largest + by.value) === Math.fround(largest)) return null;
		const steps = (to.value - from.value) / by.value;
		return Math.max(0, comparison.endsWith('=') ? Math.floor(steps) + 1 : Math.ceil(steps));
	}
}

/** Null when the shader is safe to hand to a compiler. */
export function checkShader(
	source: string,
	entry: 'transition' | 'effect'
): DefinitionProblem | null {
	if (source.length > MAX_SHADER_LENGTH)
		return {
			message: m.video_editor_definition_error_too_long({
				max: MAX_SHADER_LENGTH
			})
		};
	try {
		const constants = new Map<string, Constant>();
		const code = readDirectives(withoutComments(source), constants);
		const tokens = tokenize(code.replace(/^\s*#.*$/gm, ''));
		new Checker(tokens, constants).check(entry);
		return null;
	} catch (error) {
		if (error instanceof Refusal) return { line: error.line, message: error.message };
		throw error;
	}
}

/** Whether every picture read is at the pixel itself, so neighbours and place play no part. */
export function readsOnlyItsPixel(source: string): boolean {
	const code = withoutComments(source).replace(/\s+/g, ' ');
	const uv = /\bvec4 effect ?\( ?(?:in )?vec2 (\w+) ?\)/.exec(code)?.[1];
	if (!uv || /\b(?:gl_FragCoord|resolution|dFdx|dFdy|fwidth)\b/.test(code)) return false;
	const rest = code
		.replace(/\bvec4 effect ?\([^)]*\)/, '')
		.replaceAll(new RegExp(`\\bgetColor ?\\( ?${uv} ?\\)`, 'g'), '');
	return !rest.includes('getColor') && !new RegExp(`\\b${uv}\\b`).test(rest);
}

/** Turns a compiler log into line numbers and plain words. */
export function explainCompileLog(log: string): DefinitionProblem[] {
	const problems = [...log.matchAll(/ERROR:\s*\d+:(\d+):\s*'([^']*)'\s*:\s*([^\n\0]*)/g)].map(
		([, line, name = '', detail = '']): DefinitionProblem => ({
			line: Number(line),
			message: explain(name, detail.trim())
		})
	);
	return problems.length > 0
		? problems.slice(0, 20)
		: [{ message: m.video_editor_definition_error_compile() }];
}

function explain(name: string, detail: string): string {
	if (detail.includes('undeclared identifier'))
		return m.video_editor_definition_error_undeclared({ name });
	if (detail.includes('no matching overloaded function'))
		return m.video_editor_definition_error_arguments({ name });
	if (detail.includes('redefinition')) return m.video_editor_definition_error_twice({ name });
	if (/cannot convert|wrong operand types|dimension mismatch|type mismatch/.test(detail))
		return m.video_editor_definition_error_types({ name, detail });
	if (detail.includes('syntax error')) return m.video_editor_definition_error_syntax({ name });
	return m.video_editor_definition_error_other({ name, detail });
}
