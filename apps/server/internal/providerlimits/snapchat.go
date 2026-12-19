package providerlimits

// OpenPost limits image Stories to a single encrypted part under Snap's 32 MB
// threshold. The 8 MiB cap and 9:16 framing are local choices.
// https://developers.snap.com/marketing-api/Public-Profile-API/ProfileAssetManagement
// Verified 2026-12-19.
const SnapchatStoryMaxBytes = 8 << 20

func SnapchatStoryDimensions(width, height int) bool {
	return width > 0 && height > 0 && width%9 == 0 && height%16 == 0 && width/9 == height/16
}
