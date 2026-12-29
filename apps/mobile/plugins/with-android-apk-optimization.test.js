const { describe, expect, test } = require("bun:test");

const {
  applyEnglishResourceConfiguration,
  applyGradleOptimizationProperties,
  applyProguardKeepRules,
} = require("./with-android-apk-optimization");
const { makeReleaseSigningOptional } = require("./with-android-release-signing");

describe("withAndroidApkOptimization", () => {
  test("enables R8 minification, resource shrinking, and ARM-only default ABIs while preserving useLegacyPackaging", () => {
    const initial = [
      {
        type: "property",
        key: "reactNativeArchitectures",
        value: "armeabi-v7a,arm64-v8a,x86,x86_64",
      },
      { type: "property", key: "expo.useLegacyPackaging", value: "false" },
      { type: "comment", value: "keep comments" },
    ];

    const updated = applyGradleOptimizationProperties(initial);
    const byKey = Object.fromEntries(
      updated.filter((item) => item.type === "property").map((item) => [item.key, item.value]),
    );

    expect(byKey).toEqual({
      reactNativeArchitectures: "arm64-v8a,armeabi-v7a",
      "expo.useLegacyPackaging": "false",
      "android.enableMinifyInReleaseBuilds": "true",
      "android.enableShrinkResourcesInReleaseBuilds": "true",
    });

    // Idempotent when applied twice.
    expect(applyGradleOptimizationProperties(updated)).toEqual(updated);
  });

  test("adds English-only resourceConfigurations to defaultConfig idempotently and plays well with release signing", () => {
    const template = [
      "android {",
      "    defaultConfig {",
      "        applicationId 'com.openpost.app'",
      "        versionCode 131",
      "    }",
      "    buildTypes {",
      "        debug {",
      "            signingConfig signingConfigs.debug",
      "        }",
      "        release {",
      "            signingConfig signingConfigs.debug",
      "        }",
      "    }",
      "}",
    ].join("\n");

    const withSigning = makeReleaseSigningOptional(template);
    const optimized = applyEnglishResourceConfiguration(withSigning);

    expect(optimized).toContain('        resourceConfigurations += ["en"]');
    expect(optimized).toContain("findProperty('openpostDebugSigning')");
    // Idempotent on second run.
    expect(applyEnglishResourceConfiguration(optimized)).toBe(optimized);
  });

  test("fails fast when defaultConfig is missing or duplicated", () => {
    expect(() => applyEnglishResourceConfiguration("android { }")).toThrow(
      "Expected one Expo defaultConfig block",
    );
    expect(() => applyEnglishResourceConfiguration("defaultConfig { }\ndefaultConfig { }")).toThrow(
      "Expected one Expo defaultConfig block",
    );
  });

  test("injects targeted R8/ProGuard keep rules idempotently", () => {
    const base = "# Add any project specific keep options here:\n";
    const once = applyProguardKeepRules(base);

    expect(once).toContain("-keep class com.openpost.** { *; }");
    expect(once).toContain("-keep class expo.modules.** { *; }");
    expect(once).toContain("-keep class com.facebook.hermes.** { *; }");
    expect(once).toContain("-keep class com.facebook.react.turbomodule.** { *; }");
    expect(once).toContain("-keep class com.swmansion.reanimated.** { *; }");
    expect(once).toContain("-keep class com.swmansion.worklets.** { *; }");
    expect(once).toContain("-keep class com.swmansion.gesturehandler.** { *; }");
    expect(once).toContain("-keep class com.swmansion.rnscreens.** { *; }");
    expect(once).toContain("-keep class com.horcrux.svg.** { *; }");
    expect(once).toContain("-keep class okhttp3.** { *; }");

    // Idempotent on repeated prebuilds without --clean.
    expect(applyProguardKeepRules(once)).toBe(once);
  });
});
