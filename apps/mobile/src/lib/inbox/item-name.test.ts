import { expect, test } from "bun:test";

import type { Comment, Conversation } from "./api";
import { itemName } from "./item-name";

const comment = (fields: Partial<Comment>) =>
  ({ author_name: "", author_handle: "", platform: "linkedin", ...fields }) as Comment;

test("a person without a name is described by their network", () => {
  expect(itemName(comment({}))).toBe("LinkedIn member");
  expect(itemName(comment({ platform: "youtube" }))).toBe("Someone on YouTube");
  expect(itemName(comment({ platform: "mastodon", author_handle: "@ana@example.social" }))).toBe(
    "@ana@example.social",
  );
  const chat = { counterpart_name: "", counterpart_handle: "", platform: "x" } as Conversation;
  expect(itemName(chat)).toBe("Someone on X");
});
