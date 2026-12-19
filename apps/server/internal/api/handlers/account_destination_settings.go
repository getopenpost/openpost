package handlers

import (
	"strings"

	"github.com/openpost/backend/internal/capabilities"
	"github.com/openpost/backend/internal/models"
	"github.com/openpost/backend/internal/platform"
	"github.com/openpost/backend/internal/settingx"
)

func isDiscordBotAccount(account models.SocialAccount) bool {
	return platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState) == capabilities.ProviderDiscord+":"+platform.ConnectionModeBot
}

func isInstagramLoginAccount(account models.SocialAccount) bool {
	return platform.AccountProviderKey(account.Platform, account.InstanceURL, account.CapabilityState) == "instagram:"+platform.ConnectionModeInstagramLogin
}

func canDiscoverInstagramAccounts(account models.SocialAccount) bool {
	if account.Platform != capabilities.ProviderInstagram || account.PublishingConnectionID != "" || account.PublishingBackend != "" {
		return false
	}
	state := settingx.ReadPersistedStrings(account.CapabilityState, "Instagram account capability state")
	return platform.InstagramDiscoveryAvailable(account.AccountID, state["connection_type"], account.GrantedScopes)
}

func discordChannelIssue(account models.SocialAccount, profile, outputProfile string, settings map[string]any) *capabilities.ValidationIssue {
	if !isDiscordBotAccount(account) {
		return nil
	}
	channelID, _ := settings["channel_id"].(string)
	if strings.TrimSpace(channelID) != "" {
		return nil
	}
	return &capabilities.ValidationIssue{
		Severity: "error", Code: "setting_required", Field: "channel_id",
		Message:         "Choose a Discord channel for this destination.",
		FallbackMessage: "Choose a Discord channel for this destination.",
		Provider:        account.Platform, Profile: profile, OutputProfile: outputProfile,
		Scope: capabilities.SettingScopeDestination,
	}
}

func applyAccountDestinationSettings(account models.SocialAccount, settings map[string]any, resolved *capabilities.ResolvedCapability) {
	if isInstagramLoginAccount(account) {
		capabilities.ApplyInstagramLoginSettings(resolved, settings)
		return
	}
	if canDiscoverInstagramAccounts(account) {
		updateDestinationField(resolved, "collaborators", func(field *capabilities.SettingDefinition) {
			field.OptionsSource = platform.InstagramProfessionalAccounts
		})
		return
	}
	if account.Platform != capabilities.ProviderDiscord {
		return
	}
	if !isDiscordBotAccount(account) {
		// Incoming webhooks fix their channel at connection and always disable mentions.
		resolved.Settings = nil
		resolved.SettingGroups = nil
		return
	}
	updateDestinationField(resolved, "channel_id", func(field *capabilities.SettingDefinition) {
		field.Required = true
		field.RequiredPolicy = "always"
	})
	if issue := discordChannelIssue(account, resolved.Profile, resolved.OutputProfile, settings); issue != nil {
		resolved.Issues = append(resolved.Issues, *issue)
		resolved.Compatible = false
	}
}

func updateDestinationField(resolved *capabilities.ResolvedCapability, key string, update func(*capabilities.SettingDefinition)) {
	apply := func(fields []capabilities.SettingDefinition) {
		for index := range fields {
			if fields[index].Key == key {
				update(&fields[index])
			}
		}
	}
	apply(resolved.Settings)
	for _, group := range resolved.SettingGroups {
		apply(group.Settings)
	}
}
