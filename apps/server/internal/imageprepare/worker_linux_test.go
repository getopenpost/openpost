//go:build linux

package imageprepare

import (
	"bytes"
	"compress/zlib"
	"context"
	"encoding/binary"
	"hash/crc32"
	"image"
	"os"
	"os/exec"
	"runtime"
	"sync"
	"testing"
	"time"

	"github.com/gen2brain/avif"
	"github.com/stretchr/testify/require"
)

func handleLinuxFaultyTestWorker(mode string) bool {
	switch mode {
	case "rlimit-oom":
		applyWorkerRLimits()
		allocateBeyondRLimitData(int(workerRLimitDataBytes/(128<<20)) + 8)
		// Report success if the limit failed to stop the runaway allocation,
		// so the test fails whenever limits are off.
		_ = writeWorkerResponse(os.Stdout, workerResponse{RawWidth: 8, RawHeight: 8, Width: 8, Height: 8}, nil, nil)
		os.Exit(0)
		return true
	case "rlimit-oom-nolimit":
		// Without applyWorkerRLimits, a modest allocation completes and writes
		// a valid response frame, proving the test harness distinguishes OOM
		// termination from ordinary exit.
		allocateBeyondRLimitData(2)
		_ = writeWorkerResponse(os.Stdout, workerResponse{RawWidth: 8, RawHeight: 8, Width: 8, Height: 8}, nil, nil)
		os.Exit(0)
		return true
	}
	return false
}

func allocateBeyondRLimitData(chunkCount int) {
	chunks := make([][]byte, 0, chunkCount)
	for range chunkCount {
		buf := make([]byte, 128<<20)
		for i := 0; i < len(buf); i += 4096 {
			buf[i] = 1
		}
		chunks = append(chunks, buf)
	}
	runtime.KeepAlive(chunks)
}

func TestLinuxWorkerRLimitCapsRunawayMemory(t *testing.T) {
	sample := testPNGBytes(t, 8, 8, false)
	executable, err := os.Executable()
	require.NoError(t, err)

	// Counter-check: when limits are not applied, the worker writes a success
	// response and inspect succeeds, proving the limit assertion cannot pass
	// merely from an empty stdout or early exit.
	t.Run("without-limit-succeeds", func(t *testing.T) {
		runner := newWorkerRunner(2, 1, 2)
		runner.decodeTimeout = 10 * time.Second
		runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
			return exec.CommandContext(ctx, executable, faultyWorkerFlag, "rlimit-oom-nolimit"), nil
		}
		res, err := runner.inspect(t.Context(), UserCaller("oom-guard"), sample, InspectOptions{DeclaredMIME: "image/png"})
		require.NoError(t, err)
		require.Equal(t, 8, res.Width)
	})

	t.Run("with-rlimit-data-stops-runaway-allocation", func(t *testing.T) {
		runner := newWorkerRunner(2, 1, 2)
		runner.decodeTimeout = 10 * time.Second
		runner.spawnCmd = func(ctx context.Context) (*exec.Cmd, error) {
			return exec.CommandContext(ctx, executable, faultyWorkerFlag, "rlimit-oom"), nil
		}
		_, err := runner.inspect(t.Context(), UserCaller("oom-test"), sample, InspectOptions{DeclaredMIME: "image/png"})
		require.ErrorIs(t, err, ErrUnavailable)
		require.NotErrorIs(t, err, ErrDecode)
		require.Zero(t, runner.stats().ActiveChildren)
	})
}

// makeProgressive444JPEG builds a spec-valid progressive 4:4:4 JPEG of width x height
// (multiples of 8) using < 1 MiB RAM in the test process.
func makeProgressive444JPEG(t *testing.T, width, height int) []byte {
	t.Helper()
	require.Zero(t, width%8)
	require.Zero(t, height%8)
	blocks := (width / 8) * (height / 8)

	var out bytes.Buffer
	out.Write([]byte{0xFF, 0xD8})
	out.Write([]byte{0xFF, 0xDB, 0x00, 0x43, 0x00})
	out.Write(bytes.Repeat([]byte{16}, 64))
	out.Write([]byte{
		0xFF, 0xC2, 0x00, 0x11, 0x08,
		byte(height >> 8), byte(height),
		byte(width >> 8), byte(width),
		0x03,
		0x01, 0x11, 0x00,
		0x02, 0x11, 0x00,
		0x03, 0x11, 0x00,
	})
	out.Write([]byte{0xFF, 0xC4, 0x00, 0x14, 0x00, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00})
	out.Write([]byte{0xFF, 0xC4, 0x00, 0x14, 0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x00})

	// Scan 1: DC scan for all 3 components (Ss=0, Se=0, Ah=0, Al=0).
	out.Write([]byte{0xFF, 0xDA, 0x00, 0x0C, 0x03, 0x01, 0x00, 0x02, 0x00, 0x03, 0x00, 0x00, 0x00, 0x00})
	out.Write(make([]byte, (blocks*3+7)/8))

	// Scans 2..4: single-component AC scans (Ss=1, Se=63, Ah=0, Al=0).
	acPayload := make([]byte, (blocks+7)/8)
	for comp := byte(1); comp <= 3; comp++ {
		out.Write([]byte{0xFF, 0xDA, 0x00, 0x08, 0x01, comp, 0x00, 0x01, 0x3F, 0x00})
		out.Write(acPayload)
	}
	out.Write([]byte{0xFF, 0xD9})
	return out.Bytes()
}

