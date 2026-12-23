package models

// NotificationSubject names what a notification is about, read from the stored
// post, comment or conversation each time the inbox is listed. Nothing here is
// copied into the notification, so an item deleted later stops being quoted.
type NotificationSubject struct {
	Platform  string `json:"platform,omitempty"`
	Account   string `json:"account,omitempty" doc:"Username of the connected account"`
	Kind      string `json:"kind,omitempty" doc:"comment, mention, review or message"`
	PostID    string `json:"post_id,omitempty"`
	PostText  string `json:"post_text,omitempty" doc:"The first words of the post"`
	PostMedia string `json:"post_media_id,omitempty" doc:"The post's first attachment"`
	// PostStatus is the state now, which can be newer than the notification.
	PostStatus   string                    `json:"post_status,omitempty"`
	Destinations []NotificationDestination `json:"destinations,omitempty"`
	Person       string                    `json:"person,omitempty"`
	PersonAvatar string                    `json:"person_avatar_url,omitempty"`
	Excerpt      string                    `json:"excerpt,omitempty" doc:"The first words the person, or for a failed message the sender, wrote"`
}

// NotificationDestination is one published or failed output of the post.
type NotificationDestination struct {
	Platform string `json:"platform"`
	Account  string `json:"account,omitempty"`
	Status   string `json:"status" enum:"published,failed"`
	Reason   string `json:"reason,omitempty"`
	Action   string `json:"action,omitempty" doc:"What fixes it, such as retry, edit or reconnect"`
}
