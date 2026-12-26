<script lang="ts">
	import { Tip } from '@openpost/ui/components/tooltip';
	import { referenceLabel, referenceTokens } from './reference-path';
	import { onMount, untrack } from 'svelte';
	import { EditorState, Compartment } from '@codemirror/state';
	import {
		EditorView,
		Decoration,
		WidgetType,
		ViewPlugin,
		MatchDecorator,
		dropCursor,
		keymap,
		placeholder as editorPlaceholder
	} from '@codemirror/view';
	import { defaultKeymap, history, historyKeymap } from '@codemirror/commands';
	import { autocompletion } from '@codemirror/autocomplete';
	import { javascript } from '@codemirror/lang-javascript';
	import { referenceExists } from './validation';
	import type { Reference } from './fields';
	import { REFERENCE_TYPE, variableFields } from './variable-fields.svelte.ts';
	import { Button } from '@openpost/ui/components/button';
	import * as Popover from '@openpost/ui/components/popover';
	import * as Command from '@openpost/ui/components/command';
	import { ThemeIcon } from '@openpost/ui/themes/icons/index';
	import { m } from '#lib/paraglide/messages.js';
	let {
		id,
		label,
		value,
		onchange,
		references = [],
		code = false,
		multiline = true,
		invalid = false,
		placeholder = '',
		readonly = false,
		variableInsertion = 'selection'
	}: {
		variableInsertion?: 'selection' | 'replace';
		readonly?: boolean;
		id: string;
		label: string;
		value: string;
		onchange: (value: string) => void;
		references?: Reference[];
		code?: boolean;
		multiline?: boolean;
		invalid?: boolean;
		placeholder?: string;
	} = $props();
	let element: HTMLDivElement;
	let view: EditorView | undefined;
	let syntax = $state(false);
	let variablesOpen = $state(false);
	let returnToEditor = false;
	/** A field nobody typed in yet has no caret, so variables go to its end. */
	let entered = false;
	let over = $state(false);
	const fields = variableFields();
	const accepts = $derived(!code && !readonly);
	const offered = $derived(accepts && Boolean(fields?.dragging));
	const configuration = new Compartment();
	class Token extends WidgetType {
		reference: string;
		title: string;
		valid: boolean;
		constructor(reference: string, title: string, valid: boolean) {
			super();
			this.reference = reference;
			this.title = title;
			this.valid = valid;
		}

		eq(other: Token) {
			return (
				this.reference === other.reference &&
				this.title === other.title &&
				this.valid === other.valid
			);
		}
		/** A variable dropped on another one still lands beside it. */
		ignoreEvent(event: Event) {
			return !event.type.startsWith('drag') && event.type !== 'drop';
		}
		toDOM() {
			const span = document.createElement('span');
			span.className = `workflow-token ${this.valid ? '' : 'workflow-token-invalid'}`;
			span.textContent = this.title;
			span.title = this.reference;
			span.setAttribute('aria-label', this.reference);
			return span;
		}
	}
	function extensions() {
		const refs = references;
		const matcher = new MatchDecorator({
			regexp: referenceTokens(),
			decoration: (match) =>
				Decoration.replace({
					widget: new Token(
						match[1],
						referenceLabel(match[1], refs),
						referenceExists(match[1], refs)
					)
				})
		});
		const tokens = ViewPlugin.fromClass(
			class {
				decorations;
				constructor(editor: EditorView) {
					this.decorations = matcher.createDeco(editor);
				}
				update(update: import('@codemirror/view').ViewUpdate) {
					this.decorations = matcher.updateDeco(update, this.decorations);
				}
			},
			{
				decorations: (instance) => instance.decorations,
				provide: (plugin) =>
					EditorView.atomicRanges.of(
						(editor) => editor.plugin(plugin)?.decorations ?? Decoration.none
					)
			}
		);
		return [
			EditorState.readOnly.of(readonly),
			EditorView.editable.of(!readonly),
			EditorView.contentAttributes.of({
				id,
				role: 'textbox',
				'aria-multiline': String(multiline),
				'aria-label': label,
				'aria-invalid': String(invalid),
				'aria-describedby': invalid ? `${id}-error` : ''
			}),
			...(code ? [javascript()] : syntax ? [] : [tokens]),
			...(code
				? []
				: [
						autocompletion({
							override: [
								(context) => {
									const match = context.matchBefore(/\{\{[^\n{}]*/);
									if (!match && !context.explicit) return null;
									return {
										from: match?.from ?? context.pos,
										options: refs
											.filter(
												(ref) =>
													!match ||
													`${ref.label} ${ref.value}`
														.toLowerCase()
														.includes(match.text.slice(2).trim().toLowerCase())
											)
											.map((ref) => ({
												label: ref.value,
												displayLabel: ref.label,
												apply: `{{${ref.value}}}`,
												type: 'variable'
											})),
										filter: false
									};
								}
							]
						})
					]),
			editorPlaceholder(placeholder)
		];
	}
	onMount(() => {
		view = new EditorView({
			parent: element,
			state: EditorState.create({
				doc: value,
				extensions: [
					history(),
					keymap.of([...defaultKeymap, ...historyKeymap]),
					EditorView.lineWrapping,
					dropCursor(),
					configuration.of(extensions()),
					EditorView.updateListener.of((update) => {
						if (update.docChanged) onchange(update.state.doc.toString());
					}),
					EditorView.domEventHandlers({
						focus() {
							entered = true;
							if (accepts) fields?.use(id);
						},
						drop(event, editor) {
							const ref = event.dataTransfer?.getData(REFERENCE_TYPE);
							if (!ref || !accepts) return false;
							event.preventDefault();
							place(ref, editor.posAtCoords({ x: event.clientX, y: event.clientY }, false));
							return true;
						}
					})
				]
			})
		});
		// Escape that closed the suggestions must not also close the dialog around the field.
		const keepEscape = (event: KeyboardEvent) => {
			if (event.key === 'Escape' && event.defaultPrevented) event.stopPropagation();
		};
		element.addEventListener('keydown', keepEscape);
		return () => {
			view?.destroy();
			view = undefined;
		};
	});
	$effect(() => {
		const next = value;
		if (view && view.state.doc.toString() !== next)
			view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: next } });
	});
	$effect(() => {
		const updated = extensions();
		if (view) view.dispatch({ effects: configuration.reconfigure(updated) });
	});
	$effect(() => {
		if (!fields || !accepts) return;
		return fields.add({ id, label, insert: (reference) => place(reference) });
	});
	$effect(() => {
		if (!offered) untrack(() => (over = false));
	});
	/** Puts a variable where it was dropped, at the caret, or at the end of an untouched field. */
	function place(reference: string, at?: number) {
		if (!view || !accepts) return;
		const { doc, selection } = view.state;
		const token = `{{${reference}}}`;
		let { from, to } = selection.main;
		let insert = token;
		if (variableInsertion === 'replace') [from, to] = [0, doc.length];
		else if (at !== undefined) from = to = at;
		else if (!entered) {
			from = to = doc.length;
			if (/\S$/.test(doc.toString())) insert = ` ${token}`;
		}
		view.dispatch({
			changes: { from, to, insert },
			selection: { anchor: from + insert.length },
			scrollIntoView: true
		});
		view.focus();
	}
	function insert(reference: string) {
		place(reference);
		returnToEditor = true;
		variablesOpen = false;
	}