// makeInterlaced16BitPNG streams an Adam7 16-bit RGBA64 PNG using one row buffer.
func makeInterlaced16BitPNG(t *testing.T, width, height int) []byte {
	t.Helper()
	var idat bytes.Buffer
	zw, err := zlib.NewWriterLevel(&idat, zlib.BestSpeed)
	require.NoError(t, err)

	passes := [7][4]int{
		{0, 0, 8, 8},
		{4, 0, 8, 8},
		{0, 4, 4, 8},
		{2, 0, 4, 4},
		{0, 2, 2, 4},
		{1, 0, 2, 2},
		{0, 1, 1, 2},
	}
	pixel := [8]byte{0x20, 0x00, 0x80, 0x00, 0xD0, 0x00, 0xFF, 0xFF}
	for _, p := range passes {
		if width <= p[0] || height <= p[1] {
			continue
		}
		pw := (width - p[0] + p[2] - 1) / p[2]
		ph := (height - p[1] + p[3] - 1) / p[3]
		row := make([]byte, 1+pw*8)
		for x := range pw {
			copy(row[1+x*8:], pixel[:])
		}
		for range ph {
			_, err := zw.Write(row)
			require.NoError(t, err)
		}
	}
	require.NoError(t, zw.Close())

	var out bytes.Buffer
	out.WriteString("\x89PNG\r\n\x1a\n")
	writeChunk := func(kind string, payload []byte) {
		var length [4]byte
		binary.BigEndian.PutUint32(length[:], uint32(len(payload)))
		out.Write(length[:])
		out.WriteString(kind)
		out.Write(payload)
		crc := crc32.NewIEEE()
		_, _ = crc.Write([]byte(kind))
		_, _ = crc.Write(payload)
		var sum [4]byte
		binary.BigEndian.PutUint32(sum[:], crc.Sum32())
		out.Write(sum[:])
	}
	var ihdr [13]byte
	binary.BigEndian.PutUint32(ihdr[0:4], uint32(width))
	binary.BigEndian.PutUint32(ihdr[4:8], uint32(height))
	ihdr[8] = 16
	ihdr[9] = 6
	ihdr[12] = 1
	writeChunk("IHDR", ihdr[:])
	writeChunk("IDAT", idat.Bytes())
	writeChunk("IEND", nil)
	return out.Bytes()
}

