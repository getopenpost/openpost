package mediastore

import (
	"bytes"
	"context"
	"io"
	"io/fs"
	"net/http"
	"os"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/google/uuid"
	"github.com/stretchr/testify/require"
)

func TestS3CompatibleStorageIntegration(t *testing.T) {
	endpoint := os.Getenv("OPENPOST_TEST_S3_ENDPOINT")
	if endpoint == "" {
		t.Skip("OPENPOST_TEST_S3_ENDPOINT is not configured")
	}

	region := os.Getenv("OPENPOST_TEST_S3_REGION")
	if region == "" {
		region = "us-east-1"
	}
	accessKeyID := os.Getenv("OPENPOST_TEST_S3_ACCESS_KEY_ID")
	secretAccessKey := os.Getenv("OPENPOST_TEST_S3_SECRET_ACCESS_KEY")
	bucket := os.Getenv("OPENPOST_TEST_S3_BUCKET")
	require.NotEmpty(t, accessKeyID)
	require.NotEmpty(t, secretAccessKey)
	require.NotEmpty(t, bucket)

	awsConfig := aws.Config{
		Region:      region,
		Credentials: credentials.NewStaticCredentialsProvider(accessKeyID, secretAccessKey, ""),
		HTTPClient:  s3HTTPClient(),
	}
	client := s3.NewFromConfig(awsConfig, func(options *s3.Options) {
		options.BaseEndpoint = aws.String(endpoint)
		options.UsePathStyle = true
	})
	_, err := client.CreateBucket(t.Context(), &s3.CreateBucketInput{Bucket: aws.String(bucket)})
	require.NoError(t, err)
	t.Cleanup(func() {
		cleanupCtx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		_, _ = client.DeleteBucket(cleanupCtx, &s3.DeleteBucketInput{Bucket: aws.String(bucket)})
	})

	storage, err := NewS3Storage(t.Context(), S3Config{
		Endpoint:        endpoint,
		Region:          region,
		Bucket:          bucket,
		AccessKeyID:     accessKeyID,
		SecretAccessKey: secretAccessKey,
		ForcePathStyle:  true,
	})
	require.NoError(t, err, "startup must prove write, read, and delete access to the configured bucket")

	const smallKey = "integration/small.txt"
	const smallContent = "representative object content"
	_, err = storage.SaveWithContentType(t.Context(), smallKey, bytes.NewBufferString(smallContent), "text/plain")
	require.NoError(t, err)
	reader, err := storage.Open(t.Context(), smallKey)
	require.NoError(t, err)
	stored, err := io.ReadAll(reader)
	require.NoError(t, err)
	require.NoError(t, reader.Close())
	require.Equal(t, smallContent, string(stored))

	rangeReader, err := storage.OpenRange(t.Context(), smallKey, 15)
	require.NoError(t, err)
	ranged, err := io.ReadAll(rangeReader)
	require.NoError(t, err)
	require.NoError(t, rangeReader.Close())
	require.Equal(t, "object content", string(ranged))

	requireReplayLeavesSealedUpload(t, storage)

	const largeKey = "integration/multipart.bin"
	largeContent := bytes.Repeat([]byte("m"), s3MultipartPartSize+17)
	_, err = storage.Save(t.Context(), largeKey, bytes.NewReader(largeContent))
	require.NoError(t, err)
	largeTail, err := storage.OpenRange(t.Context(), largeKey, s3MultipartPartSize)
	require.NoError(t, err)
	tail, err := io.ReadAll(largeTail)
	require.NoError(t, err)
	require.NoError(t, largeTail.Close())
	require.Equal(t, bytes.Repeat([]byte("m"), 17), tail)

	const partsKey = "integration/direct-multipart.bin"
	layout := MultipartLayout{Size: MultipartMinPartSize + 3, PartSize: MultipartMinPartSize}
	partsContent := bytes.Repeat([]byte("p"), int(layout.Size))
	uploadID, err := storage.CreateMultipartUpload(t.Context(), SealedKey{name: partsKey}, "application/octet-stream")
	require.NoError(t, err)
	for partNumber := int32(1); partNumber <= int32(layout.PartCount()); partNumber++ {
		length, _ := layout.PartLength(partNumber)
		start := int64(partNumber-1) * layout.PartSize
		part, err := storage.PresignUploadPart(t.Context(), PresignUploadPartInput{
			Key: partsKey, UploadID: uploadID, PartNumber: partNumber, Size: length, ExpiresIn: time.Minute,
		})
		require.NoError(t, err)
		request, err := http.NewRequestWithContext(t.Context(), part.Method, part.URL, bytes.NewReader(partsContent[start:start+length]))
		require.NoError(t, err)
		response, err := (&http.Client{Timeout: 10 * time.Second}).Do(request)
		require.NoError(t, err)
		require.NoError(t, response.Body.Close())
		require.Less(t, response.StatusCode, http.StatusMultipleChoices)
	}
	lastPart, err := storage.PresignUploadPart(t.Context(), PresignUploadPartInput{
		Key: partsKey, UploadID: uploadID, PartNumber: 2, Size: 3, ExpiresIn: time.Minute,
	})
	require.NoError(t, err)
	require.NoError(t, storage.CompleteMultipartUpload(t.Context(), partsKey, uploadID, layout))
	require.GreaterOrEqual(t, putSigned(t, lastPart, []byte("xxx")), http.StatusBadRequest, "a part URL ends with its upload")
	partsTail, err := storage.OpenRange(t.Context(), partsKey, MultipartMinPartSize)
	require.NoError(t, err)
	tail, err = io.ReadAll(partsTail)
	require.NoError(t, err)
	require.NoError(t, partsTail.Close())
	require.Equal(t, []byte("ppp"), tail)
	abandonedID, err := storage.CreateMultipartUpload(t.Context(), SealedKey{name: partsKey + ".abandoned"}, "")
	require.NoError(t, err)
	require.NoError(t, storage.AbortMultipartUpload(t.Context(), partsKey+".abandoned", abandonedID))

	for _, key := range []string{smallKey, largeKey, partsKey} {
		require.NoError(t, storage.Delete(t.Context(), key))
	}
	_, err = storage.Open(t.Context(), smallKey)
	require.Error(t, err)
}

