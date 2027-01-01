package imageprepare

import (
	"bytes"
	"encoding/binary"
	"image"
	"image/gif"
	"image/jpeg"
	"image/png"

	"github.com/openpost/backend/internal/imageorient"
	"golang.org/x/image/bmp"
	"golang.org/x/image/webp"
)

// HasTIFFSignature reports whether content starts with a TIFF byte-order
// header. The TIFF library is unmaintained and no destination accepts TIFF,
// so TIFF uploads are refused before reaching any decoder.
func HasTIFFSignature(content []byte) bool {
	return bytes.HasPrefix(content, []byte("II*\x00")) || bytes.HasPrefix(content, []byte("MM\x00*"))
}

func isICOSignature(content []byte) bool {
	return len(content) >= 4 && content[0] == 0 && content[1] == 0 && content[2] == 1 && content[3] == 0
}

func isAVIFSignature(content []byte) bool {
	if len(content) < 12 || string(content[4:8]) != "ftyp" {
		return false
	}
	if b := string(content[8:12]); b == "avif" || b == "avis" {
		return true
	}
	boxSize := int(binary.BigEndian.Uint32(content[:4]))
	if boxSize < 16 || boxSize > len(content) {
		boxSize = len(content)
	}
	for pos := 16; pos+4 <= boxSize; pos += 4 {
		if b := string(content[pos : pos+4]); b == "avif" || b == "avis" {
			return true
		}
	}
	return false
}

// DecodeHeader parses the dimensions and format of a bounded image buffer
// without decoding pixel data or consulting global image.RegisterFormat codecs
// (such as TIFF or WASM-backed AVIF). Each supported header parser reads only
// fixed headers and at most a 256-entry palette, never allocating by declared
// image dimensions.
func DecodeHeader(content []byte) (image.Config, string, error) {
	if len(content) == 0 {
		return image.Config{}, "", ErrBadHeader
	}
	if HasTIFFSignature(content) {
		return image.Config{}, "", ErrTIFF
	}
	format := detectHeaderFormat(content)
	if format == "" {
		return image.Config{}, "", ErrBadHeader
	}
	cfg, err := decodeHeaderByFormat(content, format)
	if err != nil {
		return image.Config{}, "", ErrBadHeader
	}
	return cfg, format, nil
}

func detectHeaderFormat(content []byte) string {
	switch {
	case bytes.HasPrefix(content, []byte("\x89PNG\r\n\x1a\n")):
		return "png"
	case len(content) >= 3 && content[0] == 0xff && content[1] == 0xd8 && content[2] == 0xff:
		return "jpeg"
	case bytes.HasPrefix(content, []byte("GIF87a")) || bytes.HasPrefix(content, []byte("GIF89a")):
		return "gif"
	case len(content) >= 12 && string(content[:4]) == "RIFF" && string(content[8:12]) == "WEBP":
		return "webp"
	case len(content) >= 2 && content[0] == 'B' && content[1] == 'M':
		return "bmp"
	case isAVIFSignature(content):
		return "avif"
	default:
		return ""
	}
}

func decodeHeaderByFormat(content []byte, format string) (image.Config, error) {
	r := bytes.NewReader(content)
	switch format {
	case "png":
		return png.DecodeConfig(r)
	case "jpeg":
		return jpeg.DecodeConfig(r)
	case "gif":
		return gif.DecodeConfig(r)
	case "webp":
		return webp.DecodeConfig(r)
	case "bmp":
		return bmp.DecodeConfig(r)
	case "avif":
		return decodeAVIFHeader(content)
	default:
		return image.Config{}, ErrBadHeader
	}
}

// decodeAVIFHeader reads spatial extents (ispe boxes inside meta/iprp/ipco)
// directly from ISO BMFF box headers without initializing WASM. For grid AVIFs,
// the largest ispe gives the full canvas dimensions.
func decodeAVIFHeader(content []byte) (image.Config, error) {
	var bestW, bestH int
	var bestArea int64
	boxesLeft := 512

	var walk func(buf []byte, depth int)
	walk = func(buf []byte, depth int) {
		if depth > 6 {
			return
		}
		for pos := 0; pos < len(buf) && boxesLeft > 0; {
			boxesLeft--
			kind, body, next, ok := readISOBMFFBox(buf, pos)
			if !ok {
				return
			}
			switch kind {
			case "meta":
				if len(body) >= 4 {
					walk(body[4:], depth+1)
				}
			case "iprp", "ipco":
				walk(body, depth+1)
			case "ispe":
				if w, h, ok := parseISPEBox(body); ok && int64(w)*int64(h) > bestArea {
					bestW, bestH, bestArea = w, h, int64(w)*int64(h)
				}
			}
			pos = next
		}
	}
	walk(content, 0)
	if bestW <= 0 || bestH <= 0 {
		return image.Config{}, ErrBadHeader
	}
	return image.Config{Width: bestW, Height: bestH}, nil
}

