package mediastore

import (
	"path/filepath"
	"strings"

	"github.com/google/uuid"
	"github.com/openpost/backend/internal/models"
)

// Stored uploads have two kinds of name. A client can hold a URL that writes
// an IncomingKey, so nothing may trust the bytes behind one. No client can
// write a SealedKey, so what the server checked there is what it later serves.
// Incoming names start with a UUID, so the two can never collide.
const sealedPrefix = "sealed-"

// MaxSinglePutBytes is the largest object one presigned PUT can create. It is
// also the most a store copies in one request, so every such object can be sealed.
const MaxSinglePutBytes int64 = 5_000_000_000

// IncomingKey names the object of an unfinished upload. It is the only kind of
// name a whole-object write can be signed for.
type IncomingKey struct{ name string }

// NewIncomingKey names the upload reserved for a media row.
func NewIncomingKey(mediaID uuid.UUID, filename string) IncomingKey {
	extension := filepath.Ext(filename)
	if extension == "" {
		// A bare media ID would make the key's cleanup job look like a job
		// that works on the media row.
		extension = ".upload"
	}
	return IncomingKey{name: mediaID.String() + extension}
}

func (k IncomingKey) String() string { return k.name }

// SealedKey names an object that only the server writes, once. Every
// SealedKey is new, so writing to one never replaces a stored file.
type SealedKey struct{ name string }

// NewSealedKey returns a name that no object has had before.
func NewSealedKey(filename string) SealedKey {
	return SealedKey{name: sealedPrefix + uuid.NewString() + filepath.Ext(filename)}
}

func (k SealedKey) String() string { return k.name }

func isSealed(key string) bool { return strings.HasPrefix(key, sealedPrefix) }

// Unfinished reports whether a media row still reserves an upload whose bytes
// the server has not accepted.
func Unfinished(media models.MediaAttachment) bool {
	return strings.HasPrefix(media.FileHash, "pending:")
}

// NeedsSeal returns the incoming key of an upload that a client may still be
// able to write. Storage without presigned uploads never handed out such a
// URL, and neither did a reservation too large for one PUT.
func NeedsSeal(storage BlobStorage, media models.MediaAttachment) (IncomingKey, bool) {
	name := filepath.Base(media.FilePath)
	_, presigns := storage.(DirectUploadStorage)
	if !presigns || !Unfinished(media) || isSealed(name) || media.Size > MaxSinglePutBytes {
		return IncomingKey{}, false
	}
	return IncomingKey{name: name}, true
}
