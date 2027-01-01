/*
 * Reads a shader someone else may have written and refuses what could hang a
 * graphics card before any driver sees it. Loops need constant bounds inside a
 * safe range, and the work per pixel (tokens times loop steps, through every
 * call) has a ceiling. What passes here is still compiled and timed in a
 * throwaway context.
 */
import { m } from '#lib/paraglide/messages.js';
import type { DefinitionProblem } from './types';

export const MAX_SHADER_LENGTH = 16_384;
/** Tokens run per pixel, and pictures read per pixel. */
const MAX_OPERATIONS = 60_000;
const MAX_SAMPLES = 256;
const MAX_ARRAY = 256;
/** Safe bounds so 32-bit int never wraps and mediump float stays accurate. */
const MAX_INT_LOOP_BOUND = 4_096;
const MAX_FLOAT_LOOP_BOUND = 1_024;
const MAX_LOOP_STEPS = 4_096;
/** Ceiling for constant expression evaluation so GPU arithmetic matches JS. */
const MAX_CONSTANT_VALUE = 1_000_000;

interface Token {
	text: string;
	line: number;
}

interface Constant {
	value: number;
	integer: boolean;
}

interface MacroConstant extends Constant {
	line: number;
}

interface FunctionCost {
	operations: number;
	samples: number;
	writesArguments: boolean;
}

const TOKEN =
	/(0[xX][0-9a-fA-F]+[uU]?|\d+\.?\d*(?:[eE][+-]?\d+)?[fFuU]?|\.\d+(?:[eE][+-]?\d+)?[fF]?)|([A-Za-z_]\w*)|(\+\+|--|<<=|>>=|[-+*/%&|^=<>!]=|&&|\|\||\^\^|<<|>>|[-+*/%&|^~!<>=?:;,.(){}[\]])|(\S)/g;
const IDENTIFIER = /^[A-Za-z_]\w*$/;
const ASSIGNMENTS = new Set([
	...['=', '+=', '-=', '*=', '/=', '%=', '&=', '|=', '^=', '<<=', '>>='],
	...['++', '--']
]);
const TYPES = /^(?:void|float|int|uint|bool|[iub]?vec[234]|mat[234](?:x[234])?)$/;
const DECLARATION_QUALIFIERS = new Set(['const', 'highp', 'mediump', 'lowp', 'in', 'out', 'inout']);
const PICTURE_READS = new Set(['getColor', 'getFromColor', 'getToColor']);
/** Built-in functions that write through an out or inout parameter. */
const BUILTIN_WRITES_ARGUMENTS = new Set([
	'modf',
	'frexp',
	'uaddCarry',
	'usubBorrow',
	'umulExtended',
	'imulExtended'
]);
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

const SAFE_PRECISION =
	/^[ \t]*precision[ \t]+(?:(?:mediump|highp)[ \t]+float|highp[ \t]+int)[ \t]*;[ \t]*$/gm;

/** `#define NAME <number>` is the only directive: macros could hide loops from this check. */
function readDirectives(
	source: string,
	macros: Map<string, MacroConstant>,
	parameterNames: ReadonlySet<string>
): string {
	const withoutPrecision = source
		.replace(
			/^[ \t]*#ifdef[ \t]+GL_ES[ \t]*\r?\n([\s\S]*?)^[ \t]*#endif[ \t]*$/gm,
			(block, body: string) =>
				/^(?:\s*precision[ \t]+(?:(?:mediump|highp)[ \t]+float|highp[ \t]+int)[ \t]*;)*\s*$/.test(
					body
				)
					? block.replace(/[^\n]/g, ' ')
					: block
		)
		.replace(SAFE_PRECISION, (line) => line.replace(/[^\n]/g, ' '));
	return withoutPrecision
		.split('\n')
		.map((line, index) => {
			if (!line.includes('#')) return line;
			const define =
				/^\s*#define\s+([A-Za-z_]\w*)\s+(-?[\d.]+(?:[eE][+-]?\d+)?|\([-+*/\d.eE()\s]+\))\s*$/.exec(
					line
				);
			const value = define && evaluate(tokenize(define[2]!), (name) => macros.get(name) ?? null);
			if (
				!define ||
				!value ||
				!shaderNameIsAllowed(define[1]!) ||
				parameterNames.has(define[1]!) ||
				macros.has(define[1]!)
			)
				throw new Refusal(m.video_editor_definition_error_directive(), index + 1);
			macros.set(define[1]!, { ...value, line: index + 1 });
			return line;
		})
		.join('\n');
}

