import { describe, expect, test } from "vitest";
import { menuContentClass, menuSubContentClass } from "../src/lib/components/menu-styles";

describe("menu styles Bits UI CSS variables", () => {
  test("all submenu variants read Bits UI's --bits-menu-content-available-height and origin", () => {
    for (const variant of ["dropdown", "context", "menubar"] as const) {
      const classes = menuSubContentClass[variant];
      expect(classes).toContain("max-h-(--bits-menu-content-available-height)");
      expect(classes).toContain("origin-(--bits-menu-content-transform-origin)");
      expect(classes).not.toContain("--bits-dropdown-menu-content-available-height");
      expect(classes).not.toContain("--bits-context-menu-content-available-height");
      expect(classes).not.toContain("--bits-menubar-content-available-height");
    }
  });

  test("top-level menu surfaces keep their menu-kind available-height variables", () => {
    expect(menuContentClass.dropdown).toContain(
      "max-h-(--bits-dropdown-menu-content-available-height)",
    );
    expect(menuContentClass.context).toContain(
      "max-h-(--bits-context-menu-content-available-height)",
    );
    expect(menuContentClass.menubar).toContain("max-h-(--bits-menubar-content-available-height)");
  });
});
