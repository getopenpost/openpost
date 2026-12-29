const fs = require("node:fs");
const path = require("node:path");
const {
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
} = require("expo/config-plugins");

const GRADLE_OPTIMIZATION_PROPERTIES = [
  { key: "android.enableMinifyInReleaseBuilds", value: "true" },
  { key: "android.enableShrinkResourcesInReleaseBuilds", value: "true" },
  { key: "reactNativeArchitectures", value: "arm64-v8a,armeabi-v7a" },
];

const RESOURCE_CONFIG_STATEMENT = 'resourceConfigurations += ["en"]';

const PROGUARD_MARKER_START = "# >>> openpost-android-apk-optimization";
const PROGUARD_MARKER_END = "# <<< openpost-android-apk-optimization";

const PROGUARD_KEEP_RULES = [
  PROGUARD_MARKER_START,
  "# Preserve OpenPost app classes and reflection-loaded Expo/React Native modules under R8.",
  "-keep class com.openpost.** { *; }",
  "-keep class expo.modules.** { *; }",
  "",
  "# React Native, Hermes, JNI, Fabric, and TurboModules",
  "-keep class com.facebook.hermes.** { *; }",
  "-keep class com.facebook.jni.** { *; }",
  "-keep class com.facebook.react.bridge.** { *; }",
  "-keep class com.facebook.react.fabric.** { *; }",
  "-keep class com.facebook.react.modules.** { *; }",
  "-keep class com.facebook.react.turbomodule.** { *; }",
  "-keep class com.facebook.react.uimanager.** { *; }",
  "-keep class com.facebook.react.viewmanagers.** { *; }",
  "",
  "# Software Mansion native modules (Reanimated, Worklets, Gesture Handler, Screens, Enriched HTML, Bottom Sheet)",
  "-keep class com.swmansion.reanimated.** { *; }",
  "-keep class com.swmansion.worklets.** { *; }",
  "-keep class com.swmansion.gesturehandler.** { *; }",
  "-keep class com.swmansion.rnscreens.** { *; }",
  "-keep class com.swmansion.enriched.** { *; }",
  "-keep class com.swmansion.reactnativebottomsheet.** { *; }",
  "-keep class com.swmansion.common.** { *; }",
  "",
  "# Vector graphics, native UI modules, and telemetry plugin",
  "-keep class com.horcrux.svg.** { *; }",
  "-keep class com.reactnativekeyboardcontroller.** { *; }",
  "-keep class com.th3rdwave.safeareacontext.** { *; }",
  "-keep class com.reactcommunity.rndatetimepicker.** { *; }",
  "-keep class com.posthogreactnativeplugin.** { *; }",
  "",
  "# Networking & reflection metadata safety (OkHttp / Retrofit if present)",
  "-keepattributes Signature,InnerClasses,EnclosingMethod",
  "-keep class okhttp3.** { *; }",
  "-dontwarn okhttp3.**",
  "-dontwarn okio.**",
  "-dontwarn retrofit2.**",
  "-dontwarn javax.annotation.**",
  "-dontwarn org.conscrypt.**",
  PROGUARD_MARKER_END,
].join("\n");

function applyGradleOptimizationProperties(properties) {
  const next = properties.slice();
  for (const { key, value } of GRADLE_OPTIMIZATION_PROPERTIES) {
    let updated = false;
    for (let index = next.length - 1; index >= 0; index -= 1) {
      const item = next[index];
      if (item && item.type === "property" && item.key === key) {
        if (!updated) {
          next[index] = { ...item, value };
          updated = true;
        } else {
          next.splice(index, 1);
        }
      }
    }
    if (!updated) {
      next.push({ type: "property", key, value });
    }
  }
  return next;
}

