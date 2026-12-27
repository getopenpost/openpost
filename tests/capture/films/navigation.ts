import type { Locator } from "@playwright/test";
import type { Film } from "../film";

// Keep route loading out of the picture. Move the real pointer with the drawn one,
// then resume the recording once the next screen has its data.
export async function navigate(film: Film, target: Locator, ready: Locator, ms = 550) {
  await film.move(target, { ms });
  await film.wait(110);
  await film.page.mouse.down();
  await film.page.mouse.up();
  const deadline = Date.now() + 10000;
  while (!(await ready.isVisible())) {
    if (Date.now() > deadline) throw new Error(`Navigation did not reveal ${ready}`);
    await film.page.clock.runFor(16);
  }
  await film.wait(300);
}