/** Value of a constant expression, with whole-number division like the shader's; null otherwise. */
function evaluate(
	tokens: readonly Token[],
	lookup: (name: string, line: number) => Constant | null
): Constant | null {
	let position = 0;
	const peek = () => tokens[position]?.text;
	function primary(): Constant | null {
		const token = tokens[position++];
		if (!token) return null;
		const { text } = token;
		if (text === '-' || text === '+') {
			const value = primary();
			if (!value) return null;
			const signed = text === '-' ? -value.value : value.value;
			return Math.abs(signed) <= MAX_CONSTANT_VALUE ? { ...value, value: signed } : null;
		}
		if (text === '(' || text === 'float' || text === 'int') {
			if (text !== '(' && tokens[position++]?.text !== '(') return null;
			const value = sum();
			if (tokens[position++]?.text !== ')' || !value) return null;
			if (text === 'float') return { ...value, integer: false };
			return text === 'int' ? { value: Math.trunc(value.value), integer: true } : value;
		}
		if (/^[\d.]/.test(text)) {
			// Refuse hex, octal and unsigned integer literals so GPU values match JS.
			if (/^0[xX]/.test(text) || /^0\d+$/.test(text) || /[uU]$/.test(text)) return null;
			const value = Number.parseFloat(text);
			if (!Number.isFinite(value) || Math.abs(value) > MAX_CONSTANT_VALUE) return null;
			return { value, integer: /^\d+$/.test(text) };
		}
		return lookup(text, token.line);
	}
	function chain(next: () => Constant | null, operators: string): Constant | null {
		let left = next();
		while (left && peek() !== undefined && operators.includes(peek()!)) {
			const operator = tokens[position++]!.text;
			const right = next();
			if (!right) return null;
			const integer: boolean = left.integer && right.integer;
			const raw =
				operator === '+'
					? left.value + right.value
					: operator === '-'
						? left.value - right.value
						: operator === '*'
							? left.value * right.value
							: left.value / right.value;
			const value = integer ? Math.trunc(raw) : raw;
			if (!Number.isFinite(value) || Math.abs(value) > MAX_CONSTANT_VALUE) return null;
			left = { value, integer };
		}
		return left;
	}
	const product = () => chain(primary, '*/');
	const sum = (): Constant | null => chain(product, '+-');
	const result = sum();
	return result && position === tokens.length && Number.isFinite(result.value) ? result : null;
}

/** Splits tokens on top-level commas, respecting nested brackets. */
function splitCommas(tokens: readonly Token[]): Token[][] {
	const parts: Token[][] = [[]];
	let depth = 0;
	for (const token of tokens) {
		if ('([{'.includes(token.text)) depth++;
		else if (')]}'.includes(token.text)) depth--;
		if (depth === 0 && token.text === ',') parts.push([]);
		else parts.at(-1)!.push(token);
	}
	return parts;
}

/** Finds the index of the closing bracket matching `tokens[openIndex]`, or -1. */
function matchingBracket(tokens: readonly Token[], openIndex: number): number {
	let depth = 0;
	for (let i = openIndex; i < tokens.length; i++) {
		const text = tokens[i]!.text;
		if (text === '[') depth++;
		else if (text === ']' && --depth === 0) return i;
	}
	return -1;
}