func putSigned(t *testing.T, session *DirectUploadSession, body []byte) int {
	t.Helper()
	request, err := http.NewRequestWithContext(t.Context(), session.Method, session.URL, bytes.NewReader(body))
	require.NoError(t, err)
	for name, value := range session.Headers {
		request.Header.Set(name, value)
	}
	response, err := (&http.Client{Timeout: 10 * time.Second}).Do(request)
	require.NoError(t, err)
	_, err = io.Copy(io.Discard, response.Body)
	require.NoError(t, err)
	require.NoError(t, response.Body.Close())
	return response.StatusCode
}

func requireReplayLeavesSealedUpload(t *testing.T, storage *S3Storage) {
	t.Helper()
	read := func(key string) string {
		reader, err := storage.Open(t.Context(), key)
		require.NoError(t, err)
		defer reader.Close()
		stored, err := io.ReadAll(reader)
		require.NoError(t, err)
		return string(stored)
	}
	const original, replacement = "presigned upload", "replaced upload!"
	incoming, sealed := NewIncomingKey(uuid.New(), "clip é+1.txt"), NewSealedKey("clip.txt")
	require.ErrorIs(t, storage.SealUpload(t.Context(), incoming, sealed, 1), fs.ErrNotExist)
	session, err := storage.CreateDirectUploadSession(t.Context(), DirectUploadInput{
		Key: incoming, ContentType: "text/plain", Size: int64(len(original)), ExpiresIn: time.Minute,
	})
	require.NoError(t, err)
	require.Less(t, putSigned(t, session, []byte(original)), http.StatusMultipleChoices)

	var size *UploadSizeError
	require.ErrorAs(t, storage.SealUpload(t.Context(), incoming, sealed, 1), &size)
	require.Equal(t, int64(len(original)), size.Stored)
	require.NoError(t, storage.SealUpload(t.Context(), incoming, sealed, int64(len(original))))

	require.Less(t, putSigned(t, session, []byte(replacement)), http.StatusMultipleChoices, "the signed URL still works")
	require.Equal(t, replacement, read(incoming.String()))
	require.Equal(t, original, read(sealed.String()))
	require.NoError(t, storage.Delete(t.Context(), incoming.String()))
	require.NoError(t, storage.Delete(t.Context(), sealed.String()))
}
