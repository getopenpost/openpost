{
  pkgs,
  lib,
  ...
}:
let
  linux = pkgs.stdenv.hostPlatform.isLinux;
  # Pin Bun 1.5.0 directly until nixpkgs-unstable catches up.
  bun = pkgs.bun.overrideAttrs (
    finalAttrs: prevAttrs: {
      version = "1.5.0";
      sourceRoot =
        {
          aarch64-darwin = "bun-darwin-aarch64";
          x86_64-darwin = "bun-darwin-x64";
        }
        .${pkgs.stdenv.hostPlatform.system} or null;
      passthru = prevAttrs.passthru // {
        sources = {
          "aarch64-darwin" = pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-darwin-aarch64.zip";
            hash = "sha256-8ZTCyXwYzzseVbW+hrzG8x2PthThltomaYbfRAJ+bmc=";
          };
          "x86_64-darwin" = pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-darwin-x64.zip";
            hash = "sha256-AvwRv4SuT8D/i2PnRPTiVZmidxCeFE9lsOL0kbyeKdU=";
          };
          "aarch64-linux" = pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-linux-aarch64.zip";
            hash = "sha256-JPAjC8twdHz0iSAZeiK6TgV9Z2NjgaOnZLanf3Bi8Vk=";
          };
          "x86_64-linux" = pkgs.fetchurl {
            url = "https://github.com/oven-sh/bun/releases/download/bun-v${finalAttrs.version}/bun-linux-x64-baseline.zip";
            hash = "sha256-leV+7L4V1FcLA1O60Onu4zZWyKTlM67oZ3ga2+LacB0=";
          };
        };
      };
    }
  );
in
{
  languages.javascript = {
    enable = true;
    bun = {
      enable = true;
      package = bun;
    };
  };

  # Playwright's downloaded browsers need FHS libraries that Linux Nix shells
  # lack, so Linux uses the Nix Chromium. Prebuilt npm addons such as sharp
  # link libstdc++, which Nix's Bun cannot find on its own.
  packages = lib.optionals linux [ pkgs.chromium ];
  env = lib.optionalAttrs linux {
    PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH = lib.getExe pkgs.chromium;
    LD_LIBRARY_PATH = lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ];
  };
}