class Checker {
	private position = 0;
	private readonly functions = new Map<string, FunctionCost>();
	private operations = 0;
	private samples = 0;
	private readonly loopNames: string[] = [];
	private readonly scopes: Map<string, Constant | null>[] = [new Map()];
	private currentFunction: string | null = null;

	constructor(
		private readonly tokens: Token[],
		private readonly macros: ReadonlyMap<string, MacroConstant>,
		private readonly parameterNames: ReadonlySet<string>
	) {}

	private get currentScope(): Map<string, Constant | null> {
		return this.scopes.at(-1)!;
	}

	private lookupConstant(name: string, line: number, shadowed?: string): Constant | null {
		if (name === shadowed) return null;
		const macro = this.macros.get(name);
		if (macro && line > macro.line) return macro;
		for (let i = this.scopes.length - 1; i >= 0; i--) {
			const scope = this.scopes[i]!;
			if (scope.has(name)) return scope.get(name)!;
		}
		return null;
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
		if (
			this.samples + cost.samples > MAX_SAMPLES ||
			this.operations + cost.operations > MAX_OPERATIONS
		)
			throw new Refusal(m.video_editor_definition_error_too_heavy(), 1);
	}

	private checkWords(): void {
		for (const token of this.tokens) {
			if (token.text === 'while' || token.text === 'do')
				throw new Refusal(m.video_editor_definition_error_while(), token.line);
			if (REFUSED.test(token.text))
				throw new Refusal(m.video_editor_definition_error_name({ name: token.text }), token.line);
		}
	}

	/** Validates an array size expression; declarations and constructors must have known bounds. */
	private checkArraySize(inside: readonly Token[], line: number, required: boolean): void {
		if (inside.length === 0) return;
		const size = evaluate(inside, (name, at) => this.lookupConstant(name, at));
		if (!size) {
			if (required)
				throw new Refusal(m.video_editor_definition_error_array({ max: MAX_ARRAY }), line);
			return;
		}
		if (size.value > MAX_ARRAY || (required && (!Number.isInteger(size.value) || size.value < 1)))
			throw new Refusal(m.video_editor_definition_error_array({ max: MAX_ARRAY }), line);
	}

	/** Checks consecutive `[...]` array dimensions starting at `index`, returning the next index. */
	private checkBracketChain(tokens: readonly Token[], index: number, required: boolean): number {
		let at = index;
		while (tokens[at]?.text === '[') {
			const end = matchingBracket(tokens, at);
			if (end < 0)
				throw new Refusal(
					m.video_editor_definition_error_expected({ text: ']' }),
					tokens[at]!.line
				);
			this.checkArraySize(tokens.slice(at + 1, end), tokens[at]!.line, required);
			at = end + 1;
		}
		return at;
	}

	/** Records declared names and `const` values in the current scope, and bounds declared arrays. */
	private recordDeclaration(tokens: readonly Token[]): void {
		let at = 0;
		let isConst = false;
		let hasLowp = false;
		while (at < tokens.length && DECLARATION_QUALIFIERS.has(tokens[at]!.text)) {
			if (tokens[at]!.text === 'const') isConst = true;
			if (tokens[at]!.text === 'lowp') hasLowp = true;
			at++;
		}
		const declaredType = tokens[at]?.text;
		if (!declaredType || !TYPES.test(declaredType)) return;
		at++;
		const typeHasBrackets = tokens[at]?.text === '[';
		at = this.checkBracketChain(tokens, at, true);
		const first = tokens[at]?.text;
		// A type followed by `(` is a constructor expression, not a variable declaration.
		if (!first || !IDENTIFIER.test(first)) return;
		for (const declarator of splitCommas(tokens.slice(at))) {
			const name = declarator[0]?.text;
			if (!name || !IDENTIFIER.test(name)) continue;
			const afterName = this.checkBracketChain(declarator, 1, true);
			const isArray = typeHasBrackets || afterName > 1;
			if (
				isConst &&
				!hasLowp &&
				!isArray &&
				(declaredType === 'int' || declaredType === 'float') &&
				declarator[afterName]?.text === '='
			) {
				const value = evaluate(declarator.slice(afterName + 1), (id, line) =>
					this.lookupConstant(id, line)
				);
				if (
					value &&
					shaderNameIsAllowed(name) &&
					!this.parameterNames.has(name) &&
					!this.macros.has(name)
				) {
					this.currentScope.set(name, {
						value: declaredType === 'int' ? Math.trunc(value.value) : value.value,
						integer: declaredType === 'int'
					});
					continue;
				}
			}
			this.currentScope.set(name, null);
		}
	}

