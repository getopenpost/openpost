package externalapps

// Shared with tests that also need a package importing this one.
var (
	NewTestDB     = newExternalAppsTestDB
	SeedTestData  = seedExternalAppsTestData
	PKCEChallenge = pkceChallenge
)
