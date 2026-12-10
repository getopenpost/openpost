package mediastore

import (
	"net/url"
	"testing"
	"time"

	"github.com/aws/aws-sdk-go-v2/aws"
	"github.com/aws/aws-sdk-go-v2/credentials"
	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/stretchr/testify/require"
)

func TestPresignedReadsAreShortLivedAndStableWithinAWindow(t *testing.T) {
	t.Parallel()
	client := s3.New(s3.Options{
		Region:       "auto",
		BaseEndpoint: aws.String("https://account.r2.cloudflarestorage.com"),
		Credentials:  credentials.NewStaticCredentialsProvider("access-key", "secret-key", ""),
		UsePathStyle: true,
	})
	now := time.Date(2026, 12, 10, 12, 1, 30, 0, time.UTC)
	storage := newS3StorageWithClients(client, nil, S3Config{Bucket: "openpost"})
	storage.readPresignNow = func() time.Time { return now }
	storage.readPresignClient = newS3ReadPresignClient(client, storage.presignedReadNow)

	read := func() *url.URL {
		raw, err := storage.PresignRead(t.Context(), PresignedReadInput{Key: "/media/clip.mp4", ContentType: "video/mp4"})
		require.NoError(t, err)
		parsed, err := url.Parse(raw)
		require.NoError(t, err)
		return parsed
	}

	first := read()
	require.Equal(t, "account.r2.cloudflarestorage.com", first.Host)
	require.Equal(t, "/openpost/media/clip.mp4", first.Path)
	query := first.Query()
	require.Equal(t, "video/mp4", query.Get("response-content-type"))
	require.Equal(t, "private, max-age=300", query.Get("response-cache-control"))
	require.Equal(t, "1800", query.Get("X-Amz-Expires"))
	require.Equal(t, "20261210T120000Z", query.Get("X-Amz-Date"))
	require.NotEmpty(t, query.Get("X-Amz-Signature"))

	now = now.Add(3 * time.Minute)
	require.Equal(t, first.String(), read().String(), "views in one window reuse the browser cache")

	now = now.Add(time.Minute)
	next := read()
	require.NotEqual(t, first.String(), next.String())
	require.Equal(t, "20261210T120500Z", next.Query().Get("X-Amz-Date"))
}
