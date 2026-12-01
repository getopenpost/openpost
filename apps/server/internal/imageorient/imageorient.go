// Package imageorient reports the size at which an image is displayed. A
// camera JPEG often stores landscape pixels with an EXIF Orientation tag that
// tells viewers to rotate it upright, so its header width and height are
// swapped relative to what people and providers' CDNs show.
package imageorient

import (
	"bytes"
	"encoding/binary"
	"image"
)

// DisplaySize returns the width and height of content after applying its EXIF
// orientation. Decoders for the formats in use must be registered by callers.
func DisplaySize(content []byte) (int, int, error) {
	config, _, err := image.DecodeConfig(bytes.NewReader(content))
	if err != nil {
		return 0, 0, err
	}
	width, height := Apply(content, config.Width, config.Height)
	return width, height, nil
}

// Apply swaps stored pixel dimensions when content's EXIF orientation rotates
// the image by a quarter turn.
func Apply(content []byte, width, height int) (int, int) {
	if Rotated(Orientation(content)) {
		return height, width
	}
	return width, height
}

// Rotated reports whether an EXIF orientation value turns the image a quarter
// turn (transpose, rotate 270, transverse, rotate 90).
func Rotated(orientation int) bool {
	return orientation >= 5 && orientation <= 8
}

// Orientation returns the EXIF Orientation tag (1-8) of a JPEG, or 0 when the
// content is not a JPEG or carries no valid tag. It reads only the header
// segments before the image data.
func Orientation(content []byte) int {
	if len(content) < 4 || content[0] != 0xFF || content[1] != 0xD8 {
		return 0
	}
	for offset := 2; offset+4 <= len(content); {
		if content[offset] != 0xFF {
			return 0
		}
		marker := content[offset+1]
		if marker == 0xFF { // fill byte
			offset++
			continue
		}
		if marker == 0xDA || marker == 0xD9 { // start of scan or end of image
			return 0
		}
		length := int(binary.BigEndian.Uint16(content[offset+2:]))
		if length < 2 || offset+2+length > len(content) {
			return 0
		}
		segment := content[offset+4 : offset+2+length]
		if marker == 0xE1 && bytes.HasPrefix(segment, []byte("Exif\x00\x00")) {
			return tiffOrientation(segment[6:])
		}
		offset += 2 + length
	}
	return 0
}

func tiffOrientation(tiff []byte) int {
	if len(tiff) < 8 {
		return 0
	}
	var order binary.ByteOrder
	switch string(tiff[:2]) {
	case "II":
		order = binary.LittleEndian
	case "MM":
		order = binary.BigEndian
	default:
		return 0
	}
	ifd := int(order.Uint32(tiff[4:]))
	if ifd < 8 || ifd+2 > len(tiff) {
		return 0
	}
	count := int(order.Uint16(tiff[ifd:]))
	for i := range count {
		entry := ifd + 2 + i*12
		if entry+12 > len(tiff) {
			return 0
		}
		const tagOrientation, typeShort = 0x0112, 3
		if order.Uint16(tiff[entry:]) != tagOrientation {
			continue
		}
		if order.Uint16(tiff[entry+2:]) != typeShort || order.Uint32(tiff[entry+4:]) != 1 {
			return 0
		}
		if value := int(order.Uint16(tiff[entry+8:])); value >= 1 && value <= 8 {
			return value
		}
		return 0
	}
	return 0
}
