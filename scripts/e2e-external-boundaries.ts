import { createHmac } from "node:crypto";

const httpPort = Number(process.env.OPENPOST_APP_E2E_BOUNDARY_PORT ?? 18182);
const smtpPort = Number(process.env.OPENPOST_APP_E2E_SMTP_PORT ?? 18183);
const mastodonPort = Number(process.env.OPENPOST_APP_E2E_MASTODON_PORT ?? 18184);
const mastodonCert = process.env.OPENPOST_APP_E2E_MASTODON_CERT ?? "";
const mastodonKey = process.env.OPENPOST_APP_E2E_MASTODON_KEY ?? "";
const appURL = process.env.OPENPOST_APP_E2E_APP_URL ?? "http://127.0.0.1:18180";
const paddleWebhookSecret =
  process.env.OPENPOST_APP_E2E_PADDLE_WEBHOOK_SECRET ?? "e2e-paddle-webhook-secret";

const verificationCodes = new Map<string, string>();
const paddleSubscriptions = new Map<
  string,
  { checkoutID: string; email: string; priceID: string }
>();

function json(value: unknown, init: ResponseInit = {}) {
  return Response.json(value, init);
}

function stableID(value: string) {
  let hash = 2166136261;
  for (const character of value) {
    hash ^= character.charCodeAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(36);
}

// A Mastodon server with real accounts, statuses and files, written from
// https://docs.joinmastodon.org/methods/. People sign in with any username.
// As on many servers, files live on another host than the API.
type MastodonMedia = {
  id: string;
  owner: string;
  type: string;
  bytes: ArrayBuffer;
  description: string | null;
  statusID?: string;
};
type MastodonStatus = {
  id: string;
  createdAt: Date;
  acct: string;
  text: string;
  visibility: string;
  spoiler: string;
  sensitive: boolean;
  language: string | null;
  replyTo?: MastodonStatus;
  media: MastodonMedia[];
};
const mastodonURL = `https://127.0.0.1:${mastodonPort}`;
const mastodonAccounts = new Map<string, string>();
const mastodonCodes = new Map<string, { acct: string; clientID: string; redirectURI: string }>();
const mastodonTokens = new Map<string, string>();
const mastodonStatuses = new Map<string, MastodonStatus>();
const mastodonFiles = new Map<string, MastodonMedia>();
const mastodonRepeats = new Map<string, MastodonStatus>();
let mastodonSequence = 0;

/** IDs grow with the time they stand for: milliseconds, then 16 more bits. */
function mastodonID(at = new Date()) {
  return String((BigInt(at.getTime()) << 16n) + BigInt(mastodonSequence++ % 65536));
}

function mastodonError(status: number, error: string) {
  return json({ error }, { status });
}

function escapeHTML(text: string) {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** An address as the network shows it: without its start, and cut after 30 characters. */
function mastodonLink(address: string) {
  const start = address.match(/^https?:\/\/(www\.)?/u)?.[0] ?? "";
  const shown = address.slice(start.length, start.length + 30);
  const rest = address.slice(start.length + 30);
  return `<a href="${escapeHTML(address)}" target="_blank" rel="nofollow noopener" translate="no"><span class="invisible">${start}</span><span class="${rest ? "ellipsis" : ""}">${escapeHTML(shown)}</span><span class="invisible">${escapeHTML(rest)}</span></a>`;
}

function mastodonContent(text: string) {
  const linked = text
    .split(/(https?:\/\/\S+|(?<!\S)#\w+)/u)
    .map((part) => {
      if (/^https?:/u.test(part)) return mastodonLink(part);
      if (!/^#\w+$/u.test(part)) return escapeHTML(part);
      const tag = part.slice(1);
      return `<a href="${mastodonURL}/tags/${tag.toLowerCase()}" class="mention hashtag" rel="tag">#<span>${tag}</span></a>`;
    })
    .join("");
  return linked
    .split(/\n{2,}/u)
    .map((paragraph) => `<p>${paragraph.replaceAll("\n", "<br />")}</p>`)
    .join("");
}

function mastodonAccount(acct: string) {
  const avatar = `${mastodonURL}/avatars/original/missing.png`;
  return {
    id: mastodonAccounts.get(acct),
    username: acct,
    acct,
    display_name: "",
    locked: false,
    bot: false,
    created_at: "2024-01-01T00:00:00.000Z",
    note: "",
    url: `${mastodonURL}/@${acct}`,
    uri: `${mastodonURL}/users/${acct}`,
    avatar,
    avatar_static: avatar,
    followers_count: 0,
    following_count: 0,
    statuses_count: [...mastodonStatuses.values()].filter((status) => status.acct === acct).length,
    emojis: [],
    fields: [],
  };
}

function mastodonAttachment(media: MastodonMedia) {
  const url = `http://127.0.0.1:${httpPort}/media_attachments/files/${media.id}/original/file`;
  return {
    id: media.id,
    type: "image",
    url,
    preview_url: url,
    remote_url: null,
    meta: {},
    description: media.description,
    blurhash: null,
  };
}

function mastodonStatus(status: MastodonStatus) {
  const replies = [...mastodonStatuses.values()].filter((other) => other.replyTo === status);
  return {
    id: status.id,
    created_at: status.createdAt.toISOString(),
    in_reply_to_id: status.replyTo?.id ?? null,
    in_reply_to_account_id: status.replyTo ? mastodonAccounts.get(status.replyTo.acct) : null,
    sensitive: status.sensitive,
    spoiler_text: status.spoiler,
    visibility: status.visibility,
    language: status.language,
    uri: `${mastodonURL}/users/${status.acct}/statuses/${status.id}`,
    url: `${mastodonURL}/@${status.acct}/${status.id}`,
    replies_count: replies.length,
    reblogs_count: 0,
    favourites_count: 0,
    quotes_count: 0,
    edited_at: null,
    content: mastodonContent(status.text),
    reblog: null,
    quote: null,
    application: null,
    account: mastodonAccount(status.acct),
    media_attachments: status.media.map(mastodonAttachment),
    mentions: [],
    tags: [],
    emojis: [],
    card: null,
    poll: null,
  };
}

function addMastodonStatus(
  acct: string,
  fields: Partial<MastodonStatus> & Pick<MastodonStatus, "text">,
) {
  const createdAt = fields.createdAt ?? new Date();
  const status: MastodonStatus = {
    visibility: "public",
    spoiler: "",
    sensitive: false,
    language: "en",
    media: [],
    ...fields,
    id: mastodonID(createdAt),
    createdAt,
    acct,
  };
  mastodonStatuses.set(status.id, status);
  for (const media of status.media) media.statusID = status.id;
  return status;
}

/** What somebody writes in Mastodon's own app, some minutes ago. */
async function postByHand(request: Request) {
  const input = (await request.json()) as {
    acct: string;
    status: string;
    minutes_ago?: number;
    in_reply_to_id?: string;
    media?: { base64: string; type: string; description: string };
  };
  if (!mastodonAccounts.has(input.acct)) return mastodonError(404, "Record not found");
  const media: MastodonMedia[] = [];
  if (input.media) {
    const { base64, type, description } = input.media;
    const bytes = Uint8Array.from(Buffer.from(base64, "base64")).buffer;
    media.push({ id: mastodonID(), owner: input.acct, type, description, bytes });
    mastodonFiles.set(media[0].id, media[0]);
  }
  const status = addMastodonStatus(input.acct, {
    text: input.status,
    createdAt: new Date(Date.now() - (input.minutes_ago ?? 0) * 60_000),
    replyTo: mastodonStatuses.get(input.in_reply_to_id ?? ""),
    media,
  });
  return json(mastodonStatus(status));
}

async function mastodonSignIn(request: Request, url: URL) {
  if (url.pathname === "/oauth/authorize" && request.method === "GET") {
    const hidden = ["client_id", "redirect_uri", "state", "scope"]
      .map(
        (name) =>
          `<input type="hidden" name="${name}" value="${escapeHTML(url.searchParams.get(name) ?? "")}">`,
      )
      .join("");
    return new Response(
      `<!doctype html><title>Authorize</title><form method="post">${hidden}<label>Username <input name="username"></label><button>Authorize</button></form>`,
      { headers: { "content-type": "text/html; charset=utf-8" } },
    );
  }
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "");
  if (url.pathname === "/oauth/authorize") {
    const acct = field("username");
    if (!mastodonAccounts.has(acct)) mastodonAccounts.set(acct, mastodonID());
    const code = crypto.randomUUID();
    mastodonCodes.set(code, {
      acct,
      clientID: field("client_id"),
      redirectURI: field("redirect_uri"),
    });
    const target = new URL(field("redirect_uri"));
    target.searchParams.set("code", code);
    if (field("state")) target.searchParams.set("state", field("state"));
    return Response.redirect(target.href, 302);
  }
  const grant = mastodonCodes.get(field("code"));
  // A code works once, for the app and the address it was made for.
  mastodonCodes.delete(field("code"));
  if (
    !grant ||
    field("grant_type") !== "authorization_code" ||
    grant.clientID !== field("client_id") ||
    grant.redirectURI !== field("redirect_uri")
  )
    return json(
      {
        error: "invalid_grant",
        error_description:
          "The provided authorization grant is invalid, expired, revoked, does not match the redirection URI used in the authorization request, or was issued to another client.",
      },
      { status: 400 },
    );
  const token = crypto.randomUUID();
  mastodonTokens.set(token, grant.acct);
  return json({
    access_token: token,
    token_type: "Bearer",
    scope: "read write",
    created_at: Math.floor(Date.now() / 1000),
  });
}

/** Newest first. `min_id` takes the statuses right after it, the others the newest. */
function mastodonTimeline(acct: string, query: URLSearchParams, signedIn?: string) {
  const limit = Math.min(Number(query.get("limit") ?? 20), 40);
  const after = query.get("min_id") ?? query.get("since_id");
  const before = query.get("max_id");
  const visible = [...mastodonStatuses.values()]
    .filter((status) => status.acct === acct)
    .filter(({ visibility }) => signedIn === acct || ["public", "unlisted"].includes(visibility))
    // "Filter out statuses in reply to a different account": a thread stays.
    .filter(
      ({ replyTo }) => query.get("exclude_replies") !== "true" || !replyTo || replyTo.acct === acct,
    )
    .filter(({ id }) => !after || BigInt(id) > BigInt(after))
    .filter(({ id }) => !before || BigInt(id) < BigInt(before))
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? 1 : -1));
  return query.has("min_id") ? visible.slice(-limit) : visible.slice(0, limit);
}

/** Everything below a status, each answer followed by its own answers. */
function mastodonDescendants(status: MastodonStatus): MastodonStatus[] {
  return [...mastodonStatuses.values()]
    .filter((other) => other.replyTo === status)
    .sort((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    .flatMap((reply) => [reply, ...mastodonDescendants(reply)]);
}

async function createMastodonStatus(request: Request, acct: string) {
  const form = await request.formData();
  const field = (name: string) => String(form.get(name) ?? "");
  const key = request.headers.get("idempotency-key");
  const repeated = key && mastodonRepeats.get(`${acct} ${key}`);
  if (repeated) return json(mastodonStatus(repeated));
  const media = form.getAll("media_ids[]").map((id) => mastodonFiles.get(String(id)));
  if (!field("status") && !media.length)
    return mastodonError(422, "Validation failed: Text can't be blank");
  if ([...field("status")].length > 500)
    return mastodonError(422, "Validation failed: Text character limit of 500 exceeded");
  const files = media.filter((item) => item?.owner === acct && !item.statusID);
  if (files.length !== media.length) return mastodonError(404, "Record not found");
  const replyTo = mastodonStatuses.get(field("in_reply_to_id"));
  if (field("in_reply_to_id") && !replyTo)
    return mastodonError(404, "The status you are trying to reply to does not appear to exist.");
  const status = addMastodonStatus(acct, {
    text: field("status"),
    visibility: field("visibility") || "public",
    spoiler: field("spoiler_text"),
    sensitive: field("sensitive") === "true",
    language: field("language") || "en",
    replyTo,
    media: files as MastodonMedia[],
  });
  if (key) mastodonRepeats.set(`${acct} ${key}`, status);
  return json(mastodonStatus(status));
}

async function mastodonMedia(request: Request, acct: string, id?: string) {
  if (!id) {
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File))
      return mastodonError(422, "Validation failed: File can't be blank");
    const description = form.get("description");
    const media: MastodonMedia = {
      id: mastodonID(),
      owner: acct,
      type: file.type,
      bytes: await file.arrayBuffer(),
      description: description ? String(description) : null,
    };
    mastodonFiles.set(media.id, media);
    return json(mastodonAttachment(media));
  }
  const media = mastodonFiles.get(id);
  // A file that belongs to a status can no longer be changed here.
  if (!media || media.owner !== acct || media.statusID)
    return mastodonError(404, "Record not found");
  if (request.method === "PUT") {
    const description = (await request.formData()).get("description");
    if (description !== null) media.description = String(description);
  }
  return json(mastodonAttachment(media));
}

const mastodonInstance = {
  domain: `127.0.0.1:${mastodonPort}`,
  title: "Mastodon",
  version: "4.3.0",
  source_url: "https://github.com/mastodon/mastodon",
  description: "",
  languages: ["en"],
  configuration: {
    urls: {},
    accounts: { max_featured_tags: 10, max_pinned_statuses: 5 },
    statuses: {
      max_characters: 500,
      max_media_attachments: 4,
      characters_reserved_per_url: 23,
    },
    media_attachments: {
      supported_mime_types: ["image/jpeg", "image/png", "image/gif", "image/webp", "video/mp4"],
      image_size_limit: 16777216,
      image_matrix_limit: 33177600,
      video_size_limit: 103809024,
      video_frame_rate_limit: 120,
      video_matrix_limit: 8294400,
    },
    polls: {
      max_options: 4,
      max_characters_per_option: 50,
      min_expiration: 300,
      max_expiration: 2629746,
    },
  },
};

async function mastodonAPI(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname;
  if (path.startsWith("/oauth/")) return mastodonSignIn(request, url);
  if (path === "/api/v2/instance") return json(mastodonInstance);
  if (path === "/api/v1/instance") return json({ ...mastodonInstance, uri: "127.0.0.1" });
  const token = request.headers.get("authorization")?.replace(/^Bearer\s+/iu, "");
  const acct = mastodonTokens.get(token ?? "");
  if (token && !acct) return mastodonError(401, "The access token is invalid");
  if (request.method === "GET") {
    if (path === "/api/v1/accounts/lookup") {
      const wanted = url.searchParams.get("acct") ?? "";
      if (mastodonAccounts.has(wanted)) return json(mastodonAccount(wanted));
    }
    if (path === "/api/v1/accounts/verify_credentials" && acct) return json(mastodonAccount(acct));
    const [, owner, list] = path.match(/^\/api\/v1\/accounts\/(\d+)(\/statuses)?$/u) ?? [];
    const named = [...mastodonAccounts].find(([, id]) => id === owner)?.[0];
    if (named && list)
      return json(mastodonTimeline(named, url.searchParams, acct).map(mastodonStatus));
    if (named) return json(mastodonAccount(named));
    const [, id, context] = path.match(/^\/api\/v1\/statuses\/(\d+)(\/context)?$/u) ?? [];
    const status = mastodonStatuses.get(id);
    if (status && context) {
      const ancestors: MastodonStatus[] = [];
      for (let above = status.replyTo; above; above = above.replyTo) ancestors.unshift(above);
      return json({
        ancestors: ancestors.map(mastodonStatus),
        descendants: mastodonDescendants(status).map(mastodonStatus),
      });
    }
    if (status) return json(mastodonStatus(status));
  }
  const [, mediaID] = path.match(/^\/api\/v1\/media\/(\d+)$/u) ?? [];
  const writes =
    Boolean(mediaID) ||
    (request.method === "POST" && ["/api/v1/statuses", "/api/v2/media"].includes(path));
  if (!writes) return mastodonError(404, "Record not found");
  if (!acct) return mastodonError(401, "The access token is invalid");
  return path === "/api/v1/statuses"
    ? createMastodonStatus(request, acct)
    : mastodonMedia(request, acct, mediaID);
}

function paddleSubscription(
  id: string,
  record: { checkoutID: string; email: string; priceID: string },
) {
  const now = new Date();
  const periodEnd = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);
  return {
    id,
    status: "trialing",
    customer_id: `ctm_${stableID(record.email)}`,
    updated_at: now.toISOString(),
    custom_data: { checkout_id: record.checkoutID },
    current_billing_period: {
      starts_at: now.toISOString(),
      ends_at: periodEnd.toISOString(),
    },
    scheduled_change: null,
    items: [
      {
        recurring: true,
        quantity: 1,
        price: { id: record.priceID, product_id: "pro_founder" },
      },
    ],
  };
}

async function completePaddleCheckout(request: Request) {
  const input = (await request.json()) as {
    attempt_id?: string;
    email?: string;
    price_id?: string;
  };
  const checkoutID = input.attempt_id?.trim() ?? "";
  if (!checkoutID) return json({ error: "attempt_id is required" }, { status: 400 });
  const subscriptionID = `sub_${stableID(checkoutID)}`;
  paddleSubscriptions.set(subscriptionID, {
    checkoutID,
    email: input.email?.trim() || "first-use@example.com",
    priceID: input.price_id?.trim() || "pri_founder_annual",
  });
  const occurredAt = new Date().toISOString();
  const payload = JSON.stringify({
    event_id: `evt_${stableID(checkoutID)}`,
    event_type: "subscription.created",
    occurred_at: occurredAt,
    data: { id: subscriptionID },
  });
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const signature = createHmac("sha256", paddleWebhookSecret)
    .update(`${timestamp}:${payload}`)
    .digest("hex");
  const response = await fetch(`${appURL}/api/v1/billing/paddle/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "paddle-signature": `ts=${timestamp};h1=${signature}`,
    },
    body: payload,
  });
  if (!response.ok) {
    return json({ error: await response.text() }, { status: 502 });
  }
  return json({ ok: true, subscription_id: subscriptionID });
}

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: httpPort,
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/health") return new Response("ok");
    if (url.pathname === "/__e2e/email-code") {
      const code = verificationCodes.get((url.searchParams.get("email") ?? "").toLowerCase());
      return code ? json({ code }) : json({ error: "not found" }, { status: 404 });
    }
    if (url.pathname === "/__e2e/paddle/complete" && request.method === "POST") {
      return completePaddleCheckout(request);
    }
    if (url.pathname === "/__e2e/mastodon/statuses" && request.method === "POST") {
      return postByHand(request);
    }
    const file = mastodonFiles.get(
      url.pathname.match(/^\/media_attachments\/files\/(\d+)\/original\/file$/u)?.[1] ?? "",
    );
    if (file) return new Response(file.bytes, { headers: { "content-type": file.type } });
    const subscriptionMatch = url.pathname.match(/\/subscriptions\/(sub_[a-z0-9]+)$/u);
    if (subscriptionMatch) {
      const record = paddleSubscriptions.get(subscriptionMatch[1]);
      return record
        ? json({
            data: paddleSubscription(subscriptionMatch[1], record),
            meta: { request_id: "req_e2e" },
          })
        : json({ error: { code: "not_found", detail: "subscription not found" } }, { status: 404 });
    }
    const customerMatch = url.pathname.match(/\/customers\/(ctm_[a-z0-9]+)$/u);
    if (customerMatch) {
      const record = [...paddleSubscriptions.values()].find(
        (candidate) => `ctm_${stableID(candidate.email)}` === customerMatch[1],
      );
      return record
        ? json({
            data: {
              id: customerMatch[1],
              email: record.email,
              name: "OpenPost E2E",
            },
            meta: { request_id: "req_e2e" },
          })
        : json({ error: { code: "not_found", detail: "customer not found" } }, { status: 404 });
    }
    return new Response("not found", { status: 404 });
  },
});

const mastodon = Bun.serve({
  hostname: "127.0.0.1",
  port: mastodonPort,
  tls: {
    cert: Bun.file(mastodonCert),
    key: Bun.file(mastodonKey),
  },
  fetch: mastodonAPI,
});

type SMTPState = {
  buffer: string;
  data: string;
  recipient: string;
  readingData: boolean;
};
const smtpState = new WeakMap<object, SMTPState>();

function write(socket: { write(data: string): unknown }, line: string) {
  socket.write(`${line}\r\n`);
}

const smtp = Bun.listen({
  hostname: "127.0.0.1",
  port: smtpPort,
  socket: {
    open(socket) {
      smtpState.set(socket, {
        buffer: "",
        data: "",
        recipient: "",
        readingData: false,
      });
      write(socket, "220 openpost-e2e ESMTP");
    },
    data(socket, chunk) {
      const state = smtpState.get(socket);
      if (!state) return;
      state.buffer += chunk.toString();
      if (state.readingData) {
        const end = state.buffer.indexOf("\r\n.\r\n");
        if (end < 0) return;
        state.data += state.buffer.slice(0, end);
        state.buffer = state.buffer.slice(end + 5);
        const code = state.data.match(/\b([0-9]{6})\b/u)?.[1];
        if (code && state.recipient) verificationCodes.set(state.recipient.toLowerCase(), code);
        state.data = "";
        state.readingData = false;
        write(socket, "250 queued");
      }
      while (!state.readingData) {
        const newline = state.buffer.indexOf("\r\n");
        if (newline < 0) break;
        const line = state.buffer.slice(0, newline);
        state.buffer = state.buffer.slice(newline + 2);
        const command = line.toUpperCase();
        if (command.startsWith("EHLO") || command.startsWith("HELO")) {
          write(socket, "250-openpost-e2e");
          write(socket, "250 8BITMIME");
        } else if (command.startsWith("MAIL FROM:")) {
          write(socket, "250 ok");
        } else if (command.startsWith("RCPT TO:")) {
          state.recipient = line.match(/<([^>]+)>/u)?.[1] ?? line.slice(8).trim();
          write(socket, "250 ok");
        } else if (command === "DATA") {
          state.readingData = true;
          state.data = state.buffer;
          state.buffer = "";
          write(socket, "354 end with <CRLF>.<CRLF>");
          const end = state.data.indexOf("\r\n.\r\n");
          if (end >= 0) {
            state.buffer = state.data.slice(end + 5);
            state.data = state.data.slice(0, end);
            const code = state.data.match(/\b([0-9]{6})\b/u)?.[1];
            if (code && state.recipient) verificationCodes.set(state.recipient.toLowerCase(), code);
            state.data = "";
            state.readingData = false;
            write(socket, "250 queued");
          }
        } else if (command === "RSET") {
          state.recipient = "";
          write(socket, "250 ok");
        } else if (command === "QUIT") {
          write(socket, "221 bye");
          socket.end();
        } else {
          write(socket, "250 ok");
        }
      }
    },
    close(socket) {
      smtpState.delete(socket);
    },
    error(socket, error) {
      smtpState.delete(socket);
      process.stderr.write(`SMTP boundary error: ${error.message}\n`);
    },
  },
});

process.stdout.write(
  `OpenPost E2E boundaries listening on HTTP ${server.port}, HTTPS ${mastodon.port}, and SMTP ${smtp.port}\n`,
);
