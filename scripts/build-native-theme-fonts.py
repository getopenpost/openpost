"""Cuts the phone's copies of the built-in theme fonts.

Android and iOS pick a weight from static files, so each variable font becomes
four files that share one family name. Only the scripts the web fonts cover are
kept; the system font draws the rest.

    nix shell --impure --expr 'let p = (builtins.getFlake "nixpkgs").legacyPackages.${builtins.currentSystem}; in p.python3.withPackages (x: [ x.fonttools ])' \\
        -c python3 scripts/build-native-theme-fonts.py <folder with the Google Fonts variable files>
"""

import sys
from pathlib import Path

from fontTools.subset import Options, Subsetter
from fontTools.ttLib import TTFont
from fontTools.varLib.instancer import instantiateVariableFont

OUTPUT = Path(__file__).resolve().parent.parent / "apps/mobile/assets/fonts"
# File and family name, source file, fixed axes.
FAMILIES = [
    ("Geist", "Geist", {}),
    ("Inter", "Inter", {"opsz": 14}),
    ("Inter Tight", "InterTight", {}),
    ("Manrope", "Manrope", {}),
    ("Source Serif 4", "SourceSerif4", {"opsz": 24}),
]
WEIGHTS = {400: "Regular", 500: "Medium", 600: "SemiBold", 700: "Bold"}
RANGES = [
    (0x20, 0x17F), (0x18F, 0x18F), (0x192, 0x192), (0x1A0, 0x1B0), (0x218, 0x21B),
    (0x2B0, 0x2FF), (0x300, 0x32F), (0x370, 0x3FF), (0x400, 0x4FF), (0x1E00, 0x1EFF),
    (0x2000, 0x206F), (0x2070, 0x209F), (0x20A0, 0x20C0), (0x2100, 0x214F),
    (0x2150, 0x218F), (0x2190, 0x2199), (0x2200, 0x22FF), (0x25CA, 0x25CA), (0xFB00, 0xFB04),
]
FEATURES = ["kern", "mark", "mkmk", "ccmp", "locl", "liga", "calt", "tnum", "lnum", "pnum", "case"]


def rename(font: TTFont, family: str, weight: int, style: str) -> None:
    postscript = f"{family.replace(' ', '')}-{style}"
    table = font["name"]
    for name_id in (16, 17, 21, 22, 25):
        table.removeNames(nameID=name_id)
    for name_id, value in (
        (1, family), (2, style), (3, f"OpenPost;{postscript}"), (4, f"{family} {style}"), (6, postscript),
    ):
        table.removeNames(nameID=name_id)
        table.setName(value, name_id, 3, 1, 0x409)
    font["OS/2"].usWeightClass = weight
    font["OS/2"].fsSelection = (font["OS/2"].fsSelection & ~0b1100001) | (
        0b100000 if weight == 700 else 0b1000000
    )
    font["head"].macStyle = 1 if weight == 700 else 0


def main(source: Path) -> None:
    OUTPUT.mkdir(parents=True, exist_ok=True)
    unicodes = [point for start, end in RANGES for point in range(start, end + 1)]
    for family, file, axes in FAMILIES:
        for weight, style in WEIGHTS.items():
            font = instantiateVariableFont(
                TTFont(source / f"{file}.ttf", recalcTimestamp=False), {**axes, "wght": weight}
            )
            options = Options()
            options.layout_features = FEATURES
            options.hinting = False
            options.name_IDs = ["*"]
            options.notdef_outline = True
            subsetter = Subsetter(options)
            subsetter.populate(unicodes=unicodes)
            subsetter.subset(font)
            if "STAT" in font:
                del font["STAT"]
            rename(font, family, weight, style)
            font.save(OUTPUT / f"{file}-{style}.ttf")


main(Path(sys.argv[1]))
