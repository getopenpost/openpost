package memes

import (
	"bytes"
	"fmt"
	"image"
	"image/gif"
	"io/fs"

	"github.com/disintegration/imaging"
)

// This file decodes ONLY artwork embedded in the binary via builtinCatalogFS
// (p.files). Untrusted user overlays are decoded in the isolated imageprepare
// worker in local_render.go.

func (p *BuiltinProvider) loadDecodedAsset(assetPath string) (image.Image, error) {
	if cached, ok := p.decodedAssets.Load(assetPath); ok {
		return cached.(image.Image), nil
	}
	data, err := fs.ReadFile(p.files, assetPath)
	if err != nil {
		return nil, err
	}
	decoded, err := imaging.Decode(bytes.NewReader(data), imaging.AutoOrientation(true))
	if err != nil {
		return nil, err
	}
	actual, _ := p.decodedAssets.LoadOrStore(assetPath, decoded)
	return actual.(image.Image), nil
}

func (p *BuiltinProvider) decodeBuiltinGIFAsset(assetPath string) (*gif.GIF, error) {
	data, err := fs.ReadFile(p.files, assetPath)
	if err != nil {
		return nil, err
	}
	source, err := gif.DecodeAll(bytes.NewReader(data))
	if err != nil {
		return nil, fmt.Errorf("decode animated meme template: %w", err)
	}
	return source, nil
}
