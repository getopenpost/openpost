import { m } from '#lib/paraglide/messages.js';

export function analyticsMetricLabel(key: string): string {
	switch (key) {
		case 'visibility':
		case 'views':
		case 'report_views':
			return m.analytics_views();
		case 'impressions':
			return m.analytics_impressions();
		case 'reach':
			return m.common_reach();
		case 'likes':
		case 'report_likes':
			return m.analytics_likes();
		case 'reactions':
			return m.analytics_reactions();
		case 'engagements':
			return m.analytics_engagements();
		case 'comments':
		case 'report_comments':
			return m.common_comments();
		case 'reposts':
			return m.common_reposts();
		case 'quotes':
			return m.common_quotes();
		case 'shares':
		case 'report_shares':
			return m.common_shares();
		case 'saves':
			return m.analytics_saves();
		case 'clicks':
			return m.common_clicks();
		case 'pin_clicks':
			return m.analytics_pin_clicks();
		case 'outbound_clicks':
			return m.analytics_outbound_clicks();
		case 'click_rate':
			return m.analytics_click_rate();
		case 'video_views':
			return m.analytics_video_views();
		case 'profile_views':
			return m.analytics_profile_views();
		case 'website_clicks':
			return m.analytics_website_clicks();
		case 'sends':
			return m.analytics_sends();
		case 'replays':
			return m.analytics_replays();
		case 'follows':
			return m.compose_ai_objective_follows();
		case 'engagement_rate':
			return m.analytics_engagement_rate();
		case 'skip_rate':
			return m.analytics_skip_rate();
		case 'completion_rate':
			return m.analytics_completion_rate();
		case 'total_watch_time':
		case 'estimated_watch_time':
			return m.analytics_watch_time();
		case 'average_view_duration':
			return m.analytics_average_view_duration();
		case 'average_view_percentage':
			return m.analytics_average_view_percentage();
		case 'subscribers_gained':
			return m.analytics_subscribers_gained();
		case 'subscribers_lost':
			return m.analytics_subscribers_lost();
		default:
			return key.replaceAll('_', ' ');
	}
}
