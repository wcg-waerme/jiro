// Jira's REST API through the /api/jira proxy. Lists use API v2 on both Cloud and Server/DC. An opened issue's rich text
// comes from v3 on Cloud (ADF document trees, edited in Tiptap) and v2 on Server/DC (wiki markup, kept as plain text).
import type { Adf, File } from "./adf.ts";
import { holdUpdate } from "#lib/shared/helpers/update-lock.ts";

export type Kind = "cloud" | "server";
/** ADF on Cloud, wiki markup on Server/DC. */
export type Rich = string | Adf | null;
/** Jira's status categories: every workflow's statuses fall in one of these. */
export type Cat = "new" | "indeterminate" | "done";
/** `avatar`: Jira's image URL (Cloud's are public; Server/DC's need the browser signed in to Jira). */
export type User = { id: string; name: string; avatar?: string };
export type Status = { id: string; name: string; cat: Cat };
export type Comment = {
  id: string;
  parentId?: string;
  /** Group or role visibility. Never downgrade a restricted reply to a public comment. */
  restricted?: boolean;
  author: User | null;
  body: Rich;
  created: string;
  pending?: boolean;
  jsdPublic?: boolean;
};
/** One edit from the issue's changelog: who changed which fields, from what to what. */
export type Change = {
  id: string;
  author: User | null;
  created: string;
  /** `date`: from and to are days or times; `added`/`removed`: a list field's (labels) values that came and went. */
  items: Array<{ id?: string; field: string; from: string | null; to: string | null; date?: boolean; added?: string[]; removed?: string[] }>;
};
/** A file attached to the issue; its description and comments show it by name (ADF `media`). */
export type Attachment = File & { size: number; created: string; author: User | null };
export type Transition = { id: string; name: string; to: Status; hasScreen?: boolean };
/** Another issue as a parent, subtask or link shows it. */
export type Ref = { key: string; summary: string; status: Status; type: string; typeIcon?: string };
/** A link to another issue, `label` from this issue's side ("blocks", "is blocked by"); `id`: Jira's, to remove it. */
export type Link = { id: string; label: string; issue: Ref };
/** A sprint not yet completed; a board's have its dates and goal. */
export type Sprint = { id: number; name: string; state: 'active' | 'future'; start?: string; end?: string; goal?: string };
/** A kind of link, as Jira names its two sides: "blocks" (outward) and "is blocked by" (inward). */
export type LinkType = { id: string; name: string; outward: string; inward: string };
/** Time tracking, in seconds: logged, the original estimate, and what is left. */
export type Time = { spent: number; estimate: number; remaining: number };
/**
 * One piece of a field's value, whatever the field: a person, an issue key, a date, a link or text. A field's value is
 * a list of them, empty when the field is.
 */
