// The proxy session, write lock and rate limit are shared by all requests in this tab.
import { holdUpdate } from "#lib/shared/helpers/update-lock.ts";

export class JiraError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Jira's complaints by field id: what a refused write wants filled. */
    readonly fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

// a tab shows one site: set once, before the first call
let host = "";
let sessionId: string | undefined;
let check: (() => Promise<boolean>) | undefined;
/** The site the calls go to. */
export function useSite(site: string, session?: string, guard?: () => Promise<boolean>) {
  check = guard;
  host = new URL(site).host;
  sessionId = session;
}
/** The proxy's URL of `path` under the site's /rest/: a call's, or an <img>'s. */
export const rest = (path: string) => `/api/jira/${host}/${path}`;

// Jira's rate limit (429): until the time it names nothing more is asked of it, a call answers that 429 itself
let quiet = 0;

// Only contract-aware callers can receive a reduced catalog instead of the full Jira payload.
type CallOptions = {
  keepalive?: boolean;
  catalog?: boolean;
  content?: "issues" | "lists" | "comments" | "profiles";
};

/**
 * One call to Jira's REST API (`path` after /rest/); a non-2xx answer throws Jira's own message. `body`: JSON, or a
 * form (an attachment's files), sent as it is.
 */
export async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
  options?: CallOptions,
): Promise<T> {
  const release = method === "GET" || (method === "POST" && /^api\/[23]\/search(?:\/jql)?$/.test(path)) ? undefined : holdUpdate();
  try {
    if (check && !await check()) throw new JiraError("Waiting to verify the current session and cache policy.", 503);
    return await call<T>(method, path, body, options);
  } finally {
    release?.();
  }
}

async function call<T>(method: string, path: string, body?: unknown, options?: CallOptions): Promise<T> {
  const form = body instanceof FormData;
  if (Date.now() < quiet) throw new JiraError("Jira asked for a pause: trying again shortly", 429);
  const payload = body === undefined ? undefined : form ? body : JSON.stringify(body);
  // A reload between posting and receiving the reply could queue a second copy.
  // Reserve keepalive for small comments, leaving room for other in-flight requests.
  const keepalive = !!options?.keepalive &&
    typeof payload === "string" && new TextEncoder().encode(payload).length <= 16 * 1024;
  const res = await fetch(rest(path), {
    keepalive,
    method,
    headers: {
      ...(options?.catalog && { "X-Jiro-Catalog": "1" }),
      ...(options?.content && { "X-Jiro-Content": options.content }),
      ...(sessionId && { "X-Jiro-Session": sessionId }),
      ...(body !== undefined && !form && { "Content-Type": "application/json" }),
    },
    body: payload,
  });
  if (res.status === 429) {
    const after = res.headers.get("Retry-After");
    // seconds, as Jira gives them; a date or nothing: half a minute. Five minutes at most
    quiet = Date.now() + 1000 * Math.min(300, after && isFinite(Number(after)) ? Number(after) : 30);
  }
  const data: any = await res.json().catch(() => ({}));
  if (!res.ok) {
    const text =
      (typeof data.error === 'string' ? data.error : data.errorMessage) ??
      [...(data.errorMessages ?? []), ...Object.values(data.errors ?? {})].join(
        ". ",
      );
    throw new JiraError(text || `${res.status} ${res.statusText}`, res.status, data.errors);
  }
  return data;
}
