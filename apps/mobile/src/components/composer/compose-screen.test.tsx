import { afterEach, expect, mock, test } from "bun:test";
import { act } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";

let workspaceId: string | null = null;
let history = true;
const visits: string[] = [];

mock.module("expo-router", () => ({
  Redirect: "Redirect",
  Stack: { Screen: "StackScreen" },
  useLocalSearchParams: () => ({}),
  router: {
    back: () => visits.push("back"),
    canGoBack: () => history,
    replace: (href: string) => visits.push(href),
  },
}));
mock.module("@/components/composer/composer", () => ({ PostComposer: "PostComposer" }));
mock.module("@/components/ui", () => ({
  BodyText: "BodyText",
  Button: "Button",
  Screen: "Screen",
}));
mock.module("@/components/query-state", () => ({ LaunchPlaceholder: "LaunchPlaceholder" }));
mock.module("@/lib/query-lifecycle", () => ({
  getQueryOnline: () => true,
  subscribeQueryOnline: () => () => {},
}));
mock.module("@/lib/composer/kept-edits", () => ({
  keptEditsScope: (key: string) => key,
  readKeptEdits: async () => null,
}));
mock.module("@/lib/queries", () => ({
  useWorkspaceCapabilities: () => undefined,
  useWorkspaceId: () => workspaceId,
}));

const { default: ComposeScreen } = await import("@/app/compose");
const { LaunchSessionProvider } = await import("@/lib/launch-session");
const { closeComposer } = await import("@/lib/open-composer");

let renderer: ReactTestRenderer | undefined;

async function show(status: "loading" | "ready") {
  const session = { serverReady: true, signedIn: Boolean(workspaceId), workspaceId };
  const page = (
    <LaunchSessionProvider
      value={{ state: status === "ready" ? { status, session } : { status }, reload() {} }}
    >
      <ComposeScreen />
    </LaunchSessionProvider>
  );
  await act(async () => {
    if (renderer) renderer.update(page);
    else renderer = create(page);
  });
  return renderer!.root;
}

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  workspaceId = null;
  history = true;
  visits.length = 0;
});

test("a link that starts the app into the composer waits for the saved session", async () => {
  const starting = await show("loading");
  expect(starting.findAllByType("PostComposer" as never)).toHaveLength(0);
  expect(starting.findAllByType("Redirect" as never)).toHaveLength(0);

  workspaceId = "workspace-1";
  const opened = await show("ready");
  const composer = opened.findByType("PostComposer" as never);
  expect(composer.props.publication.workspace_id).toBe("workspace-1");
});

test("someone without a workspace goes to the start of the app instead of an error", async () => {
  const page = await show("ready");
  expect(page.findByType("Redirect" as never).props.href).toBe("/");
});

test("closing a composer opened by a link goes to the app, which has no page to go back to", () => {
  closeComposer();
  history = false;
  closeComposer();
  expect(visits).toEqual(["back", "/"]);
});