/** `icon`: a value's own picture beside its text (a team's avatar). */
export type Item = { text?: string; href?: string; key?: string; user?: User; at?: string; icon?: string };
/** A field outside the ones Jiro shows itself, as Jira names it, read into items. */
export type Prop = { name: string; items: Item[] };
export type Issue = {
  key: string;
  summary: string;
  status: Status;
  type: string;
  typeIcon?: string;
  priority: string | null;
  /** Jira's icon of the priority: public, unlike the type's. */
  priorityIcon?: string;
  assignee: User | null;
  reporter: User | null;
  /** `avatar`: Jira's URL of the project's icon, only through the proxy (Cloud serves it signed in). */
  project: { key: string; name: string; avatar?: string; type?: string };
  labels: string[];
  created: string;
  updated: string;
  /** When it was resolved (else when a Done one got there), and its due date (a day, `2026-12-10`); null when not. */
  resolved?: string | null;
  due?: string | null;
  /** The site's Start date field (a day), as Timeline starts a bar: only from a view's sync, as the team. */
  start?: string | null;
  /** The site's Atlassian Team field's team, by name: only from a view's sync (it knows the field's id). */
  team?: string | null;
  /** Who reviews it, in the site's Reviewer field (one user or several): only from a view's sync, as the team. */
  reviewers?: User[];
  /** Jira's resolution ("Done", "Won't Do"); null when the workflow sets none. */
  resolution?: string | null;
  // only after the issue was opened
  description?: Rich;
  attachments?: Attachment[];
  comments?: Comment[];
  history?: Change[];
  transitions?: Transition[];
  parent?: Ref | null;
  /** Subtasks, or an epic's issues (whose `parent` it is). */
  subtasks?: Ref[];
  links?: Link[];
  /** Only where the site tracks time. */
  time?: Time;
  /** The sprint it is in, active or to come; null: none (the backlog). Only where the site has Jira Software's Sprint field. */
  sprint?: Sprint | null;
  /** Whether I watch it, and how many do. */
  watching?: boolean;
  watchers?: number;
  /** Every other field the issue has filled, by id; which of them show is fields.ts's call. */
  props?: Record<string, Prop>;
  /** `updated` as it was when the comments and changes above were fetched: older than `updated`, they miss the latest. */
  detailed?: string;
};
export type Me = { user: User; site: string; kind: Kind; sessionId?: string; oauth?: true };
/** A board's column as Jira configures it: a name over one or more statuses. */
export type BoardColumn = { name: string; statuses: string[] };
/**
 * Something that lists issues by JQL: a built-in view, a Jira filter, a project, a board. A board's JQL and
 * columns come from its configuration, fetched the first time it is synced.
 */
export type View = {
  id: string;
  name: string;
  jql: string;
  avatar?: string;
  board?: {
    id: number;
    type: string;
    favourite?: boolean;
    columns?: BoardColumn[];
    /** When its JQL and columns were read from its configuration. */
    resolved?: number;
  };
  /** A project's version: the view of the issues it is the fix version of. Days as Jira writes them (`2026-12-20`). */
  release?: { project: string; start: string | null; date: string | null; released: boolean };
};

// Keep keywords in strings, keys and nested expressions intact when combining filters.
export function splitQuery(s: string) {
  let depth = 0, start = 0, or = false;
  const terms: string[] = [];
  let order = '';
  for (const match of s.matchAll(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\(|\)|(?<![^\s)])(?:AND|OR|ORDER\s+BY)(?![^\s(])/gi)) {
    const t = match[0].toUpperCase();
    if (t === '(') depth++;
    else if (t === ')') depth--;
    else if (!depth && t === 'OR') or = true;
    else if (!depth && t === 'AND') {
      terms.push(s.slice(start, match.index).trim());
      start = match.index + t.length;
    } else if (!depth && t.startsWith('ORDER')) {
      order = s.slice(match.index + t.length).trim();
      s = s.slice(0, match.index);
      break;
    }
  }
  const where = s.trim();
  terms.push(s.slice(start).trim());
  return { where, order, or, terms: or ? [where] : terms.filter(Boolean) };
}
/** `jql` narrowed by `extra`, its ORDER BY kept at the end. */
export function and(jql: string, extra: string) {
  const { where, order } = splitQuery(jql);
  return (where ? '(' + where + ') AND ' : '') + '(' + extra + ')' + (order ? ' ORDER BY ' + order : '');
}

const LISTED = [
  "summary",
  "status",
  "issuetype",
  "priority",
  "assignee",
  "reporter",
  "project",
  "labels",
  "created",
  "updated",
];
/** What a list fetches of an issue: the above, and the dates Insights counts (they still show as an opened issue's fields). */
export const FIELDS = [...LISTED, "resolutiondate", "statuscategorychangedate", "duedate", "resolution", "parent"];
/** An opened issue's fields: all of them, the custom ones too (fields.ts picks what shows). */
export const DETAIL = ["*all"];

// fields Jiro shows in its own places; the rest become `props`
export const OWN = new Set([...LISTED, "description", "comment", "attachment", "parent", "subtasks", "issuelinks", "timetracking", "worklog", "watches"]);

// Jira's working time: a week of 5 days, a day of 8 hours (its defaults; a site may set others)
const UNITS: Record<string, number> = { w: 5 * 8 * 3600, d: 8 * 3600, h: 3600, m: 60 };

