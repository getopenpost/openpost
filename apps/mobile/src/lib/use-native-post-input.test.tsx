import { afterEach, expect, mock, test } from "bun:test";
import type { PostTextValue } from "@openpost/platform-text/mentions";
import { act, useImperativeHandle, useLayoutEffect } from "react";
import { create, type ReactTestRenderer } from "react-test-renderer";

mock.module("react-native-enriched-html", () => ({ EnrichedTextInput: "EnrichedTextInput" }));

const { useNativePostInput } = await import("./use-native-post-input");

const written: string[] = [];
const changes: string[] = [];
let type: (text: string) => void;
let renderer: ReactTestRenderer | undefined;

function Editor({ value }: { value: PostTextValue }) {
  const { input, nativeEvents } = useNativePostInput({
    value,
    onChange: (next) => changes.push(next.body),
    acceptsMention: () => true,
    rememberCandidate() {},
  });
  useImperativeHandle(input, () => ({ setValue: (html: string) => written.push(html) }) as never);
  useLayoutEffect(() => {
    type = (text) => nativeEvents.onChangeText?.({ nativeEvent: { value: text } } as never);
  });
  return null;
}

const show = (body: string) =>
  act(async () => {
    if (renderer) renderer.update(<Editor value={{ body }} />);
    else renderer = create(<Editor value={{ body }} />);
  });

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  written.length = 0;
  changes.length = 0;
});

test("letters typed while an earlier one is still being saved stay in the editor", async () => {
  await show("");
  type("p");
  type("ph");
  await show("p");
  expect(written).toEqual([]);

  type("pho");
  await show("ph");
  await show("pho");
  expect(written).toEqual([]);
  expect(changes).toEqual(["p", "ph", "pho"]);
});

test("text that did not come from the editor replaces what it shows", async () => {
  await show("");
  type("p");
  await show("p");
  await show("Written by AI");
  expect(written).toHaveLength(1);
  expect(written[0]).toContain("Written by AI");
  // The same words coming back later are an outside change too.
  await show("p");
  expect(written).toHaveLength(2);
});
