package providerlimits

// MastodonDefaultMaxVideoBytes is the default Mastodon and Pixelfed video
// upload limit used when an instance does not advertise one.
const MastodonDefaultMaxVideoBytes int64 = 99 * 1024 * 1024

// OpenPost ceilings for limits reported by remote servers. These match what
// OpenPost itself accepts and streams (16 GiB largest upload, 50 MiB buffered
// image upload, 64 megapixels, and sane text, media count, and duration bounds)
// so a remote server can lower limits or raise them up to what OpenPost supports,
// and never raise them past our own limits.
const (
	RemoteMaxTextLimit           = 100_000
	RemoteMaxMediaCount          = 50
	RemoteMaxImageBytes    int64 = 50 * 1024 * 1024
	RemoteMaxImagePixels   int64 = 64_000_000
	RemoteMaxVideoBytes    int64 = 16 * 1024 * 1024 * 1024
	RemoteMaxVideoDuration       = 12 * 60 * 60
)
