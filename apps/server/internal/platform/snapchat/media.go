// Package snapchat prepares one encrypted image for Snap's Public Profile API.
package snapchat

import (
	"bytes"
	"context"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"mime/multipart"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/imageprepare"
	"github.com/openpost/backend/internal/providerlimits"
)

type Image struct {
	Key        []byte
	IV         []byte
	ciphertext []byte
}

// EncryptJPEG follows Snap's AES-256-CBC and PKCS#7 OpenSSL format. The file
// stays below the single-part limit even after padding.
func EncryptJPEG(ctx context.Context, caller imageprepare.Caller, reader io.Reader, size int64) (Image, error) {
	if reader == nil || size <= 0 || size > providerlimits.SnapchatStoryMaxBytes {
		return Image{}, errors.New("use a JPEG of 8 MiB or less for Snapchat")
	}
	data, err := bounded.Prefix(reader, size+1)
	if err != nil {
		return Image{}, err
	}
	if int64(len(data)) != size {
		return Image{}, errors.New("unexpected Snapchat image size")
	}
	info, err := imageprepare.Inspect(ctx, caller, data, imageprepare.InspectOptions{
		DeclaredMIME:   "image/jpeg",
		AllowedFormats: []string{"jpeg"},
		MaxPixels:      64_000_000,
	})
	if err != nil {
		switch {
		case imageprepare.IsTemporary(err):
			return Image{}, fmt.Errorf("prepare Snapchat JPEG: %w", err)
		case errors.Is(err, imageprepare.ErrBadHeader), errors.Is(err, imageprepare.ErrFormat), errors.Is(err, imageprepare.ErrDimensions):
			return Image{}, errors.New("use a 9:16 JPEG for Snapchat Stories")
		default:
			return Image{}, errors.New("invalid Snapchat JPEG")
		}
	}
	if !providerlimits.SnapchatStoryDimensions(info.RawWidth, info.RawHeight) {
		return Image{}, errors.New("use a 9:16 JPEG for Snapchat Stories")
	}
	key, iv := make([]byte, 32), make([]byte, aes.BlockSize)
	rand.Read(key)
	rand.Read(iv)
	block, err := aes.NewCipher(key)
	if err != nil {
		return Image{}, err
	}
	padding := aes.BlockSize - len(data)%aes.BlockSize
	data = append(data, bytes.Repeat([]byte{byte(padding)}, padding)...)
	cipher.NewCBCEncrypter(block, iv).CryptBlocks(data, data)
	return Image{Key: key, IV: iv, ciphertext: data}, nil
}

// Multipart builds an ADD with exactly one file, or a file-free FINALIZE,
// streaming the ciphertext directly without copying it into a second buffer.
func (image Image) Multipart(finalize bool) (io.Reader, string, error) {
	var envelope bytes.Buffer
	writer := multipart.NewWriter(&envelope)
	action := "ADD"
	if finalize {
		action = "FINALIZE"
	}
	if err := writer.WriteField("action", action); err != nil {
		return nil, "", err
	}
	split := -1
	if !finalize {
		if err := writer.WriteField("part_number", "1"); err != nil {
			return nil, "", err
		}
		if _, err := writer.CreateFormFile("file", "story.enc.jpg"); err != nil {
			return nil, "", err
		}
		split = envelope.Len()
	}
	if err := writer.Close(); err != nil {
		return nil, "", err
	}
	data := envelope.Bytes()
	if split < 0 {
		return bytes.NewReader(data), writer.FormDataContentType(), nil
	}
	body := io.MultiReader(bytes.NewReader(data[:split]), bytes.NewReader(image.ciphertext), bytes.NewReader(data[split:]))
	return body, writer.FormDataContentType(), nil
}
