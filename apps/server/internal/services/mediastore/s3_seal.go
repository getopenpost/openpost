package mediastore

import (
	"context"
	"errors"
	"fmt"
	"io/fs"
	"net/url"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	s3types "github.com/aws/aws-sdk-go-v2/service/s3/types"
)

// A store can answer a large copy only once it is done, so a copy gets its own
// deadline instead of the transport's response-header timeout.
const s3CopyTimeout = 15 * time.Minute

// SealUpload copies an incoming object inside the bucket. The size check and
// the copy name the same ETag, so a write between them fails the copy instead
// of slipping in.
func (s *S3Storage) SealUpload(ctx context.Context, incoming IncomingKey, sealed SealedKey, size int64) error {
	if incoming.name == "" || sealed.name == "" {
		return errors.New("sealing an upload needs both object keys")
	}
	headCtx, cancelHead := s.callContext(ctx)
	defer cancelHead()
	head, err := s.client.HeadObject(headCtx, &s3.HeadObjectInput{
		Bucket: aws.String(s.bucket),
		Key:    aws.String(incoming.name),
	})
	if err != nil {
		var notFound *s3types.NotFound
		if errors.As(err, &notFound) {
			return fmt.Errorf("uploaded object %q: %w", incoming.name, fs.ErrNotExist)
		}
		return err
	}
	if stored := aws.ToInt64(head.ContentLength); stored != size {
		return &UploadSizeError{Stored: stored}
	}
	copyCtx, cancelCopy := context.WithTimeout(ctx, s3CopyTimeout)
	defer cancelCopy()
	_, err = s.client.CopyObject(copyCtx, &s3.CopyObjectInput{
		Bucket:            aws.String(s.bucket),
		Key:               aws.String(sealed.name),
		CopySource:        aws.String(url.PathEscape(s.bucket) + "/" + url.PathEscape(incoming.name)),
		CopySourceIfMatch: head.ETag,
	}, func(options *s3.Options) {
		options.HTTPClient = s3CopyHTTPClient
	})
	return err
}
