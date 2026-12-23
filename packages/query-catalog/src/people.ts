import type { components } from "@openpost/api-contract";
import type { QueryFunctionContext } from "@tanstack/query-core";
import { openPostWorkspaceKey } from "./keys";
import { openPostQueryPolicy, queryStaleTime } from "./policies";

export type Person = components["schemas"]["Person"];
export type PersonNote = components["schemas"]["Note"];
export type PersonHistoryPage = components["schemas"]["History"];
export type PersonMoment = components["schemas"]["Moment"];
export type Regular = components["schemas"]["Regular"];

/** What a person is read from: something they wrote, or a direct conversation. */
export type PersonSource = { itemId: string } | { conversationId: string };

export interface PeopleQueryAPI {
  /** Null when nothing can be said about who it is. */
  person(workspaceId: string, source: PersonSource, signal: AbortSignal): Promise<Person | null>;
  history(
    workspaceId: string,
    personId: string,
    cursor: string,
    signal: AbortSignal,
  ): Promise<PersonHistoryPage>;
  regulars(workspaceId: string, days: number, signal: AbortSignal): Promise<readonly Regular[]>;
}

const sourceKey = (source: PersonSource) =>
  "itemId" in source ? `item:${source.itemId}` : `conversation:${source.conversationId}`;

export const peopleQueryKeys = {
  all: (workspaceId: string) => openPostWorkspaceKey(workspaceId, "people"),
  person: (workspaceId: string, source: PersonSource) =>
    openPostWorkspaceKey(workspaceId, "people", "person", sourceKey(source)),
  history: (workspaceId: string, personId: string) =>
    openPostWorkspaceKey(workspaceId, "people", "history", personId),
  regulars: (workspaceId: string, days: number) =>
    openPostWorkspaceKey(workspaceId, "people", "regulars", days),
};

/** Who wrote this. Read beside the conversation, which never waits for it. */
export function personQueryOptions(
  api: PeopleQueryAPI,
  workspaceId: string,
  source: PersonSource,
  enabled = true,
) {
  const queryKey = peopleQueryKeys.person(workspaceId, source);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId) && enabled,
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.person(workspaceId, source, signal),
  };
}

export function personHistoryQueryOptions(
  api: PeopleQueryAPI,
  workspaceId: string,
  personId: string,
) {
  const queryKey = peopleQueryKeys.history(workspaceId, personId);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId && personId),
    initialPageParam: "",
    queryFn: ({ pageParam, signal }: QueryFunctionContext<typeof queryKey, string>) =>
      api.history(workspaceId, personId, pageParam, signal),
    getNextPageParam: (page: PersonHistoryPage) => page.next_cursor || undefined,
  };
}

export function regularsQueryOptions(api: PeopleQueryAPI, workspaceId: string, days: number) {
  const queryKey = peopleQueryKeys.regulars(workspaceId, days);
  return {
    ...openPostQueryPolicy(queryStaleTime),
    queryKey,
    enabled: Boolean(workspaceId),
    queryFn: ({ signal }: QueryFunctionContext<typeof queryKey>) =>
      api.regulars(workspaceId, days, signal),
  };
}