// makeGridAVIF builds a spec-valid AVIF grid of (cols*tileSide) x (rows*tileSide)
// referencing a single encoded AV1 tile so the test process allocates < 2 MiB.
func makeGridAVIF(t *testing.T, tileSide, cols, rows int) []byte {
	t.Helper()
	tileImg := image.NewRGBA(image.Rect(0, 0, tileSide, tileSide))
	for i := 0; i < len(tileImg.Pix); i += 4 {
		tileImg.Pix[i+0] = 60
		tileImg.Pix[i+1] = 130
		tileImg.Pix[i+2] = 200
		tileImg.Pix[i+3] = 255
	}
	var tileBuf bytes.Buffer
	require.NoError(t, avif.Encode(&tileBuf, tileImg, avif.Options{Quality: 40, Speed: 10}))
	single := tileBuf.Bytes()

	av1C := extractISOBMFFBox(t, single, "av1C")
	mdat := extractISOBMFFBox(t, single, "mdat")

	width := uint32(cols * tileSide)
	height := uint32(rows * tileSide)
	tileCount := cols * rows

	box := func(kind string, body []byte) []byte {
		out := make([]byte, 8+len(body))
		binary.BigEndian.PutUint32(out[0:4], uint32(len(out)))
		copy(out[4:8], kind)
		copy(out[8:], body)
		return out
	}
	fullBox := func(kind string, version byte, flags uint32, body []byte) []byte {
		payload := make([]byte, 4+len(body))
		payload[0] = version
		payload[1] = byte(flags >> 16)
		payload[2] = byte(flags >> 8)
		payload[3] = byte(flags)
		copy(payload[4:], body)
		return box(kind, payload)
	}

	ftyp := box("ftyp", append([]byte("avif\x00\x00\x00\x00"), []byte("avifmif1miaf")...))
	hdlrBody := make([]byte, 21)
	copy(hdlrBody[4:8], "pict")
	hdlr := fullBox("hdlr", 0, 0, hdlrBody)

	pitmBody := make([]byte, 2)
	binary.BigEndian.PutUint16(pitmBody, 1)
	pitm := fullBox("pitm", 0, 0, pitmBody)

	var iinfBody bytes.Buffer
	_ = binary.Write(&iinfBody, binary.BigEndian, uint16(1+tileCount))
	writeInfe := func(id uint16, itemType string) {
		var body bytes.Buffer
		_ = binary.Write(&body, binary.BigEndian, id)
		_ = binary.Write(&body, binary.BigEndian, uint16(0))
		body.WriteString(itemType)
		body.WriteByte(0)
		iinfBody.Write(fullBox("infe", 2, 0, body.Bytes()))
	}
	writeInfe(1, "grid")
	for i := range tileCount {
		writeInfe(uint16(2+i), "av01")
	}
	iinf := fullBox("iinf", 0, 0, iinfBody.Bytes())

	var dimgBody bytes.Buffer
	_ = binary.Write(&dimgBody, binary.BigEndian, uint16(1))
	_ = binary.Write(&dimgBody, binary.BigEndian, uint16(tileCount))
	for i := range tileCount {
		_ = binary.Write(&dimgBody, binary.BigEndian, uint16(2+i))
	}
	iref := fullBox("iref", 0, 0, box("dimg", dimgBody.Bytes()))

	ispeBox := func(w, h uint32) []byte {
		var b [8]byte
		binary.BigEndian.PutUint32(b[0:4], w)
		binary.BigEndian.PutUint32(b[4:8], h)
		return fullBox("ispe", 0, 0, b[:])
	}
	pixi := fullBox("pixi", 0, 0, []byte{3, 8, 8, 8})
	var ipcoBody bytes.Buffer
	ipcoBody.Write(ispeBox(width, height))
	ipcoBody.Write(ispeBox(uint32(tileSide), uint32(tileSide)))
	ipcoBody.Write(box("av1C", av1C))
	ipcoBody.Write(pixi)
	ipco := box("ipco", ipcoBody.Bytes())

	var ipmaBody bytes.Buffer
	_ = binary.Write(&ipmaBody, binary.BigEndian, uint32(1+tileCount))
	_ = binary.Write(&ipmaBody, binary.BigEndian, uint16(1))
	ipmaBody.Write([]byte{2, 0x01, 0x04})
	for i := range tileCount {
		_ = binary.Write(&ipmaBody, binary.BigEndian, uint16(2+i))
		ipmaBody.Write([]byte{3, 0x02, 0x83, 0x04})
	}
	ipma := fullBox("ipma", 0, 0, ipmaBody.Bytes())
	iprp := box("iprp", append(ipco, ipma...))

	var gridDesc [12]byte
	gridDesc[0] = 0
	gridDesc[1] = 1
	gridDesc[2] = byte(rows - 1)
	gridDesc[3] = byte(cols - 1)
	binary.BigEndian.PutUint32(gridDesc[4:8], width)
	binary.BigEndian.PutUint32(gridDesc[8:12], height)

	buildMeta := func(mdatDataOffset uint32) []byte {
		var ilocBody bytes.Buffer
		ilocBody.Write([]byte{0x44, 0x00})
		_ = binary.Write(&ilocBody, binary.BigEndian, uint16(1+tileCount))
		writeLoc := func(id uint16, off, length uint32) {
			_ = binary.Write(&ilocBody, binary.BigEndian, id)
			_ = binary.Write(&ilocBody, binary.BigEndian, uint16(0))
			_ = binary.Write(&ilocBody, binary.BigEndian, uint16(1))
			_ = binary.Write(&ilocBody, binary.BigEndian, off)
			_ = binary.Write(&ilocBody, binary.BigEndian, length)
		}
		writeLoc(1, mdatDataOffset, uint32(len(gridDesc)))
		for i := range tileCount {
			writeLoc(uint16(2+i), mdatDataOffset+uint32(len(gridDesc)), uint32(len(mdat)))
		}
		iloc := fullBox("iloc", 0, 0, ilocBody.Bytes())
		var metaBody bytes.Buffer
		metaBody.Write(hdlr)
		metaBody.Write(pitm)
		metaBody.Write(iloc)
		metaBody.Write(iinf)
		metaBody.Write(iref)
		metaBody.Write(iprp)
		return fullBox("meta", 0, 0, metaBody.Bytes())
	}

	metaLen := len(buildMeta(0))
	mdatDataOffset := uint32(len(ftyp) + metaLen + 8)
	meta := buildMeta(mdatDataOffset)
	require.Equal(t, metaLen, len(meta))
	mdatBox := box("mdat", append(gridDesc[:], mdat...))

	var file bytes.Buffer
	file.Write(ftyp)
	file.Write(meta)
	file.Write(mdatBox)
	return file.Bytes()
}

