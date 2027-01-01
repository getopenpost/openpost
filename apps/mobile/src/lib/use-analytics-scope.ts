import { useInfiniteQuery } from "@tanstack/react-query";
import { useState } from "react";
import {
  analyticsOverviewQueryOptions,
  type AnalyticsOverview,
  type AnalyticsRangeDays,
  type AnalyticsSort,
} from "@openpost/query-catalog";
import { analyticsCalendarDate as calendarDate } from "@/lib/analytics-date-range";
import { analyticsAccountOptions } from "@/lib/analytics-accounts";
import { daysBefore } from "@/lib/analytics-trend";
import { mobileQueryAPI } from "@/lib/query-api";
import { useAnalytics, useSocialSets, useWorkspaceId } from "@/lib/queries";

export const RANGES: readonly AnalyticsRangeDays[] = [7, 30, 90, 365, 0];
export const rangeLabel = (days: AnalyticsRangeDays) =>
  days === 0 ? "All time" : days === 365 ? "Last year" : `Last ${days} days`;

type DateRange = { days: AnalyticsRangeDays; from: string; to: string };
type Account = NonNullable<AnalyticsOverview["accounts"]>[number];
type AccountIdentity = Pick<Account, "id" | "platform" | "username" | "avatar_url" | "status">;

function performanceIdentity(
  row: NonNullable<AnalyticsOverview["performance"]>[number],
): AccountIdentity {
  return {
    id: row.account_id,
    platform: row.platform,
    username: row.username,
    avatar_url: row.avatar_url,
    status: row.status,
  };
}

function accountCatalogue(
  overview: AnalyticsOverview | undefined,
  historicalAccounts: AccountIdentity[],
) {
  if (!overview) return undefined;
  const accounts = new Map<string, AccountIdentity>();
  for (const account of overview.accounts ?? []) accounts.set(account.id, account);
  for (const account of historicalAccounts) {
    if (!accounts.has(account.id)) accounts.set(account.id, account);
  }
  for (const row of overview.performance ?? []) {
    if (!accounts.has(row.account_id)) accounts.set(row.account_id, performanceIdentity(row));
  }
  return [...accounts.values()];
}

const defaultStart = () => calendarDate(new Date(Date.now() - 30 * 86400000));
const today = () => calendarDate(new Date());

/** The same days one period earlier, for the line behind the chart. */
function useAnalyticsBefore(
  overview: AnalyticsOverview | undefined,
  range: DateRange,
  accountIds: string[],
) {
  const workspaceId = useWorkspaceId();
  const span = daysBefore(range, overview);
  const options = analyticsOverviewQueryOptions(mobileQueryAPI, workspaceId ?? "", {
    days: 0,
    from: span?.from,
    to: span?.to,
    accountIds,
    limit: 1,
  });
  const query = useInfiniteQuery({
    ...options,
    // Another period's line would be wrong, so nothing stands in while it loads.
    placeholderData: undefined,
    enabled: Boolean(workspaceId && span),
  });
  const overviewBefore = query.data?.pages[0];
  return span && overviewBefore ? { overview: overviewBefore, days: span.days } : undefined;
}

export function useAnalyticsScope(sort: AnalyticsSort) {
  const [range, setRange] = useState<DateRange>({ days: 7, from: "", to: "" });
  const [menuOpen, setMenuOpen] = useState(false);
  const [rangeOpen, setRangeOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const [draftFrom, setDraftFrom] = useState(defaultStart);
  const [draftTo, setDraftTo] = useState(today);
  const [picking, setPicking] = useState<"from" | "to" | null>(null);
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [draftAccountIds, setDraftAccountIds] = useState<string[]>([]);
  const [accountPickerOpen, setAccountPickerOpen] = useState(false);
  const [historicalAccounts, setHistoricalAccounts] = useState<AccountIdentity[]>([]);

  const query = useAnalytics({ ...range, accountIds, sort });
  const socialSets = useSocialSets(accountPickerOpen);
  const overview = query.data?.pages[0];
  const before = useAnalyticsBefore(overview, range, accountIds);
  const performance = overview?.performance;
  const [observedPerformance, setObservedPerformance] =
    useState<AnalyticsOverview["performance"]>();
  // Scoped results may omit inactive accounts that still belong in the picker.
  if (observedPerformance !== performance) {
    setObservedPerformance(performance);
    const discovered = performance?.filter((item) => item.status === "inactive");
    if (discovered?.length) {
      const known = new Map(historicalAccounts.map((account) => [account.id, account]));
      for (const row of discovered) known.set(row.account_id, performanceIdentity(row));
      setHistoricalAccounts([...known.values()]);
    }
  }

  const { options } = analyticsAccountOptions(accountCatalogue(overview, historicalAccounts), "");
  const selectedAccount =
    accountIds.length === 1 ? options.find((account) => account.id === accountIds[0]) : undefined;

  function openDateRange() {
    setMenuOpen(false);
    setCustom(Boolean(range.from));
    setDraftFrom(range.from || defaultStart());
    setDraftTo(range.to || today());
    setPicking(null);
    setRangeOpen(true);
  }

  function applyRange(next: DateRange) {
    setRange(next);
    setRangeOpen(false);
  }

  function openAccountPicker() {
    setMenuOpen(false);
    setDraftAccountIds(accountIds.length ? accountIds : options.map((account) => account.id));
    setAccountPickerOpen(true);
  }

  function applyAccounts(ids: string[]) {
    setAccountIds(ids);
    setAccountPickerOpen(false);
  }

  function toggleDraftAccount(id: string) {
    setDraftAccountIds((ids) =>
      ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
    );
  }

  return {
    query,
    overview,
    before,
    menuOpen,
    openMenu: () => setMenuOpen(true),
    closeMenu: () => setMenuOpen(false),
    range,
    selectedAccount,
    accountIds,
    selectedRangeLabel:
      range.from && range.to ? `${range.from} – ${range.to}` : rangeLabel(range.days),
    rangeOpen,
    openDateRange,
    closeDateRange: () => setRangeOpen(false),
    applyRange,
    custom,
    setCustom,
    draftFrom,
    setDraftFrom,
    draftTo,
    setDraftTo,
    picking,
    setPicking,
    validRange: draftFrom <= draftTo && draftTo <= today(),
    socialSets,
    draftAccountIds,
    setDraftAccountIds,
    accountPickerOpen,
    openAccountPicker,
    closeAccountPicker: () => setAccountPickerOpen(false),
    applyAccounts,
    toggleDraftAccount,
    accountOptions: {
      data: overview
        ? options.map((account) => ({
            id: account.id,
            platform: account.platform,
            account_username: account.username,
            account_avatar_url: account.avatar_url,
          }))
        : undefined,
      isPending: query.isPending,
      isError: query.isError,
      fetchStatus: query.fetchStatus,
      refetch: query.refetch,
    },
  };
}