</script>

<div
	class="workflow-token-editor {multiline
		? ''
		: 'workflow-token-single'} overflow-hidden rounded-md border bg-field transition-shadow focus-within:ring-2 focus-within:ring-ring {offered
		? over
			? 'border-primary ring-2 ring-primary'
			: 'border-primary/60 ring-2 ring-primary/25'
		: invalid
			? 'border-destructive'
			: 'border-field-border'}"
	role="presentation"
	data-takes-variable={offered || undefined}
	ondragover={(event) => {
		if (!offered) return;
		event.preventDefault();
		if (event.dataTransfer) event.dataTransfer.dropEffect = 'copy';
		over = true;
	}}
	ondragleave={(event) => {
		if (event.relatedTarget instanceof Node && event.currentTarget.contains(event.relatedTarget))
			return;
		over = false;
	}}
	ondrop={(event) => {
		// The text itself takes a drop at its exact place; the rest of the field adds to the end.
		const reference = event.dataTransfer?.getData(REFERENCE_TYPE);
		if (event.defaultPrevented || !reference || !accepts) return;
		event.preventDefault();
		entered = false;
		place(reference);
	}}
>
	<div bind:this={element} class="text-sm"></div>
	{#if !code && !readonly}<div class="flex items-center justify-between gap-2 border-t px-2 py-1">
			<Popover.Root bind:open={variablesOpen}>
				<Popover.Trigger>
					{#snippet child({ props })}
						<Button {...props} variant="ghost" size="sm" class="gap-1.5 px-1.5 text-xs">
							<ThemeIcon role="add" class="size-3.5" />{m.workflows_insert_variable()}
						</Button>
					{/snippet}
				</Popover.Trigger>
				<Popover.Content
					align="start"
					class="w-80 max-w-[calc(100vw-2rem)] p-0"
					onCloseAutoFocus={(event) => {
						if (!returnToEditor) return;
						returnToEditor = false;
						event.preventDefault();
						view?.focus();
					}}
				>
					<Command.Root>
						<Command.Input
							placeholder={m.workflows_search_variables()}
							aria-label={m.workflows_search_variables()}
						/>
						<Command.List>
							<Command.Empty>{m.workflows_no_variable_match()}</Command.Empty>
							<Command.Group>
								{#each references as ref (ref.value)}
									<Command.Item
										value={`${ref.label} ${ref.value}`}
										onSelect={() => insert(ref.value)}
										class="min-h-9 [@media(pointer:coarse)]:min-h-11"
									>
										<span class="min-w-0"
											><span class="block truncate">{ref.label}</span><span
												class="block truncate text-xs text-muted-foreground">{ref.value}</span
											></span
										>
									</Command.Item>
								{/each}
							</Command.Group>
						</Command.List>
					</Command.Root>
				</Popover.Content>
			</Popover.Root>
			<Tip label={syntax ? m.workflows_show_tokens() : m.workflows_show_source()}>
				{#snippet trigger(tipProps)}
					<Button
						{...tipProps}
						size="icon-sm"
						variant="ghost"
						aria-label={syntax ? m.workflows_show_tokens() : m.workflows_show_source()}
						aria-pressed={syntax}
						onclick={() => (syntax = !syntax)}><span class="font-mono text-xs">{'{}'}</span></Button
					>
				{/snippet}
			</Tip>
		</div>{/if}
</div>

<style>
	.workflow-token-editor :global(.cm-editor) {
		background: var(--background);
		color: var(--foreground);
	}
	.workflow-token-editor :global(.cm-content) {
		font-family: var(--font-sans);
		padding: 10px;
		min-height: 112px;
		caret-color: var(--foreground);
	}
	.workflow-token-single :global(.cm-content) {
		min-height: 36px;
		padding: 6px 10px;
	}
	.workflow-token-editor :global(.cm-scroller) {
		max-height: 320px;
		overflow: auto;
	}
	.workflow-token-editor :global(.cm-focused) {
		outline: none;
	}
	.workflow-token-editor :global(.cm-selectionBackground) {
		background: var(--accent) !important;
	}
	.workflow-token-editor :global(.cm-tooltip) {
		background: var(--popover);
		color: var(--popover-foreground);
		border-color: var(--border);
	}
	.workflow-token-editor :global(.workflow-token) {
		display: inline-block;
		margin: 1px 2px;
		padding: 1px 5px;
		border-radius: 4px;
		background: var(--accent);
		color: var(--accent-foreground);
		font-size: 12px;
		line-height: 20px;
		white-space: normal;
	}
	.workflow-token-editor :global(.workflow-token-invalid) {
		color: var(--destructive);
		text-decoration: underline wavy;
	}
	.workflow-token-editor :global(.cm-dropCursor) {
		border-left: 2px solid var(--primary);
	}
	.workflow-token-editor :global(.cm-placeholder) {
		color: var(--muted-foreground);
	}
</style>
