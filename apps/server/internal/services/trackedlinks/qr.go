package trackedlinks

import (
	"bytes"
	"encoding/base64"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"strings"

	"github.com/boombuler/barcode/qr"
)

const (
	qrQuietZone   = 4
	qrModulePixel = 20
)

// QRDataURL renders a scannable code for a short URL. Both formats keep the
// four-module quiet zone and black-on-white contrast scanners expect.
func QRDataURL(shortURL, format string) (string, error) {
	code, err := qr.Encode(shortURL, qr.M, qr.Auto)
	if err != nil {
		return "", fmt.Errorf("encode QR: %w", err)
	}
	modules := code.Bounds().Dx()
	dark := func(x, y int) bool {
		r, _, _, _ := code.At(x, y).RGBA()
		return r == 0
	}
	if format == "svg" {
		size := modules + 2*qrQuietZone
		var path strings.Builder
		for y := range modules {
			for x := range modules {
				if dark(x, y) {
					fmt.Fprintf(&path, "M%d %dh1v1h-1z", x+qrQuietZone, y+qrQuietZone)
				}
			}
		}
		svg := fmt.Sprintf(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 %d %d" width="%d" height="%d" shape-rendering="crispEdges"><path fill="#fff" d="M0 0h%dv%dH0z"/><path fill="#000" d="%s"/></svg>`,
			size, size, size*qrModulePixel, size*qrModulePixel, size, size, path.String())
		return "data:image/svg+xml;base64," + base64.StdEncoding.EncodeToString([]byte(svg)), nil
	}
	if format != "png" {
		return "", invalid("Choose PNG or SVG")
	}
	side := (modules + 2*qrQuietZone) * qrModulePixel
	canvas := image.NewPaletted(image.Rect(0, 0, side, side), color.Palette{color.White, color.Black})
	for y := range side {
		for x := range side {
			moduleX, moduleY := x/qrModulePixel-qrQuietZone, y/qrModulePixel-qrQuietZone
			if moduleX >= 0 && moduleY >= 0 && moduleX < modules && moduleY < modules && dark(moduleX, moduleY) {
				canvas.Pix[y*canvas.Stride+x] = 1
			}
		}
	}
	var encoded bytes.Buffer
	if err := png.Encode(&encoded, canvas); err != nil {
		return "", fmt.Errorf("encode QR PNG: %w", err)
	}
	return "data:image/png;base64," + base64.StdEncoding.EncodeToString(encoded.Bytes()), nil
}