	/** Builds the parameter scope for a function and checks array sizes in its parameter list. */
	private parameterScope(parameters: readonly Token[]): Map<string, Constant | null> {
		const scope = new Map<string, Constant | null>();
		for (const param of splitCommas(parameters)) {
			if (param.length === 0) continue;
			let at = 0;
			while (at < param.length && DECLARATION_QUALIFIERS.has(param[at]!.text)) at++;
			if (!TYPES.test(param[at]?.text ?? '')) continue;
			at++;
			at = this.checkBracketChain(param, at, true);
			const name = param[at]?.text;
			if (name && IDENTIFIER.test(name)) {
				scope.set(name, null);
				this.checkBracketChain(param, at + 1, true);
			}
		}
		return scope;
	}

	private topLevel(): void {
		const start = this.position;
		while (this.position < this.tokens.length && !['(', ';', '=', '{'].includes(this.peek()!))
			this.position++;
		const name = this.tokens[this.position - 1]?.text ?? '';
		if (this.peek() !== '(' || this.position - start < 2) {
			if (this.peek() === '{')
				throw new Refusal(m.video_editor_definition_error_expected({ text: ';' }), this.line);
			this.position = start;
			this.expression([';']);
			const end = this.position;
			this.position++;
			this.recordDeclaration(this.tokens.slice(start, end));
			return;
		}
		// Check any array size on the function's return type.
		for (let i = start; i < this.position - 1; i++) {
			if (this.tokens[i]!.text === '[') i = this.checkBracketChain(this.tokens, i, true) - 1;
		}
		const parameters = this.group('(', ')');
		// A call to something declared here and written later would hide its cost.
		if (this.peek() === ';')
			throw new Refusal(m.video_editor_definition_error_prototype({ name }), this.line);
		if (this.peek() !== '{')
			throw new Refusal(m.video_editor_definition_error_expected({ text: '{' }), this.line);
		const outer = [this.operations, this.samples, this.currentFunction] as const;
		[this.operations, this.samples, this.currentFunction] = [0, 0, name];
		this.scopes.push(this.parameterScope(parameters));
		try {
			this.statement(1);
		} finally {
			this.scopes.pop();
		}
		const known = this.functions.get(name);
		this.functions.set(name, {
			operations: Math.max(this.operations, known?.operations ?? 0),
			samples: Math.max(this.samples, known?.samples ?? 0),
			writesArguments:
				known?.writesArguments === true ||
				parameters.some(({ text }) => text === 'out' || text === 'inout')
		});
		[this.operations, this.samples, this.currentFunction] = outer;
	}

