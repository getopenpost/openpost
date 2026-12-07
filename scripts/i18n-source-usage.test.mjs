import { expect, test } from "bun:test";
import { referencedMessageKeys } from "./i18n-source-usage.mjs";

test("finds Paraglide calls, references and bracket lookups in files that import messages", () => {
  expect(
    referencedMessageKeys(`
      import { m } from '#lib/paraglide/messages.js';
      const title = m.quick_cut_reconnect();
      const body = m.quick_cut_source_label ({ index: 2 });
      const label = m['video_editor_gpu_option_circle'];
      provide({ retry: m.editor_retry });
      const duplicate = m.quick_cut_reconnect();
    `),
  ).toEqual([
    "editor_retry",
    "quick_cut_reconnect",
    "quick_cut_source_label",
    "video_editor_gpu_option_circle",
  ]);

  expect(
    referencedMessageKeys(`import * as m from '#lib/paraglide/messages.js'; m.auth_sign_in();`),
  ).toEqual(["auth_sign_in"]);
  expect(referencedMessageKeys("const item = rows.find((m) => m.id === id);")).toEqual([]);
});
