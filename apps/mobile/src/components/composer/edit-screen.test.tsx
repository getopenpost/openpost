import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";

let params: Record<string, string | undefined> = { id: "post-1" };

mock.module("expo-router", () => ({
  Stack: { Screen: "StackScreen" },
  useLocalSearchParams: () => params,
  router: {
    back: () => {},
    replace: () => {},
  },
}));
mock.module("@/components/composer/composer", () => ({ PostComposer: "PostComposer" }));
mock.module("@/components/ui", () => ({
  BodyText: "BodyText",
  Button: "Button",
  Screen: "Screen",
}));
mock.module("@/components/query-state", () => ({
  DelayedQueryPlaceholder: "DelayedQueryPlaceholder",
  InitialQueryError: "InitialQueryError",
}));
mock.module("@/lib/composer/kept-edits", () => ({
  keptEditsScope: (key: string) => key,
  readKeptEdits: async () => null,
}));
mock.module("@/lib/queries", () => ({
  usePublication: (id: string) => ({
    data: { id, workspace_id: "workspace-1", status: "draft", revision: 1, source_text: "Idea" },
    isPending: false,
    isError: false,
    fetchStatus: "idle",
    refetch: async () => {},
  }),
  useWorkspaceCapabilities: () => ({ can_edit: true }),
}));

const { default: EditPostScreen } = await import("@/app/publications/[id]/edit");

let renderer: ReactTestRenderer | undefined;

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  params = { id: "post-1" };
});

test("opening a draft link with ?build=1 does not request automatic AI generation", async () => {
  params = { id: "post-1", build: "1" };
  await act(async () => {
    renderer = create(<EditPostScreen />);
  });
  const composer = renderer!.root.findByType("PostComposer" as never);
  expect(composer.props.buildOnOpen).toBeUndefined();
});
