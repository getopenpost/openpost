import { expect, mock, test } from "bun:test";

const openURL = mock(async (_address: string) => true);
const openBrowserAsync = mock(async (_address: string) => ({ type: "opened" }));
mock.module("react-native", () => ({
  Linking: { openURL },
  Platform: { OS: "ios" },
  useColorScheme: () => "light",
}));
mock.module("expo-web-browser", () => ({ openBrowserAsync }));
const { openInApp, openLink, webAddress } = await import("./open-link");

test("only whole web addresses leave the app", async () => {
  for (const address of [
    "javascript:alert(1)",
    " JavaScript:alert(1)",
    "java\nscript:alert(1)",
    "data:text/html,x",
    "file:///etc/passwd",
    "intent://scan/#Intent;scheme=zxing;end",
    "tel:+351123",
    "openpost://login",
    "//evil.example",
    "https://user:password@example.com/",
    "example.com",
    "https:example.com",
    "https:/example.com",
    "https://",
    "//:",
    "",
  ]) {
    expect(webAddress(address)).toBeUndefined();
    await expect(openLink(address)).rejects.toThrow();
    await expect(openInApp(address)).rejects.toThrow();
  }
  expect(openURL).not.toHaveBeenCalled();
  expect(openBrowserAsync).not.toHaveBeenCalled();

  await openLink("https://example.com/post/1");
  expect(webAddress(" https://example.com/post\n")).toBe("https://example.com/post");
  await openInApp("http://192.168.1.10:8080/settings");
  expect(openURL).toHaveBeenCalledWith("https://example.com/post/1");
  expect(openBrowserAsync).toHaveBeenCalledWith("http://192.168.1.10:8080/settings");
});