/** Seconds of a duration as Jira writes it ("1d 2h 30m", "1.5h", "45m"); a bare number is minutes. NaN: not one. */
export function secs(text: string): number {
  const t = text.trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(t)) return Number(t) * 60;
  const parts = [...t.matchAll(/(\d+(?:\.\d+)?)\s*([wdhm])/g)];
  if (!parts.length || t.replace(/(\d+(?:\.\d+)?)\s*([wdhm])/g, "").trim()) return NaN;
  return Math.round(parts.reduce((s, [, n, u]) => s + Number(n) * UNITS[u], 0));
}

/** A duration in Jira's words: "1d 2h 30m"; "0m" for none. */
export function dur(s: number): string {
  const out: string[] = [];
  let left = Math.max(0, Math.round(s / 60) * 60);
  for (const [u, n] of Object.entries(UNITS))
    if (left >= n) {
      out.push(`${Math.floor(left / n)}${u}`);
      left %= n;
    }
  return out.join(" ") || "0m";
}

export const CATS: Cat[] = ["new", "indeterminate", "done"];
export const CAT_LABEL: Record<Cat, string> = {
  new: "To do",
  indeterminate: "In progress",
  done: "Done",
};

export const user = (u: any): User | null =>
  u
    ? {
        id: u.accountId ?? u.name ?? u.key,
        name: u.displayName,
        avatar: u.avatarUrls?.["48x48"],
      }
    : null;
const cat = (k: string | undefined): Cat =>
  k === "done" || k === "indeterminate" ? k : "new";
export const status = (s: any): Status => ({
  id: s.id,
  name: s.name,
  cat: cat(s.statusCategory?.key),
});
// Some imports have only a filename and a generic type. This is a preview hint,
// never a replacement for the Content-Type or sandbox headers on the file itself.
function attachmentMime(a: any) {
  const type = String(a.mimeType ?? "").trim().toLowerCase();
  if (type && type !== "application/octet-stream") return type;
  const ext = /\.(png|jpe?g|gif|webp|avif|bmp|heic|heif)$/i.exec(a.filename)?.[1].toLowerCase();
  return ext ? `image/${ext === "jpg" ? "jpeg" : ext}` : type;
}

export const attachment = (a: any): Attachment => ({
  id: String(a.id),
  name: a.filename,
  mime: attachmentMime(a),
  size: a.size ?? 0,
  created: a.created,
  author: user(a.author),
});
export const normalizeComment = (c: any): Comment => ({
  id: String(c.id),
  ...(c.parentId != null && c.parentId !== "" && { parentId: String(c.parentId) }),
  ...(c.visibility != null && { restricted: true }),
  author: user(c.author),
  body: c.body ?? null,
  created: c.created,
  ...(typeof c.jsdPublic === "boolean" && { jsdPublic: c.jsdPublic }),
});

const ref = (r: any): Ref => ({
  key: r.key,
  summary: r.fields?.summary ?? "",
  status: r.fields?.status ? status(r.fields.status) : { id: "", name: "", cat: "new" },
  type: r.fields?.issuetype?.name ?? "",
  typeIcon: r.fields?.issuetype?.iconUrl,
});

const KEY = /^[A-Z][A-Z0-9_]+-\d+$/;

/**
 * Any field's value as items, by the shape Jira gives it, not by which field it is: people, options (a cascading one as
 * "parent › child"), versions, components, teams, sprints by their name; dates by the schema; an issue key and a URL
 * as links. Objects with nothing to show (time tracking, votes, Development's summary) give nothing.
 */