	private statement(weight: number): void {
		switch (this.peek()) {
			case undefined:
				throw new Refusal(m.video_editor_definition_error_expected({ text: '}' }), this.line);
			case '{':
				this.position++;
				this.scopes.push(new Map());
				try {
					while (this.peek() !== '}') this.statement(weight);
					this.position++;
				} finally {
					this.scopes.pop();
				}
				return;
			case 'for':
				this.loop(weight);
				return;
			case 'case':
				this.position++;
				this.expression([':'], weight);
				this.position++;
				return;
			case 'default':
				this.position++;
				this.expect(':');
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
			default: {
				const start = this.position;
				this.expression([';'], weight);
				const end = this.position;
				this.position++;
				this.recordDeclaration(this.tokens.slice(start, end));
			}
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
			if (text === 'for' || text === 'if' || text === 'else' || text === 'switch')
				throw new Refusal(m.video_editor_definition_error_expected({ text: ends[0]! }), this.line);
			if ('([{'.includes(text)) depth++;
			if (')]}'.includes(text)) depth--;
			this.operations += weight;
			if (text === '[') {
				const end = matchingBracket(this.tokens, this.position);
				if (end < 0)
					throw new Refusal(m.video_editor_definition_error_expected({ text: ']' }), this.line);
				const afterType = TYPES.test(this.peek(-1) ?? '');
				this.checkArraySize(this.tokens.slice(this.position + 1, end), this.line, afterType);
			}
			this.guardLoopName(text);
			if (this.peek(1) !== '(') continue;
			if (PICTURE_READS.has(text)) this.samples += weight;
			if (BUILTIN_WRITES_ARGUMENTS.has(text)) {
				this.guardWrittenArguments();
				continue;
			}
			const called = this.functions.get(text);
			if (!called) {
				if (text === this.currentFunction)
					throw new Refusal(m.video_editor_definition_error_name({ name: text }), this.line);
				continue;
			}
			this.operations += weight * called.operations;
			this.samples += weight * called.samples;
			if (called.writesArguments) this.guardWrittenArguments();
			if (this.operations > MAX_OPERATIONS || this.samples > MAX_SAMPLES)
				throw new Refusal(m.video_editor_definition_error_too_heavy(), this.line);
		}
	}

	private guardLoopName(text: string): void {
		if (!this.loopNames.includes(text)) return;
		let left = -1;
		let right = 1;
		for (;;) {
			if (this.peek(left) === '(' && this.peek(right) === ')') {
				left--;
				right++;
				continue;
			}
			if (this.peek(right) === '.' && IDENTIFIER.test(this.peek(right + 1) ?? '')) {
				right += 2;
				continue;
			}
			break;
		}
		if (ASSIGNMENTS.has(this.peek(right) ?? '') || ['++', '--'].includes(this.peek(left) ?? ''))
			throw new Refusal(m.video_editor_definition_error_loop_write({ name: text }), this.line);
	}

