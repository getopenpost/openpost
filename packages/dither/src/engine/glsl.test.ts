import { expect, test } from "bun:test";
import { withoutSharedHelpers } from "./glsl";

test("ignores directives inside comments but preserves actual preprocessor directives", () => {
  const helper = "float helper() { return 1.0; }";
  const other = "float other() { return helper(); }";
  expect(
    withoutSharedHelpers(helper, `/* #define IGNORED */ ${helper} // #define x\n${other}`),
  ).toBe(other);
  const conditional = `#ifdef INCLUDE_HELPER\n${helper}\n#endif\n${other}`;
  expect(withoutSharedHelpers(helper, conditional)).toBe(conditional);
});