export function items(v: any, schema: { type?: string; items?: string } = {}): Item[] {
  if (v == null || v === "") return [];
  if (Array.isArray(v)) return v.flatMap((x) => items(x, { type: schema.items }));
  if (typeof v !== "object") {
    const s = String(v);
    if (schema.type === "date" || schema.type === "datetime") return [{ at: s }];
    if (/^https?:\/\/\S+$/.test(s)) return [{ text: s, href: s }];
    if (KEY.test(s)) return [{ key: s }];
    // ponytail: an empty JSON object string ("{}") is Development's nothing-to-show
    return s === "{}" ? [] : [{ text: s }];
  }
  if (v.displayName && (v.accountId || v.key || v.name)) return [{ user: user(v)! }];
  if (v.key && v.fields) return [{ key: v.key }];
  const name = v.value ?? v.name ?? v.title;
  if (typeof name !== "string") return [];
  const icon = v.avatarUrl ?? v.iconUrl;
  return [{ text: v.child?.value ? `${name} › ${v.child.value}` : name, ...(typeof icon === "string" && { icon }) }];
}

/**
 * One changelog item, read by the field's schema: its name as the issue shows it (not "duedate"), a date as a date
 * (Jira writes "2026-12-09 00:00:00.0"), a list (labels, options, versions) as what was added and removed.
 */
function change(i: any, name?: string, schema?: { type?: string; items?: string }): Change["items"][number] {
  const field = name ?? i.field;
  const id: string | undefined = i.fieldId;
  const from: string | null = i.fromString || null;
  const to: string | null = typeof i.toString === "string" && i.toString ? i.toString : null;
  if (schema?.type === "date" || schema?.type === "datetime") {
    const at = (s: string | null) => (s && (schema.type === "date" ? s.slice(0, 10) : s.replace(" ", "T").replace(/\.\d+$/, "")));
    return { id, field, from: at(from), to: at(to), date: true };
  }
  if (schema?.type === "array") {
    // labels are space-separated, the rest (options, versions, people) comma-separated
    // ponytail: a value with a comma in it splits in two
    const by = schema.items === "string" ? /[\s,]+/ : /,\s*/;
    const a = new Set(from?.split(by).filter(Boolean));
    const b = new Set(to?.split(by).filter(Boolean));
    return { id, field, from, to, added: [...b].filter((x) => !a.has(x)), removed: [...a].filter((x) => !b.has(x)) };
  }
  return { id, field, from, to };
}

/**
 * An issue from Jira's JSON; description, comments and transitions only when the answer has them (a list's issue is
 * spread over the cached one, so an absent key keeps what the last opening fetched).
 */
export function normalize(raw: any): Issue {
  const f = raw.fields;
  const issue: Issue = {
    key: raw.key,
    summary: f.summary ?? "",
    status: status(f.status),
    type: f.issuetype?.name ?? "",
    typeIcon: f.issuetype?.iconUrl,
    priority: f.priority?.name ?? null,
    priorityIcon: f.priority?.iconUrl,
    assignee: user(f.assignee),
    reporter: user(f.reporter),
    project: {
      key: f.project?.key ?? "",
      name: f.project?.name ?? "",
      type: f.project?.projectTypeKey ?? "",
      avatar: f.project?.avatarUrls?.["32x32"],
    },
    labels: f.labels ?? [],
    created: f.created,
    updated: f.updated,
    // a workflow that never sets a resolution: when it went to Done (Cloud only)
    resolved: f.resolutiondate ?? (f.status?.statusCategory?.key === "done" ? f.statuscategorychangedate : null) ?? null,
    due: f.duedate ?? null,
    resolution: f.resolution?.name ?? null,
  };
  if ("description" in f) issue.description = f.description;
  if ("parent" in f) issue.parent = f.parent ? ref(f.parent) : null;
  if (f.subtasks) issue.subtasks = f.subtasks.map(ref);
  if (f.issuelinks)
    issue.links = f.issuelinks.map((l: any) => ({
      id: String(l.id),
      label: l.outwardIssue ? l.type.outward : l.type.inward,
      issue: ref(l.outwardIssue ?? l.inwardIssue),
    }));
  // there only where the site tracks time ({} with nothing logged)
  if (f.timetracking) {
    const t = f.timetracking;
    issue.time = { spent: t.timeSpentSeconds ?? 0, estimate: t.originalEstimateSeconds ?? 0, remaining: t.remainingEstimateSeconds ?? 0 };
  }
  if (f.watches) {
    issue.watching = !!f.watches.isWatching;
    issue.watchers = f.watches.watchCount ?? 0;
  }
  // with `expand=names,schema` (an opened issue): every other filled field, read by its schema type
  if (raw.names && raw.schema) {
    issue.props = {};
    for (const [id, v] of Object.entries(f)) {
      if (OWN.has(id) || !raw.schema[id]) continue;
      const it = items(v, raw.schema[id]);
      if (it.length) issue.props[id] = { name: raw.names[id] ?? id, items: it };
    }
    if (f.issuerestriction?.shouldDisplay || Object.keys(f.issuerestriction?.issuerestrictions ?? {}).length)
      issue.props.issuerestriction = { name: 'Restrictions', items: [{ text: 'Restricted' }] };
  }
  if (f.attachment) issue.attachments = f.attachment.map(attachment);
  if (f.comment) issue.comments = f.comment.comments.map(normalizeComment);
  // Cloud lists the newest first, Server/DC the oldest: oldest first, like comments
  if (raw.changelog)
    issue.history = raw.changelog.histories
      .map((h: any) => ({
        id: h.id,
        author: user(h.author),
        created: h.created,
        items: h.items.map((i: any) => change(i, raw.names?.[i.fieldId], raw.schema?.[i.fieldId])),
      }))
      .sort((a: Change, b: Change) => a.created.localeCompare(b.created));
  if (raw.transitions)
    issue.transitions = raw.transitions.map((t: any) => ({
      id: t.id,
      name: t.name,
      to: status(t.to),
      hasScreen: t.hasScreen,
    }));
  return issue;
}

