import { openPostQueryKeys, type ActivityPublicationBucket } from "@openpost/query-catalog";

export type { ActivityPublicationBucket as PublicationActivity } from "@openpost/query-catalog";

export const mobileQueryDimensions = {
  publicationPage: { limit: 100 },
  calendarLimit: 200,
} as const;

export const queryKeys = {
  publicationActivity: (workspaceId: string, activity: ActivityPublicationBucket) =>
    openPostQueryKeys.publications.activity(
      workspaceId,
      activity,
      mobileQueryDimensions.publicationPage,
    ),
};

export function networkStateIsOnline(state: {
  isConnected?: boolean;
  isInternetReachable?: boolean;
}): boolean {
  return state.isConnected === true && state.isInternetReachable !== false;
}
