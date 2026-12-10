package main

import (
	"net/http"

	"github.com/klauspost/compress/gzhttp"
	"github.com/labstack/echo/v4"
)

// compressedContentTypes are the response types worth compressing on the fly.
// The SPA serves precompressed assets, and media and exports are already
// compressed formats, so only API documents qualify.
var compressedContentTypes = []string{
	"application/json",
	"application/problem+json",
	"application/openapi+json",
	"application/schema+json",
}

// compressJSONResponses gzip-encodes JSON responses of at least 1 KiB for
// clients that accept it. It wraps the whole Echo handler so error responses
// written by the HTTP error handler are covered too.
func compressJSONResponses(next http.Handler) http.Handler {
	wrap, err := gzhttp.NewWrapper(gzhttp.MinSize(1024), gzhttp.ContentTypes(compressedContentTypes))
	if err != nil {
		panic(err)
	}
	return wrap(next)
}

// serveHTTP serves e on its own http.Server so Shutdown still drains it. Echo's
// Start would replace the server's handler with e and drop the compression.
func serveHTTP(e *echo.Echo, address string) error {
	e.Server.Addr = address
	e.Server.Handler = compressJSONResponses(e)
	return e.Server.ListenAndServe()
}
