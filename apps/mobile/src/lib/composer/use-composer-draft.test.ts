import { expect, test } from "bun:test";
import { act, createElement, useLayoutEffect } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import type { Publication } from "@/lib/query-cache";
import { useComposerDraft, type ComposerDraft } from "./use-composer-draft";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

function response(revision: number, body: string): Publication {
  return {
    id: "draft",
    workspace_id: "workspace",
    status: "draft",
    revision,
    source_text: body,
    renditions: null,
    media: null,
  } as Publication;
}

test("a refreshed publication hydrates a clean draft but cannot advance a dirty draft's revision", async () => {
  let screen!: ReactTestRenderer;
  let draft!: ComposerDraft;

  function Probe({ publication }: { publication: Publication }) {
    const current = useComposerDraft(publication, []);
    useLayoutEffect(() => {
      draft = current;
    });
    return null;
  }

  await act(async () => {
    screen = create(createElement(Probe, { publication: response(4, "First") }));
  });
  try {
    await act(async () =>
      screen.update(createElement(Probe, { publication: response(5, "Refreshed") })),
    );
    expect(draft.body).toBe("Refreshed");
    expect(draft.snapshot.revision).toBe(5);

    await act(async () => {
      draft.markEditorDirty();
      draft.setBody("My edit");
    });
    await act(async () =>
      screen.update(
        createElement(Probe, {
          publication: response(6, "An edit from another device"),
        }),
      ),
    );
    expect(draft.body).toBe("My edit");
    expect(draft.snapshot.revision).toBe(5);
    expect(draft.snapshot.source_text).toBe("Refreshed");
  } finally {
    await act(async () => screen.unmount());
  }
});

test("an autosave never undoes typing, and an older answer never replaces saved words", async () => {
  let screen!: ReactTestRenderer;
  let draft!: ComposerDraft;
  function Probe({ publication }: { publication: Publication }) {
    const current = useComposerDraft(publication, []);
    useLayoutEffect(() => {
      draft = current;
    });
    return null;
  }
  await act(async () => {
    screen = create(createElement(Probe, { publication: response(4, "First") }));
  });
  try {
    await act(async () => {
      draft.markEditorDirty();
      draft.setBody("First words ");
    });
    const sent = draft.editCount();
    await act(async () => {
      draft.markEditorDirty();
      draft.setBody("First words typed on");
    });
    await act(async () => {
      draft.acceptSnapshot(response(6, "First words"));
      draft.markSaved(sent);
    });
    expect(draft.body).toBe("First words typed on");
    expect(draft.unsaved).toBe(true);

    await act(async () => draft.markSaved(draft.editCount()));
    expect(draft.unsaved).toBe(false);
    for (const late of [response(5, "Older"), response(6, "First words")])
      await act(async () => screen.update(createElement(Probe, { publication: late })));
    expect(draft.body).toBe("First words typed on");
    expect(draft.snapshot.revision).toBe(6);
  } finally {
    await act(async () => screen.unmount());
  }
});