function findBracedBlock(contents, pattern, label) {
  const matches = [...contents.matchAll(pattern)];
  if (matches.length !== 1) {
    throw new Error(
      `Expected one Expo ${label} block, found ${matches.length}. Check the generated Android template.`,
    );
  }

  const blockStart = matches[0].index;
  const openingBrace = contents.indexOf("{", blockStart);
  let depth = 0;
  let blockEnd = -1;
  for (let index = openingBrace; index < contents.length; index += 1) {
    if (contents[index] === "{") depth += 1;
    if (contents[index] === "}") depth -= 1;
    if (depth === 0) {
      blockEnd = index + 1;
      break;
    }
  }

  if (blockEnd === -1) {
    throw new Error(
      `Unbalanced braces in Expo ${label} block. Check the generated Android template.`,
    );
  }

  return { blockStart, blockEnd, block: contents.slice(blockStart, blockEnd) };
}

function applyEnglishResourceConfiguration(contents) {
  const { blockStart, blockEnd, block } = findBracedBlock(
    contents,
    /^\s*defaultConfig\s*\{/gm,
    "defaultConfig",
  );

  if (/\bresourceConfigurations\b/.test(block)) {
    return contents;
  }

  const closingBraceIndex = block.lastIndexOf("}");
  const indentMatch = block.match(/^(\s*)defaultConfig\s*\{/);
  const baseIndent = indentMatch ? indentMatch[1] : "    ";
  const innerIndent = `${baseIndent}    `;
  const prefix = block.slice(0, closingBraceIndex);
  const needsNewline = prefix.length > 0 && !prefix.endsWith("\n");
  const updatedBlock = `${prefix}${needsNewline ? "\n" : ""}${innerIndent}${RESOURCE_CONFIG_STATEMENT}\n${baseIndent}}`;

  return `${contents.slice(0, blockStart)}${updatedBlock}${contents.slice(blockEnd)}`;
}

function applyProguardKeepRules(contents) {
  const startIndex = contents.indexOf(PROGUARD_MARKER_START);
  const endIndex = contents.indexOf(PROGUARD_MARKER_END);

  if (startIndex !== -1 && endIndex !== -1 && endIndex >= startIndex) {
    const afterEnd = endIndex + PROGUARD_MARKER_END.length;
    return `${contents.slice(0, startIndex)}${PROGUARD_KEEP_RULES}${contents.slice(afterEnd)}`;
  }

  if (startIndex !== -1 || endIndex !== -1) {
    throw new Error(
      "Found partial openpost-android-apk-optimization markers in proguard-rules.pro.",
    );
  }

  const trimmedEnd = contents.replace(/\s+$/, "");
  return trimmedEnd ? `${trimmedEnd}\n\n${PROGUARD_KEEP_RULES}\n` : `${PROGUARD_KEEP_RULES}\n`;
}

module.exports = function withAndroidApkOptimization(config) {
  let nextConfig = withGradleProperties(config, (modConfig) => {
    modConfig.modResults = applyGradleOptimizationProperties(modConfig.modResults);
    return modConfig;
  });

  nextConfig = withAppBuildGradle(nextConfig, (modConfig) => {
    modConfig.modResults.contents = applyEnglishResourceConfiguration(
      modConfig.modResults.contents,
    );
    return modConfig;
  });

  nextConfig = withDangerousMod(nextConfig, [
    "android",
    async (modConfig) => {
      const proguardPath = path.join(
        modConfig.modRequest.platformProjectRoot,
        "app",
        "proguard-rules.pro",
      );
      const current = fs.existsSync(proguardPath) ? fs.readFileSync(proguardPath, "utf8") : "";
      fs.writeFileSync(proguardPath, applyProguardKeepRules(current), "utf8");
      return modConfig;
    },
  ]);

  return nextConfig;
};

module.exports.applyGradleOptimizationProperties = applyGradleOptimizationProperties;
module.exports.applyEnglishResourceConfiguration = applyEnglishResourceConfiguration;
module.exports.applyProguardKeepRules = applyProguardKeepRules;
module.exports.PROGUARD_KEEP_RULES = PROGUARD_KEEP_RULES;