func extractISOBMFFBox(t *testing.T, data []byte, target string) []byte {
	t.Helper()
	var walk func(buf []byte) []byte
	walk = func(buf []byte) []byte {
		for pos := 0; pos < len(buf); {
			kind, body, next, ok := readISOBMFFBox(buf, pos)
			if !ok {
				break
			}
			if kind == target {
				return body
			}
			switch kind {
			case "meta":
				if len(body) >= 4 {
					if found := walk(body[4:]); found != nil {
						return found
					}
				}
			case "iprp", "ipco":
				if found := walk(body); found != nil {
					return found
				}
			}
			pos = next
		}
		return nil
	}
	found := walk(data)
	require.NotNil(t, found, "box %q not found", target)
	return found
}

func TestInspect64MegapixelHardFormatsSucceedUnderLimits(t *testing.T) {
	t.Run("64mp-8bit-png", func(t *testing.T) {
		content := makeStreamPNG(t, 8000, 8000)
		require.EqualValues(t, PoolTotalUnits, imageUnits(content))
		runtime.GC()
		var before, after runtime.MemStats
		runtime.ReadMemStats(&before)

		res, err := Inspect(t.Context(), UserCaller("max-png"), content, InspectOptions{
			DeclaredMIME: "image/png",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		runtime.ReadMemStats(&after)
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
		require.Less(t, after.TotalAlloc-before.TotalAlloc, uint64(16<<20))
	})

	t.Run("64mp-progressive-444-jpeg", func(t *testing.T) {
		// Verify small fixture first so a syntax mistake cannot disguise itself.
		smallProg := makeProgressive444JPEG(t, 16, 16)
		require.True(t, isProgressiveJPEG(smallProg))
		smallRes, err := Inspect(t.Context(), UserCaller("prog-small"), smallProg, InspectOptions{DeclaredMIME: "image/jpeg"})
		require.NoError(t, err)
		require.Equal(t, 16, smallRes.Width)

		data := makeProgressive444JPEG(t, 8000, 8000)
		require.EqualValues(t, PoolTotalUnits, imageUnits(data))
		res, err := Inspect(t.Context(), UserCaller("max-prog-jpeg"), data, InspectOptions{
			DeclaredMIME: "image/jpeg",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
	})

	t.Run("64mp-16bit-interlaced-png", func(t *testing.T) {
		data := makeInterlaced16BitPNG(t, 8000, 8000)
		require.EqualValues(t, PoolTotalUnits, imageUnits(data))
		res, err := Inspect(t.Context(), UserCaller("max-png16"), data, InspectOptions{
			DeclaredMIME: "image/png",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
	})

	t.Run("64mp-avif", func(t *testing.T) {
		data := makeGridAVIF(t, 1000, 8, 8)
		require.EqualValues(t, PoolTotalUnits, imageUnits(data))
		res, err := Inspect(t.Context(), UserCaller("max-avif"), data, InspectOptions{
			DeclaredMIME: "image/avif",
			AutoOrient:   true,
			Thumbnails:   true,
		})
		require.NoError(t, err)
		require.Equal(t, 8000, res.Width)
		require.Equal(t, 8000, res.Height)
		require.Len(t, res.Thumbnails, 2)
	})

	t.Run("concurrent-48mp-avif-serialize-under-budget", func(t *testing.T) {
		data := makeGridAVIF(t, 1000, 8, 6)
		require.EqualValues(t, PoolTotalUnits, imageUnits(data))
		runner := newWorkerRunner(PoolTotalUnits, 2, 8)
		runner.waitTimeout = 60 * time.Second
		var wg sync.WaitGroup
		errs := make(chan error, 2)
		for i := range 2 {
			caller := UserCaller("avif-48mp-" + string(rune('a'+i)))
			wg.Go(func() {
				res, err := runner.inspect(t.Context(), caller, data, InspectOptions{
					DeclaredMIME: "image/avif",
					AutoOrient:   true,
					Thumbnails:   true,
				})
				if err != nil {
					errs <- err
					return
				}
				if res.Width != 8000 || res.Height != 6000 {
					errs <- ErrDimensions
				}
			})
		}
		wg.Wait()
		close(errs)
		for err := range errs {
			require.NoError(t, err)
		}
		require.EqualValues(t, 1, runner.stats().PeakChildren,
			"48MP AVIFs must run one at a time so total memory stays under the 2 GiB pool cap")
	})
}