/** The keys among `fresh` whose cached copy is missing or older: the only ones worth fetching in full. */
export const stale = (
  cached: Record<string, Issue>,
  fresh: Array<{ key: string; updated: string }>,
) =>
  fresh.filter((f) => cached[f.key]?.updated !== f.updated).map((f) => f.key);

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
/** The site the calls go to. */
export function useSite(site: string, session?: string) {
  host = new URL(site).host;
  sessionId = session;
}
/** The proxy's URL of `path` under the site's /rest/: a call's, or an <img>'s. */
export const rest = (path: string) => `/api/jira/${host}/${path}`;

// Jira's rate limit (429): until the time it names nothing more is asked of it, a call answers that 429 itself
let quiet = 0;

/**
 * One call to Jira's REST API (`path` after /rest/); a non-2xx answer throws Jira's own message. `body`: JSON, or a
 * form (an attachment's files), sent as it is.
 */
export async function api<T = any>(
  method: string,
  path: string,
  body?: unknown,
  options?: { keepalive: boolean },
): Promise<T> {
  const release = method === "GET" || (method === "POST" && /^api\/[23]\/search(?:\/jql)?$/.test(path)) ? undefined : holdUpdate();
  try {
    return await call<T>(method, path, body, options);
  } finally {
    release?.();
  }
}

async function call<T>(method: string, path: string, body?: unknown, options?: { keepalive: boolean }): Promise<T> {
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

/**
 * Every issue `jql` finds, up to `cap`, with `fields`. Cloud pages by token (/search/jql; its /search is gone),
 * Server/DC by offset.
 */
export async function search(
  kind: Kind,
  jql: string,
  fields: string[],
  cap = 1000,
): Promise<any[]> {
  const out: any[] = [];
  if (kind === "cloud") {
    let next: string | undefined;
    do {
      const r = await api("POST", "api/2/search/jql", {
        jql,
        fields,
        maxResults: 100,
        nextPageToken: next,
      });
      out.push(...r.issues);
      next = r.nextPageToken;
    } while (next && out.length < cap);
  } else {
    for (;;) {
      const r = await api("POST", "api/2/search", {
        jql,
        fields,
        maxResults: 100,
        startAt: out.length,
      });
      out.push(...r.issues);
      if (!r.issues.length || out.length >= r.total || out.length >= cap) break;
    }
  }
  return out.slice(0, cap);
}
