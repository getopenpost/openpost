package mediastore

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
	"github.com/aws/smithy-go"
	"github.com/openpost/backend/internal/netguard"
)

const listPartsPageSize = 1000

func (s *S3Storage) CreateMultipartUpload(ctx context.Context, key SealedKey, contentType string) (string, error) {
	if s.directMultipart == nil || s.presignClient == nil {
		return "", fmt.Errorf("direct multipart uploads are not configured")
	}
	if key.name == "" {
		return "", errors.New("multipart uploads need a sealed object key")
	}
	input := &s3.CreateMultipartUploadInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(key.name),
	}
	if contentType != "" {
		input.ContentType = aws.String(contentType)
	}
	callCtx, cancel := s.callContext(ctx)
	defer cancel()
	created, err := s.directMultipart.CreateMultipartUpload(callCtx, input)
	if err != nil {
		return "", netguard.SanitizeError(err)
	}
	uploadID := aws.ToString(created.UploadId)
	if uploadID == "" {
		return "", fmt.Errorf("S3 multipart upload did not return an upload ID")
	}
	return uploadID, nil
}

// PresignUploadPart signs one part with its exact length, so storage rejects
// a body of any other size.
func (s *S3Storage) PresignUploadPart(ctx context.Context, input PresignUploadPartInput) (*DirectUploadSession, error) {
	if s.presignClient == nil {
		return nil, fmt.Errorf("direct upload presigner is not configured")
	}
	if input.UploadID == "" || input.PartNumber < 1 || input.PartNumber > MultipartMaxParts || input.Size <= 0 {
		return nil, fmt.Errorf("invalid multipart upload part")
	}
	expiresIn := input.ExpiresIn
	if expiresIn <= 0 {
		expiresIn = 15 * time.Minute
	}
	key := cleanObjectKey(input.Key)
	presigned, err := s.presignClient.PresignUploadPart(ctx, &s3.UploadPartInput{
		Bucket:        aws.String(s.bucket),
		Key:           aws.String(key),
		UploadId:      aws.String(input.UploadID),
		PartNumber:    aws.Int32(input.PartNumber),
		ContentLength: aws.Int64(input.Size),
	}, func(options *s3.PresignOptions) {
		options.Expires = expiresIn
	})
	if err != nil {
		return nil, netguard.SanitizeError(err)
	}
	return &DirectUploadSession{
		Method:    presigned.Method,
		URL:       presigned.URL,
		Headers:   directUploadHeaders(presigned.SignedHeader),
		Key:       key,
		ExpiresAt: time.Now().UTC().Add(expiresIn),
	}, nil
}

// CompleteMultipartUpload completes the upload from the parts storage lists,
// after checking that they match the layout exactly.
func (s *S3Storage) CompleteMultipartUpload(ctx context.Context, key, uploadID string, layout MultipartLayout) error {
	if s.directMultipart == nil {
		return fmt.Errorf("direct multipart uploads are not configured")
	}
	key = cleanObjectKey(key)
	parts, err := s.listUploadedParts(ctx, key, uploadID, layout.PartCount())
	if err != nil {
		return err
	}
	if len(parts) != layout.PartCount() {
		return fmt.Errorf("%w: %d of %d parts uploaded", ErrMultipartUploadIncomplete, len(parts), layout.PartCount())
	}
	completed := make([]s3types.CompletedPart, 0, len(parts))
	for index, part := range parts {
		partNumber := aws.ToInt32(part.PartNumber)
		expected, _ := layout.PartLength(int32(index + 1))
		if partNumber != int32(index+1) || aws.ToInt64(part.Size) != expected {
			return fmt.Errorf("%w: part %d has %d bytes", ErrMultipartUploadIncomplete, partNumber, aws.ToInt64(part.Size))
		}
		completed = append(completed, s3types.CompletedPart{ETag: part.ETag, PartNumber: part.PartNumber})
	}
	callCtx, cancel := s.callContext(ctx)
	defer cancel()
	_, err = s.directMultipart.CompleteMultipartUpload(callCtx, &s3.CompleteMultipartUploadInput{
		Bucket:          aws.String(s.bucket),
		Key:             aws.String(key),
		UploadId:        aws.String(uploadID),
		MultipartUpload: &s3types.CompletedMultipartUpload{Parts: completed},
	})
	return multipartUploadError(err)
}

func (s *S3Storage) listUploadedParts(ctx context.Context, key, uploadID string, expectedParts int) ([]s3types.Part, error) {
	var parts []s3types.Part
	var marker *string
	for {
		callCtx, cancel := s.callContext(ctx)
		page, err := s.directMultipart.ListParts(callCtx, &s3.ListPartsInput{
			Bucket:           aws.String(s.bucket),
			Key:              aws.String(key),
			UploadId:         aws.String(uploadID),
			MaxParts:         aws.Int32(listPartsPageSize),
			PartNumberMarker: marker,
		})
		cancel()
		if err != nil {
			return nil, multipartUploadError(err)
		}
		parts = append(parts, page.Parts...)
		if len(parts) > expectedParts {
			return nil, fmt.Errorf("%w: storage lists more than %d parts", ErrMultipartUploadIncomplete, expectedParts)
		}
		next := aws.ToString(page.NextPartNumberMarker)
		if !aws.ToBool(page.IsTruncated) || next == "" || next == aws.ToString(marker) {
			break
		}
		marker = aws.String(next)
	}
	slices.SortFunc(parts, func(a, b s3types.Part) int {
		return int(aws.ToInt32(a.PartNumber) - aws.ToInt32(b.PartNumber))
	})
	return parts, nil
}

// AbortMultipartUpload releases stored parts. An unknown upload is already
// released, so abort is idempotent.
func (s *S3Storage) AbortMultipartUpload(ctx context.Context, key, uploadID string) error {
	if s.directMultipart == nil {
		return fmt.Errorf("direct multipart uploads are not configured")
	}
	callCtx, cancel := s.callContext(ctx)
	defer cancel()
	_, err := s.directMultipart.AbortMultipartUpload(callCtx, &s3.AbortMultipartUploadInput{
		Bucket:   aws.String(s.bucket),
		Key:      aws.String(cleanObjectKey(key)),
		UploadId: aws.String(uploadID),
	})
	if err = multipartUploadError(err); errors.Is(err, ErrMultipartUploadNotFound) {
		return nil
	}
	return err
}

func multipartUploadError(err error) error {
	if err == nil {
		return nil
	}
	var noSuchUpload *s3types.NoSuchUpload
	var apiErr smithy.APIError
	if errors.As(err, &noSuchUpload) || (errors.As(err, &apiErr) && apiErr.ErrorCode() == "NoSuchUpload") {
		return fmt.Errorf("%w: %w", ErrMultipartUploadNotFound, netguard.SanitizeError(err))
	}
	return netguard.SanitizeError(err)
}