	private guardWrittenArguments(): void {
		for (let at = 2, depth = 1; depth > 0 && this.peek(at) !== undefined; at++) {
			const text = this.peek(at)!;
			if (text === '(') depth++;
			if (text === ')') depth--;
			if (this.loopNames.includes(text))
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
		const multiplier = Math.max(1, steps);
		this.operations += weight * multiplier;
		if (this.operations > MAX_OPERATIONS || this.samples > MAX_SAMPLES)
			throw new Refusal(m.video_editor_definition_error_too_heavy(), line);
		const loopName = parts[0]![1]!.text;
		this.loopNames.push(loopName);
		this.scopes.push(new Map([[loopName, null]]));
		try {
			this.statement(weight * multiplier);
		} finally {
			this.scopes.pop();
			this.loopNames.pop();
		}
		if (this.operations > MAX_OPERATIONS || this.samples > MAX_SAMPLES)
			throw new Refusal(m.video_editor_definition_error_too_heavy(), line);
	}

	/** How often a loop with constant bounds runs, or null when that cannot be known. */
	private loopSteps([start, condition, step, ...rest]: Token[][]): number | null {
		if (!start || !condition || !step || rest.length > 0) return null;
		const [type, name, equals] = start.map(({ text }) => text);
		if (
			(type !== 'int' && type !== 'float') ||
			!name ||
			!IDENTIFIER.test(name) ||
			TYPES.test(name) ||
			RESERVED_NAMES.has(name) ||
			equals !== '='
		)
			return null;
		const lookup = (id: string, line: number) => this.lookupConstant(id, line);
		const lookupShadowed = (id: string, line: number) => this.lookupConstant(id, line, name);
		const from = evaluate(start.slice(3), lookup);
		const comparison = condition[1]?.text ?? '';
		if (condition[0]?.text !== name || !['<', '<=', '>', '>='].includes(comparison)) return null;
		const to = evaluate(condition.slice(2), lookupShadowed);
		const words = step.map(({ text }) => text);
		let by: Constant | null = null;
		if (words.length === 2 && words.includes(name)) {
			if (words.includes('++')) by = { value: 1, integer: true };
			if (words.includes('--')) by = { value: -1, integer: true };
		} else if (words[0] === name && (words[1] === '+=' || words[1] === '-=')) {
			by = evaluate(step.slice(2), lookupShadowed);
			if (by && words[1] === '-=') by = { ...by, value: -by.value };
		}
		if (!from || !to || !by || by.value === 0) return null;
		if (by.value > 0 !== comparison.startsWith('<')) return null;

		const bound = type === 'int' ? MAX_INT_LOOP_BOUND : MAX_FLOAT_LOOP_BOUND;
		if (Math.abs(from.value) > bound || Math.abs(to.value) > bound || Math.abs(by.value) > bound)
			return null;

		const inclusive = comparison.endsWith('=');
		const direction = by.value > 0 ? 1 : -1;
		const stepSize = Math.abs(by.value);
		const exactIntegers =
			Number.isInteger(from.value) && Number.isInteger(to.value) && Number.isInteger(by.value);
		if (type === 'int') {
			if (!exactIntegers) return null;
			const distance = (to.value - from.value) * direction;
			if (distance < 0 || (distance === 0 && !inclusive)) return 0;
			const steps = inclusive
				? Math.floor(distance / stepSize) + 1
				: Math.floor((distance - 1) / stepSize) + 1;
			return steps <= MAX_LOOP_STEPS ? steps : null;
		}
		// Exact integers inside [-1024, 1024] with step <= 1024 stay inside binary16's exact range [-2048, 2048].
		if (exactIntegers) {
			const distance = (to.value - from.value) * direction;
			if (distance < 0 || (distance === 0 && !inclusive)) return 0;
			const steps = inclusive
				? Math.floor(distance / stepSize) + 1
				: Math.floor((distance - 1) / stepSize) + 1;
			return steps <= MAX_LOOP_STEPS ? steps : null;
		}
		// Non-integer float loops must advance reliably even at mediump (10-bit significand, 2^-10 ULP).
		const largest = Math.max(
			Math.abs(from.value),
			Math.abs(to.value),
			Math.abs(to.value + by.value)
		);
		const ulp = 2 ** (Math.floor(Math.log2(Math.max(largest, 2 ** -14))) - 10);
		if (stepSize < 2 * ulp) return null;
		const distance = (to.value - from.value) * direction;
		if (distance < (inclusive ? -ulp : 0) || (distance === 0 && !inclusive)) return 0;
		const minAdvance = stepSize - ulp;
		const steps = Math.ceil((Math.max(0, distance) + 2 * ulp) / minAdvance) + (inclusive ? 1 : 0);
		return steps <= MAX_LOOP_STEPS ? steps : null;
	}
}

/** Null when the shader is safe to hand to a compiler. */
export function checkShader(
	source: string,
	entry: 'transition' | 'effect',
	parameterNames: readonly string[] = []
): DefinitionProblem | null {
	if (source.length > MAX_SHADER_LENGTH)
		return {
			message: m.video_editor_definition_error_too_long({
				max: MAX_SHADER_LENGTH
			})
		};
	const continuation = /\\[ \t]*(?:\r?\n|$)/.exec(source);
	if (continuation) {
		const line = source.slice(0, continuation.index).split('\n').length;
		return {
			line,
			message: m.video_editor_definition_error_character({ character: '\\' })
		};
	}
	try {
		const macros = new Map<string, MacroConstant>();
		const parameters = new Set(parameterNames);
		const code = readDirectives(withoutComments(source), macros, parameters);
		const tokens = tokenize(code.replace(/^\s*#.*$/gm, ''));
		new Checker(tokens, macros, parameters).check(entry);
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
