package platform

import (
	"context"
	"net/http"
	"net/url"
	"sort"
	"strconv"
	"strings"

	"github.com/openpost/backend/internal/posttext"
	"github.com/openpost/backend/internal/textutil"
)

const discordMentionLookupLimit = 20

// LookupMentions offers the server's roles, members and @everyone/@here as
// composer mentions. Server-level permissions decide what is offered; the
// channel's overrides are checked again before delivery.
func (d *DiscordBotAdapter) LookupMentions(ctx context.Context, credential, query string) ([]MentionCandidate, error) {
	guildID, err := discordGuildIDFromCredential(credential)
	if err != nil {
		return nil, err
	}
	query = strings.ToLower(strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(query), "@")))
	permissionContext, err := d.permissionContext(ctx, guildID)
	if err != nil {
		return nil, err
	}
	permissions := discordBasePermissions(permissionContext.guild, permissionContext.bot)
	canMentionEveryone := permissions&(discordPermissionMentionEveryone|discordPermissionAdministrator) != 0
	result := discordEveryoneCandidates(query, canMentionEveryone)
	result = append(result, discordRoleCandidates(permissionContext.guild, query, canMentionEveryone)...)
	if query != "" && len(result) < discordMentionLookupLimit {
		members, err := d.lookupDiscordMemberMentions(ctx, guildID, query, discordMentionLookupLimit-len(result))
		if err != nil {
			return nil, err
		}
		result = append(result, members...)
	}
	if len(result) > discordMentionLookupLimit {
		result = result[:discordMentionLookupLimit]
	}
	return result, nil
}

func discordEveryoneCandidates(query string, canMentionEveryone bool) []MentionCandidate {
	result := []MentionCandidate{}
	if !canMentionEveryone {
		return result
	}
	for _, id := range []string{"everyone", "here"} {
		if strings.HasPrefix(id, query) {
			result = append(result, MentionCandidate{Label: "@" + id, Detail: discordEveryoneDetail(id), Target: posttext.MentionTarget{Provider: "discord", Kind: "everyone", ID: id}})
		}
	}
	return result
}

// discordRoleCandidates lists pingable roles: mentionable ones, or every role
// when the bot may mention everyone. Integration-managed roles are omitted.
func discordRoleCandidates(guild discordGuild, query string, canMentionEveryone bool) []MentionCandidate {
	roles := []MentionCandidate{}
	for _, role := range guild.Roles {
		if role.ID == guild.ID || role.Managed || (!role.Mentionable && !canMentionEveryone) {
			continue
		}
		if query != "" && !strings.Contains(strings.ToLower(role.Name), query) {
			continue
		}
		if candidate, ok := discordMentionCandidate("@"+role.Name, "Role", "role", role.ID); ok {
			roles = append(roles, candidate)
		}
	}
	sort.SliceStable(roles, func(i, j int) bool { return strings.ToLower(roles[i].Label) < strings.ToLower(roles[j].Label) })
	return roles
}

func discordEveryoneDetail(id string) string {
	if id == "here" {
		return "Everyone online in the channel"
	}
	return "Everyone in the channel"
}

func (d *DiscordBotAdapter) lookupDiscordMemberMentions(ctx context.Context, guildID, query string, limit int) ([]MentionCandidate, error) {
	approved, err := d.memberSearchApproved(ctx)
	if err != nil || !approved {
		return nil, err
	}
	var members []discordGuildMember
	path := "/guilds/" + url.PathEscape(guildID) + "/members/search?query=" + url.QueryEscape(query) + "&limit=" + strconv.Itoa(limit)
	if err := d.discordGetJSON(ctx, path, "Bot "+d.botToken, &members); err != nil {
		return nil, normalizeDiscordMentionPermissionError(err)
	}
	result := make([]MentionCandidate, 0, len(members))
	for _, member := range members {
		if member.User.ID == "" {
			continue
		}
		name := textutil.FirstNonEmpty(member.Nick, member.User.GlobalName, member.User.Username)
		if name == "" {
			continue
		}
		if candidate, ok := discordMentionCandidate("@"+name, member.User.Username, "person", member.User.ID); ok {
			result = append(result, candidate)
		}
	}
	return result, nil
}

