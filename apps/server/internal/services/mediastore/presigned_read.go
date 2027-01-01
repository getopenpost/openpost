package mediastore

import (
	"context"
	"fmt"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	v4 "github.com/aws/aws-sdk-go-v2/aws/signer/v4"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/openpost/backend/internal/netguard"
)

const (
	// Read URLs are signed at the start of a fixed window, so repeated views
	// within it get the same URL and reuse the browser cache. A URL stays valid
	// for at least PresignedReadLifetime minus PresignedReadWindow.
	PresignedReadWindow   = 5 * time.Minute
	PresignedReadLifetime = 30 * time.Minute
)

// PresignedReadInput names an object and the response headers the store must
// answer with. Stores that ignore an override still serve the object's own
// stored metadata, so callers only redirect content that is safe either way.
type PresignedReadInput struct {
	Key         string
	ContentType string
}

// PresignedReadStorage issues short-lived URLs that let a client read an
// object directly from the store, after the server has authorized the read.
type PresignedReadStorage interface {
	PresignRead(context.Context, PresignedReadInput) (string, error)
}

func newS3ReadPresignClient(client *s3.Client, now func() time.Time) *s3.PresignClient {
	return s3.NewPresignClient(client, func(options *s3.PresignOptions) {
		options.Presigner = windowedPresigner{signer: v4.NewSigner(), now: now}
	})
}

// windowedPresigner replaces the SDK's current signing time with the start of
// the current window. X-Amz-Expires counts from that time.
type windowedPresigner struct {
	signer *v4.Signer
	now    func() time.Time
}

func (p windowedPresigner) PresignHTTP(
	ctx context.Context, credentials aws.Credentials, r *http.Request,
	payloadHash string, service string, region string, _ time.Time,
	optFns ...func(*v4.SignerOptions),
) (string, http.Header, error) {
	signingTime := presignedReadWindowStart(p.now())
	return p.signer.PresignHTTP(ctx, credentials, r, payloadHash, service, region, signingTime, optFns...)
}

func presignedReadWindowStart(now time.Time) time.Time {
	return now.UTC().Truncate(PresignedReadWindow)
}

func (s *S3Storage) presignedReadNow() time.Time {
	if s.readPresignNow != nil {
		return s.readPresignNow()
	}
	return time.Now()
}

var presignedReadCacheControl = "private, max-age=" + strconv.FormatInt(int64(PresignedReadWindow/time.Second), 10)

// PresignRead signs a GET that expires PresignedReadLifetime after the current
// window started.
func (s *S3Storage) PresignRead(ctx context.Context, input PresignedReadInput) (string, error) {
	if s.readPresignClient == nil {
		return "", fmt.Errorf("media read presigner is not configured")
	}
	key := cleanObjectKey(input.Key)
	if key == "" {
		return "", fmt.Errorf("media read presign needs an object key")
	}
	get := &s3.GetObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key),
		// Every parameter is signed, so the cache directive must be constant for
		// the URL to stay stable. A window's URL is only reissued in that window.
		ResponseCacheControl: aws.String(presignedReadCacheControl),
	}
	if contentType := strings.TrimSpace(input.ContentType); contentType != "" {
		get.ResponseContentType = aws.String(contentType)
	}
	presigned, err := s.readPresignClient.PresignGetObject(ctx, get, func(options *s3.PresignOptions) {
		options.Expires = PresignedReadLifetime
	})
	if err != nil {
		return "", netguard.SanitizeError(err)
	}
	return presigned.URL, nil
}
