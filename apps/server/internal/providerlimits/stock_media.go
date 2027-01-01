package providerlimits

// What each stock media site allows one API key by default. A key can be
// granted more, which operators enter in the instance settings.
//
//   - https://unsplash.com/documentation (demo keys; 1,000 once approved)
//   - https://www.pexels.com/api/documentation/
//   - https://pixabay.com/api/docs/
//
// Verified 2027-01-01.
const (
	UnsplashRequestsPerHour  = 50
	PexelsRequestsPerHour    = 200
	PexelsRequestsPerMonth   = 20_000
	PixabayRequestsPerMinute = 100
)
