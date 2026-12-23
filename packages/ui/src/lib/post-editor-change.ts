import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Decoration } from "@tiptap/pm/view";

/** Part of the plain text, as string offsets. */
export interface PostTextRange {
  start: number;
  end: number;
}

/** One place where a proposed text differs: what goes, and what comes instead. */
export interface PostTextHunk extends PostTextRange {
  insert: string;
}

export interface PostTextPositions {
  text: string;
  /** Document position of each string offset, with one more for the end. */
  at: number[];
  /** Offsets that belong to a line break or a mention, which cannot be cut. */
  atomic: boolean[];
}

/** The plain text of a post document and where each character sits in it. */
export function postTextPositions(doc: ProseMirrorNode): PostTextPositions {
  let text = "";
  const at: number[] = [];
  const atomic: boolean[] = [];
  let paragraphs = 0;
  const add = (value: string, position: (index: number) => number, whole: boolean) => {
    for (let index = 0; index < value.length; index += 1) {
      at.push(position(index));
      atomic.push(whole);
    }
    text += value;
  };
  doc.descendants((node, pos) => {
    if (node.type.name === "paragraph" && paragraphs++) add("\n", () => pos - 1, true);
    if (node.isText && node.text) add(node.text, (index) => pos + index, false);
    else if (node.type.name === "hardBreak") add("\n", () => pos, true);
    else if (node.type.name === "mention") add(String(node.attrs.label ?? ""), () => pos, true);
    return true;
  });
  at.push(doc.content.size - 1);
  return { text, at, atomic };
}

/** Strikes what goes and shows what comes, without touching the document. */
export function changeDecorations(doc: ProseMirrorNode, hunks: readonly PostTextHunk[]) {
  const { at } = postTextPositions(doc);
  return hunks.flatMap(({ start, end, insert }) => {
    const from = at[start];
    const to = at[end];
    if (from === undefined || to === undefined) return [];
    const shown: Decoration[] = [];
    if (to > from) shown.push(Decoration.inline(from, to, { class: "post-change-old" }));
    if (insert)
      shown.push(
        Decoration.widget(
          to,
          () => {
            const added = document.createElement("ins");
            added.className = "post-change-new";
            added.textContent = insert;
            return added;
          },
          { side: 1, key: `${start}:${end}:${insert}`, ignoreSelection: true },
        ),
      );
    return shown;
  });
}
