import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import {
  defaultScheduler,
  notifyManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, createElement, useLayoutEffect } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";
import { mockSecureStore, TOKEN_KEY, WORKSPACE_KEY } from "../../../tests/fixtures/secure-store";
import { useComposerDraft, type ComposerDraft } from "./use-composer-draft";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
const { values } = mockSecureStore();
mock.module("react-native", () => ({
  Platform: { OS: "ios" },
  useColorScheme: () => "light",
}));
mock.module("expo-haptics", () => ({
  NotificationFeedbackType: { Success: "success", Error: "error" },
  notificationAsync: async () => {},
}));
const { loadToken, loadWorkspaceId } = await import("../api/token-store");
const { setServer, clearServer } = await import("../server");
const { captureEditorMutationScope } = await import("./scope");
const { useComposerGeneration } = await import("./use-composer-generation");

const originalFetch = globalThis.fetch;
let screen: ReactTestRenderer;
beforeEach(async () => {
  notifyManager.setScheduler(queueMicrotask);
  await setServer("https://composer.example");
  values.set(TOKEN_KEY, "token");
  values.set(WORKSPACE_KEY, "workspace");
  await loadToken();
  await loadWorkspaceId();
});
afterEach(async () => {
  await act(async () => screen.unmount());
  notifyManager.setScheduler(defaultScheduler);
  globalThis.fetch = originalFetch;
  await clearServer();
});

async function openComposer() {
  const publication = {
    id: "post",
    source_text: "Idea",
    status: "draft",
  } as ComposerDraft["snapshot"];
  const client = new QueryClient();
  const response = Promise.withResolvers<Response>();
  const requests: Request[] = [];
  globalThis.fetch = ((request: Request) => {
    requests.push(request);
    return response.promise;
  }) as typeof fetch;
  const onError = mock();
  let draft!: ComposerDraft;
  let generation!: ReturnType<typeof useComposerGeneration>;
  function Probe({ ids }: { ids: string[] }) {
    const current = useComposerDraft(publication, []);
    const result = useComposerGeneration(
      current,
      ids,
      false,
      () => captureEditorMutationScope("post", "draft", false),
      onError,
    );
    useLayoutEffect(() => {
      draft = current;
      generation = result;
    });
    return null;
  }
  const render = (ids: string[]) =>
    createElement(QueryClientProvider, { client }, createElement(Probe, { ids }));
  await act(async () => {
    screen = create(render([]));
  });
  return {
    requests,
    onError,
    get draft() {
      return draft;
    },
    get generation() {
      return generation;
    },
    loadAccounts: () => act(async () => screen.update(render(["account"]))),
    finish: () =>
      act(async () => {
        response.resolve(Response.json({ source_text: "Generated", renditions: [] }));
      }),
  };
}

test("opening a draft never generates until the person asks for it", async () => {
  const editor = await openComposer();
  await editor.loadAccounts();
  expect(editor.requests).toHaveLength(0);

  await act(async () => editor.generation.generatePost.run());
  expect(editor.requests).toHaveLength(1);
  expect(editor.requests[0].signal.aborted).toBe(false);
  await editor.finish();
  expect(editor.draft.body).toBe("Generated");
  expect(editor.generation.celebrationTrigger).toBe(1);
});

test("explicit generation sends the current edited text", async () => {
  const editor = await openComposer();
  await act(async () => {
    editor.draft.markEditorDirty();
    editor.draft.setBody("My own idea");
  });
  await editor.loadAccounts();
  expect(editor.requests).toHaveLength(0);

  await act(async () => editor.generation.generatePost.run());
  expect(await editor.requests[0].json()).toMatchObject({
    idea: "My own idea",
  });
  await editor.finish();
  expect(editor.draft.body).toBe("Generated");
});

test("a late generation response cannot replace a manual edit or announce success", async () => {
  const editor = await openComposer();
  await editor.loadAccounts();
  await act(async () => editor.generation.generatePost.run());
  expect(editor.requests).toHaveLength(1);
  await act(async () => {
    editor.draft.markEditorDirty();
    editor.draft.setBody("Keep this edit");
  });
  await editor.finish();
  expect(editor.draft.body).toBe("Keep this edit");
  expect(editor.requests[0].signal.aborted).toBe(true);
  expect(editor.generation.statusMessage).toBeNull();
  expect(editor.generation.celebrationTrigger).toBe(0);
  expect(editor.onError).not.toHaveBeenCalled();
});
