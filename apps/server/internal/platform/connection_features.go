package platform

import "github.com/openpost/backend/internal/models"

// ConnectionFeatures binds optional services to one imported destination.
// Individual support methods describe what this specific account can do.
type ConnectionFeatures interface {
	AnalyticsAdapter
	EngagementAdapter
	MessagingAdapter
}

type FeatureResolver func(models.SocialAccount) ConnectionFeatures

func (resolve FeatureResolver) For(account models.SocialAccount) ConnectionFeatures {
	if resolve == nil || account.PublishingConnectionID == "" || !account.IsActive || account.CapabilityCheckedAt.IsZero() {
		return nil
	}
	return resolve(account)
}
