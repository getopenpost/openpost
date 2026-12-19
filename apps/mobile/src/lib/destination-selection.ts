import type { SocialAccount } from "@openpost/query-catalog";
import { platformKey, platformLabel } from "./format";

function normalizeSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase();
}

/** Search is a view of the catalogue; it never changes selection or account order. */
export function filterDestinationAccounts<
  T extends {
    platform: string;
    account_username?: string | null;
    alias?: string | null;
  },
>(accounts: readonly T[], query: string): T[] {
  const terms = normalizeSearch(query).trim().split(/\s+/).filter(Boolean);
  return accounts.filter((account) => {
    const text = normalizeSearch(
      [account.alias, account.account_username, account.platform, platformLabel(account.platform)]
        .filter(Boolean)
        .join(" "),
    );
    return terms.every((term) => text.includes(term));
  });
}

type DestinationMetadata = Pick<SocialAccount, "messaging_only"> & {
  platform?: string | null;
};

export type KnownDestination = DestinationMetadata & { id: string };

export function isPublicationDestination(account: DestinationMetadata): boolean {
  // Older servers and Social Set members may only identify the platform.
  return !account.messaging_only && platformKey(account.platform ?? "") !== "whatsapp";
}

export type StoredDestinationRendition = {
  social_account_id?: string | null;
  platform?: string | null;
};

type UnavailableDestination = DestinationMetadata & {
  accountId: string;
  platform: string;
};

export type SocialSetLike = {
  id: string;
  name?: string | null;
  is_default?: boolean | null;
  accounts?: readonly SocialSetAccountLike[] | null;
};

export type SocialSetAccountLike = DestinationMetadata & {
  social_account_id: string;
};

/**
 * One summary label for every native destination chooser: `<set> · N
 * destinations` when a set is applied, otherwise `N destination(s)`. Matches
 * the composer drawer; Ideate's bare `N destinations` never named the set.
 */
export function destinationSummaryLabel(setName: string | null | undefined, count: number): string {
  if (setName?.trim()) return `${setName.trim()} · ${count} destinations`;
  return `${count} ${count === 1 ? "destination" : "destinations"}`;
}

/**
 * Saved sets with the default set first, otherwise in API order. Both native
 * drawers present sets this way; the sort is stable so non-default sets keep
 * their relative order.
 */
export function orderedSocialSets<T extends SocialSetLike>(sets: readonly T[]): T[] {
  return [...sets].sort((a, b) => Number(b.is_default === true) - Number(a.is_default === true));
}

/** Set members carry their platform even when the account catalogue is offline. */
export function applySocialSetSelection(accounts: readonly SocialSetAccountLike[]): string[] {
  return [
    ...new Set(accounts.filter(isPublicationDestination).map((row) => row.social_account_id)),
  ];
}

/** Only untouched selections use the marked default. Ideas starts empty without one. */
export function publicationDestinations(
  accounts: readonly KnownDestination[] | undefined,
  sets: readonly SocialSetLike[] | undefined,
  selected: Iterable<string> | null,
  socialSetId: string,
  renditions?: readonly StoredDestinationRendition[] | null,
  fallback: "all" | "none" = "all",
) {
  // Generation can run on open. Wait for the set list before defaulting to all accounts.
  if (selected === null && sets) {
    const defaultSet = sets.find((set) => set.is_default);
    if (defaultSet) {
      socialSetId = defaultSet.id;
      selected = applySocialSetSelection(defaultSet.accounts ?? []);
    } else {
      selected = fallback === "all" ? (accounts?.map((account) => account.id) ?? []) : [];
    }
  }
  const selection = reconcileDestinationSelection(selected ?? [], accounts, renditions);
  return {
    activeSetId: socialSetId,
    resolved: accounts !== undefined && selected !== null,
    hasMessagingOnly: selection.unavailable.some((row) => !isPublicationDestination(row)),
    ...selection,
  };
}

/** Keep disconnected rows in authored order. Only confirmed accounts can be submitted. */
export function reconcileDestinationSelection(
  selected: Iterable<string>,
  known: readonly KnownDestination[] | undefined,
  renditions?: readonly StoredDestinationRendition[] | null,
) {
  const accounts = new Map(known?.map((account) => [account.id, account]));
  const platformByAccount = new Map<string, string>();
  for (const rendition of renditions ?? []) {
    if (rendition.social_account_id && !platformByAccount.has(rendition.social_account_id)) {
      platformByAccount.set(rendition.social_account_id, rendition.platform ?? "");
    }
  }
  const selectedIds: string[] = [];
  const selectable: string[] = [];
  const unavailable: UnavailableDestination[] = [];
  for (const accountId of new Set(selected)) {
    const account = accounts.get(accountId);
    const savedPlatform = platformByAccount.get(accountId);
    const eligible =
      isPublicationDestination({ platform: savedPlatform }) &&
      (!account || isPublicationDestination(account));
    if (!eligible && savedPlatform === undefined) continue;
    selectedIds.push(accountId);
    if (account && eligible) {
      selectable.push(accountId);
    } else if (known || !eligible) {
      unavailable.push({
        accountId,
        platform: savedPlatform || account?.platform || "",
        ...(account?.messaging_only ? { messaging_only: true } : {}),
      });
    }
  }
  return { selectedIds, selectable, unavailable };
}