func readISOBMFFBox(buf []byte, pos int) (kind string, body []byte, next int, ok bool) {
	if pos+8 > len(buf) {
		return "", nil, 0, false
	}
	size := uint64(binary.BigEndian.Uint32(buf[pos : pos+4]))
	kind = string(buf[pos+4 : pos+8])
	hdr := 8
	switch size {
	case 1:
		if pos+16 > len(buf) {
			return "", nil, 0, false
		}
		size = binary.BigEndian.Uint64(buf[pos+8 : pos+16])
		hdr = 16
	case 0:
		size = uint64(len(buf) - pos)
	}
	if size < uint64(hdr) || size > uint64(len(buf)-pos) {
		return "", nil, 0, false
	}
	next = pos + int(size)
	return kind, buf[pos+hdr : next], next, true
}

func parseISPEBox(body []byte) (int, int, bool) {
	if len(body) < 12 {
		return 0, 0, false
	}
	w, h := int(binary.BigEndian.Uint32(body[4:8])), int(binary.BigEndian.Uint32(body[8:12]))
	if w <= 0 || h <= 0 || w > 1<<24 || h > 1<<24 {
		return 0, 0, false
	}
	return w, h, true
}

// isProgressiveJPEG scans JPEG markers before SOS/EOI to detect SOF2 (0xFFC2),
// which allocates full DCT coefficient buffers during decoding.
func isProgressiveJPEG(content []byte) bool {
	if len(content) < 4 || content[0] != 0xff || content[1] != 0xd8 {
		return false
	}
	limit := min(len(content), 64*1024)
	for pos := 2; pos < limit; {
		marker, next, ok := nextJPEGMarker(content[:limit], pos)
		if !ok || marker == 0xd9 || marker == 0xda {
			return false
		}
		if marker == 0xc2 {
			return true
		}
		pos = next
	}
	return false
}

func nextJPEGMarker(buf []byte, pos int) (byte, int, bool) {
	if pos >= len(buf) || buf[pos] != 0xff {
		return 0, 0, false
	}
	for pos < len(buf) && buf[pos] == 0xff {
		pos++
	}
	if pos >= len(buf) {
		return 0, 0, false
	}
	marker := buf[pos]
	pos++
	if marker == 0x01 || (marker >= 0xd0 && marker <= 0xd8) {
		return marker, pos, true
	}
	if pos+2 > len(buf) {
		return 0, 0, false
	}
	segLen := int(binary.BigEndian.Uint16(buf[pos : pos+2]))
	if segLen < 2 {
		return 0, 0, false
	}
	return marker, pos + segLen, true
}

// DisplaySize returns the displayed width and height of a bounded image header
// after applying JPEG EXIF orientation.
func DisplaySize(content []byte) (int, int, error) {
	cfg, _, err := DecodeHeader(content)
	if err != nil {
		return 0, 0, err
	}
	width, height := imageorient.Apply(content, cfg.Width, cfg.Height)
	return width, height, nil
}

func isAnimatedImage(input []byte, format string) bool {
	switch format {
	case "png":
		return animatedPNG(input)
	case "webp":
		return animatedWebP(input)
	default:
		return false
	}
}

func animatedPNG(input []byte) bool {
	for pos := 8; pos+12 <= len(input); {
		length := uint64(binary.BigEndian.Uint32(input[pos:]))
		if length+12 > uint64(len(input)-pos) {
			return true
		}
		switch string(input[pos+4 : pos+8]) {
		case "acTL":
			return true
		case "IEND":
			return false
		}
		pos += int(length) + 12
	}
	return false
}

func animatedWebP(input []byte) bool {
	for pos := 12; pos+8 <= len(input); {
		length := uint64(binary.LittleEndian.Uint32(input[pos+4:]))
		if length+8 > uint64(len(input)-pos) {
			return true
		}
		kind := string(input[pos : pos+4])
		if kind == "ANIM" || kind == "ANMF" || (kind == "VP8X" && length > 0 && input[pos+8]&2 != 0) {
			return true
		}
		pos += int(length) + 8 + int(length%2)
	}
	return false
}
