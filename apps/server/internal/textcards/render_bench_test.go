package textcards

import (
	"context"
	"image"
	"strings"
	"testing"
)

func BenchmarkRenderSingleCard(b *testing.B) {
	body := strings.Repeat("Shipping the new renderer today. It is faster, sharper and works headless. ", 4)
	style := Style{Appearance: "light", Rounded: true, Shadow: true}
	identity := Identity{Name: "OpenPost", Handle: "openpost"}
	if _, err := Render(context.Background(), body, "", style, identity, nil, 0); err != nil {
		b.Fatal(err)
	}
	b.ReportAllocs()
	for b.Loop() {
		if _, err := Render(context.Background(), body, "", style, identity, nil, 0); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkRenderCarousel(b *testing.B) {
	body := strings.Repeat("Shipping the new renderer today. It is faster, sharper and works headless.\n", 25)
	style := Style{Appearance: "dark", Rounded: true, Shadow: true}
	identity := Identity{Name: "OpenPost", Handle: "openpost"}
	b.ReportAllocs()
	for b.Loop() {
		images, err := Render(context.Background(), body, "", style, identity, nil, 0)
		if err != nil {
			b.Fatal(err)
		}
		if len(images) < 2 {
			b.Fatalf("expected a carousel, got %d page", len(images))
		}
	}
}

func BenchmarkDefaultPhotoCarousel(b *testing.B) {
	body := strings.Repeat("Shipping the new renderer today. It is faster, sharper and works headless.\n", 25)
	photo := image.NewRGBA(image.Rect(0, 0, 1024, 1024))
	for i := 0; i < len(photo.Pix); i += 4 {
		photo.Pix[i] = byte(i / 4)
		photo.Pix[i+1] = byte(i / photo.Stride)
		photo.Pix[i+3] = 255
	}
	b.ReportAllocs()
	for b.Loop() {
		if _, err := Render(b.Context(), body, "instagram.feed", DefaultStyle, Identity{Name: "OpenPost", Handle: "openpost"}, photo, 0); err != nil {
			b.Fatal(err)
		}
	}
}

func BenchmarkLayout(b *testing.B) {
	for name, body := range map[string]string{
		"Short":     "A new release.",
		"Paragraph": strings.Repeat("Shipping the new renderer today. It is faster, sharper and works headless. ", 25),
		"Carousel":  strings.Repeat("Shipping the new renderer today. It is faster, sharper and works headless.\n", 25),
		"Mixed":     strings.Repeat("Update 🚀 مرحبا بالعالم 日本語の投稿 Olá, café!\n", 10),
	} {
		b.Run(name, func(b *testing.B) {
			b.ReportAllocs()
			for b.Loop() {
				if _, err := Layout(body, "instagram.feed"); err != nil {
					b.Fatal(err)
				}
			}
		})
	}
}