func discordMentionCandidate(label, detail, kind, id string) (MentionCandidate, bool) {
	target := posttext.MentionTarget{Provider: "discord", Kind: kind, ID: id}
	metadata := &posttext.Mentions{Version: 1, Spans: []posttext.MentionSpan{{Start: 0, End: len(label), Text: label, Target: target}}}
	if posttext.ValidateDestination(label, "discord", "", metadata) != nil {
		return MentionCandidate{}, false
	}
	return MentionCandidate{Label: label, Detail: detail, Target: target}, true
}

// ValidateMentionTargets checks every selected mention against the server and
// channel before any part of the post is written.
func (d *DiscordBotAdapter) ValidateMentionTargets(ctx context.Context, credential string, req *PublishRequest) error {
	_, selected, err := encodeDiscordMentions(req.Content, req.Settings)
	if err != nil || selected.empty() {
		return err
	}
	guildID, err := discordGuildIDFromCredential(credential)
	if err != nil {
		return err
	}
	permissionContext, err := d.permissionContext(ctx, guildID)
	if err != nil {
		return err
	}
	channelPermissions, permitted := permissionContext.channelPermissions(strings.TrimSpace(stringSetting(req.Settings, "channel_id")))
	if !permitted {
		return &HTTPError{StatusCode: http.StatusForbidden, Code: discordChannelPermissionLostCode}
	}
	return d.validateDiscordMentionAllowance(ctx, permissionContext, channelPermissions, selected)
}

// encodeDiscordMentions replaces selected mention labels with Discord's tags
// and returns the pings those selections allow. Unselected text stays as typed.
func encodeDiscordMentions(content string, settings map[string]any) (string, discordMentionAllowance, error) {
	projection, err := posttext.ReadProjection(content, "discord", "", settings)
	if err != nil || projection == nil {
		return content, discordMentionAllowance{}, err
	}
	var output strings.Builder
	var allowance discordMentionAllowance
	previous := 0
	for _, span := range projection.Spans {
		output.WriteString(content[previous:span.Start])
		switch span.Target.Kind {
		case "role":
			output.WriteString("<@&" + span.Target.ID + ">")
			allowance.roles = append(allowance.roles, span.Target.ID)
		case "person":
			output.WriteString("<@" + span.Target.ID + ">")
			allowance.users = append(allowance.users, span.Target.ID)
		case "everyone":
			output.WriteString("@" + span.Target.ID)
			allowance.everyone = true
		}
		previous = span.End
	}
	output.WriteString(content[previous:])
	allowance.users = uniqueDiscordIDs(allowance.users)
	allowance.roles = uniqueDiscordIDs(allowance.roles)
	return output.String(), allowance, nil
}

func (a discordMentionAllowance) empty() bool {
	return !a.everyone && len(a.users) == 0 && len(a.roles) == 0
}

func (a discordMentionAllowance) union(other discordMentionAllowance) discordMentionAllowance {
	return discordMentionAllowance{
		everyone: a.everyone || other.everyone,
		users:    uniqueDiscordIDs(append(append([]string{}, a.users...), other.users...)),
		roles:    uniqueDiscordIDs(append(append([]string{}, a.roles...), other.roles...)),
	}
}

func (d *DiscordBotAdapter) validateDiscordMentionAllowance(ctx context.Context, permissionContext discordPermissionContext, channelPermissions uint64, allowance discordMentionAllowance) error {
	if allowance.everyone && channelPermissions&discordPermissionMentionEveryone == 0 {
		return &HTTPError{StatusCode: http.StatusForbidden, Code: discordMentionPermissionLostCode}
	}
	if len(allowance.users) > 100 || len(allowance.roles) > 100 {
		return &HTTPError{StatusCode: http.StatusBadRequest, Code: "discord_mentions_limit"}
	}
	if err := d.validateDiscordMemberMentions(ctx, permissionContext.guild.ID, allowance.users); err != nil {
		return err
	}
	return validateDiscordRoleMentions(permissionContext.guild, channelPermissions, allowance.roles)
}
