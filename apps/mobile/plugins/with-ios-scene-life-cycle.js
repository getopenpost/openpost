const { withAppDelegate, withInfoPlist } = require("expo/config-plugins");

// iOS 27 stops an app built with Xcode 27 at launch unless a scene owns its
// window. Expo 57 ships that scene delegate, but its project template still
// opens the window in the app delegate. Expo 58's template doesn't, so remove
// this plugin with that upgrade.
const APP_DELEGATE = "class AppDelegate: ExpoAppDelegate {";
const WINDOW_START =
  /#if os\(iOS\) \|\| os\(tvOS\)\n\s*window = UIWindow\(frame: UIScreen\.main\.bounds\)\n\s*factory\.startReactNative\([^)]*\)\n#endif\n+/;

function startInScene(contents) {
  if (contents.includes("ExpoReactNativeFactoryProvider")) return contents;
  if (!contents.includes(APP_DELEGATE) || !WINDOW_START.test(contents)) {
    throw new Error("Expected Expo 57's app delegate. Check the generated iOS template.");
  }
  return contents
    .replace(APP_DELEGATE, "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {")
    .replace(WINDOW_START, "");
}

module.exports = function withIosSceneLifeCycle(config) {
  const withScene = withInfoPlist(config, (nextConfig) => {
    nextConfig.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "EXExpoAppSceneDelegate",
          },
        ],
      },
    };
    return nextConfig;
  });
  return withAppDelegate(withScene, (nextConfig) => {
    nextConfig.modResults.contents = startInScene(nextConfig.modResults.contents);
    return nextConfig;
  });
};

module.exports.startInScene = startInScene;
