package mediastore

import (
	"context"
	"errors"
	"net"
	"net/http"
	"slices"

	"github.com/aws/aws-sdk-go-v2/service/s3"
	"github.com/aws/smithy-go"
	"github.com/aws/smithy-go/middleware"
	smithyhttp "github.com/aws/smithy-go/transport/http"
)

// bucketRefusals say that the bucket or the credentials are at fault, whatever
// object was asked for.
var bucketRefusals = []string{
	"InvalidAccessKeyId", "SignatureDoesNotMatch", "NoSuchBucket", "ExpiredToken", "InvalidToken",
	"AccountProblem", "AllAccessDisabled", "Unauthorized",
}

// watchBucket calls refused when the bucket turns this server away or cannot be
// reached, after the client gave up retrying.
func watchBucket(refused func()) func(*middleware.Stack) error {
	return func(stack *middleware.Stack) error {
		return stack.Initialize.Add(middleware.InitializeMiddlewareFunc("OpenPostWatchBucket",
			func(ctx context.Context, in middleware.InitializeInput, next middleware.InitializeHandler) (middleware.InitializeOutput, middleware.Metadata, error) {
				out, metadata, err := next.HandleInitialize(ctx, in)
				if err != nil && !errors.Is(ctx.Err(), context.Canceled) && bucketRefused(in.Parameters, err) {
					refused()
				}
				return out, metadata, err
			}), middleware.Before)
	}
}

func bucketRefused(input any, err error) bool {
	var connection *net.OpError
	var name *net.DNSError
	if errors.As(err, &name) || errors.As(err, &connection) && connection.Op == "dial" {
		return true
	}
	var answer smithy.APIError
	if errors.As(err, &answer) && slices.Contains(bucketRefusals, answer.ErrorCode()) {
		return true
	}
	// A key that may not list the bucket gets 403 for an object that is gone.
	switch input.(type) {
	case *s3.GetObjectInput, *s3.HeadObjectInput, *s3.CopyObjectInput:
		return false
	}
	var response *smithyhttp.ResponseError
	return errors.As(err, &response) && (response.HTTPStatusCode() == http.StatusUnauthorized || response.HTTPStatusCode() == http.StatusForbidden)
}
