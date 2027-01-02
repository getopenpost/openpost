const { describe, expect, test } = require("bun:test");

const { startInScene } = require("./with-ios-scene-life-cycle");

const template = `@main
class AppDelegate: ExpoAppDelegate {
  var window: UIWindow?

    reactNativeFactory = factory

#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`;

describe("withIosSceneLifeCycle", () => {
  test("leaves the window and the start of React Native to the scene", () => {
    expect(startInScene(template)).toBe(`@main
class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {
  var window: UIWindow?

    reactNativeFactory = factory

    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }
}
`);
  });

  test("changes a generated project only once", () => {
    const once = startInScene(template);
    expect(startInScene(once)).toBe(once);
  });

  test("fails when the Expo template changes", () => {
    expect(() => startInScene("class AppDelegate: UIResponder {}")).toThrow("Expected Expo 57");
  });
});
