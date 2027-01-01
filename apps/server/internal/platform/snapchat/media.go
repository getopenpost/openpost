// Package snapchat prepares one encrypted image for Snap's Public Profile API.
package snapchat

import (
	"bytes"
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"errors"
	"image/jpeg"
	"io"
	"mime/multipart"

	"github.com/openpost/backend/internal/bounded"
	"github.com/openpost/backend/internal/providerlimits"
)

type Image struct {
	Key        []byte
	IV         []byte
	ciphertext []byte
}

// EncryptJPEG follows Snap's AES-256-CBC and PKCS#7 OpenSSL format. The file
// stays below the single-part limit even after padding.
func EncryptJPEG(reader io.Reader, size int64) (Image, error) {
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
	cfg, err := jpeg.DecodeConfig(bytes.NewReader(data))
	if err != nil || !providerlimits.SnapchatStoryDimensions(cfg.Width, cfg.Height) || int64(cfg.Width)*int64(cfg.Height) > 64_000_000 {
		return Image{}, errors.New("use a 9:16 JPEG for Snapchat Stories")
	}
	if _, err := jpeg.Decode(bytes.NewReader(data)); err != nil {
		return Image{}, errors.New("invalid Snapchat JPEG")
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
