import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from 'node:process';
import { allowsContent, categories, contentLifetime, projectContent, type ContentRead } from './jira-content.ts';
import { inventoryEnabled, type InventoryConfig } from './minimization.ts';
import { catalogValidator, entityTag, lifetime, projectCatalog } from './jira-catalog.ts';
import { boundedBody, maxBody, readKey, searchPath, sessionHash, type JiraCall, type ReadAuthority } from './jira-read.ts';

type Send = (validator?: string, listUrl?: string) => Promise<Response>;
type Payload = { bytes: Uint8Array<ArrayBuffer>; status: number; type: string; retry?: string | null };
type Subjects = { client: string; site: string; collected: number; accounts: Set<string> };
type Entry = {
	payload: Payload; validator: string; expires: number; timer: NodeJS.Timeout;
	people?: Subjects; parent?: string; children?: Set<string>;
};
type Flight = { result: Promise<Response | Payload>; followers: number };

// The server hooks import this module before serving requests. Timers created
// inside a handler would otherwise retain its SvelteKit event, including cookies.
const outsideRequest = AsyncLocalStorage.snapshot();

const freshResponse = ({ bytes, status, type, retry }: Payload) => new Response(bytes, {
	status, headers: { 'Content-Type': type, ...(retry && { 'Retry-After': retry }) }
});
const discard = (res: Response) => void res.body?.cancel().catch(() => {});
// A credential refresh invalidates the response, not the user's session.
const accessChanged = (auth: ReadAuthority) => auth.sessionAlive?.()
	? Response.json({ error: 'Access changed. Refresh to try again.' }, { status: 503 })
	: Response.json({ error: 'Sign in again' }, { status: 401 });

// One process owns the grants. No persistence, background fetches or credential store.
export class JiraCache {
	private readonly limit: number;
	private readonly ttl: number;
	private readonly enabled: Set<string>;
	private entries = new Map<string, Entry>();
	private flights = new Map<string, Flight>();
	private active = 0;
	private bypasses = new Set<{ key: string }>();
	private bytes = 0;
	private counts = { hits: 0, joined: 0, misses: 0, evictions: 0 };

	constructor(config: InventoryConfig & {
		JIRO_PRIVACY_REPORTER_ACCOUNT?: string; JIRO_JIRA_CACHE_MIB?: string; JIRO_JIRA_CACHE_SECONDS?: string; JIRO_JIRA_CONTENT_CACHE?: string;
	}) {
		const mib = config.JIRO_JIRA_CACHE_MIB ?? '0';
		const ttl = config.JIRO_JIRA_CACHE_SECONDS ?? '60';
		this.limit = /^\d+$/.test(mib) && +mib <= 128 ? +mib * 1024 * 1024 : 0;
		this.ttl = /^\d+$/.test(ttl) && +ttl <= 900 ? +ttl * 1000 : 0;
		const reporter = config.JIRO_PRIVACY_REPORTING !== '1' || config.JIRO_PRIVACY_REPORTER_ACCOUNT?.trim();
		this.enabled = categories(inventoryEnabled(config) && reporter && this.ttl ? config.JIRO_JIRA_CONTENT_CACHE : undefined);
	}

	stats() {
		return { ...this.counts, entries: this.entries.size, bytes: this.bytes, active: this.active };
	}

	// The reporting worker takes a short-lived snapshot, never a browsing history.
	// Only live, structured identities belong to this client and site.
	people({ id, site }: { id: string; site: string }, now = Date.now()) {
		const oldest = new Map<string, number>();
		for (const { people, expires } of this.entries.values()) {
			if (!people || people.client !== id || people.site !== site || expires <= now) continue;
			for (const account of people.accounts) {
				oldest.set(account, Math.min(people.collected, oldest.get(account) ?? Infinity));
			}
		}
		return oldest;
	}

	oldest({ id, site }: { id: string; site: string }, account: string) {
		let first: number | undefined;
		const now = Date.now();
		for (const { people, expires } of this.entries.values()) {
			if (people && people.client === id && people.site === site && expires > now &&
				people.accounts.has(account)) first = Math.min(first ?? Infinity, people.collected);
		}
		return first;
	}

	private remove(key: string) {
		const entry = this.entries.get(key);
		if (!entry) return;
		clearTimeout(entry.timer);
		this.entries.delete(key);
		this.bytes -= entry.payload.bytes.byteLength;
		if (entry.parent) this.entries.get(entry.parent)?.children?.delete(key);
		for (const child of entry.children ?? []) this.remove(child);
	}

	// Removing a flight also revokes its right to publish. A replacement under
	// the same key is a distinct object, including while an old body drains.
	clear(session?: string) {
		if (!this.limit) return;
		const prefix = session ? sessionHash(session) : '';
		for (const key of this.entries.keys()) if (key.startsWith(prefix)) this.remove(key);
		for (const key of this.flights.keys()) if (key.startsWith(prefix)) this.flights.delete(key);
		for (const read of this.bypasses) if (read.key.startsWith(prefix)) this.bypasses.delete(read);
	}

	observe(status: number, session?: string) {
		if (session && (status === 401 || status === 403 || status === 404)) this.clear(session);
	}

	private put(key: string, payload: Payload, validator: string, expires: number, people?: Subjects, parent?: string) {
		if (!(expires > Date.now()) || payload.bytes.length > maxBody) return;
		this.remove(key);
		while (this.entries.size >= 1024 || this.bytes + payload.bytes.length > this.limit) {
			this.remove(this.entries.keys().next().value!);
			this.counts.evictions++;
		}
		if (parent) {
			const issue = this.entries.get(parent);
			if (!issue || issue.expires <= Date.now()) return;
			expires = Math.min(expires, issue.expires);
			(issue.children ??= new Set()).add(key);
		}
		const timer = outsideRequest(() => setTimeout(() => this.remove(key), expires - Date.now()));
		timer.unref();
		this.entries.set(key, { payload, validator, expires, timer, people, parent });
		this.bytes += payload.bytes.length;
	}

	async run(call: JiraCall, send: Send): Promise<Response> {
		if (!this.limit) return send();
		const { auth, request, path } = call;
		const origin: Send = async (validator, listUrl) => {
			const res = await send(validator, listUrl);
			this.observe(res.status, auth?.session);
			return res;
		};
		if (request.method !== 'GET' && !(request.method === 'POST' && searchPath.test(path))) {
			// A role or workflow change can affect other sessions. Fence both
			// sides of a write, including a lost reply following an accepted write.
			this.clear();
			try { return await origin(); } finally { this.clear(); }
		}
		if (!auth) return origin();
		const read = readKey(call, this.enabled);
		if (!read) return origin();
		const { key, kind, content } = read;
		// An overflow or retry runs outside the flight map. A second invalidation
		// must still win, without starting an unbounded chain of retries.
		const direct = async (recheck = false) => {
			if (auth.until <= Date.now() || (recheck && !auth.active())) return accessChanged(auth);
			const read = { key };
			this.bypasses.add(read);
			try {
				const result = await origin();
				if (!result.ok || (this.bypasses.has(read) && auth.until > Date.now())) return result;
				discard(result);
				if (auth.until <= Date.now() || !auth.active()) return accessChanged(auth);
				return Response.json({ error: 'Access changed. Refresh to try again.' }, { status: 503 });
			} finally {
				this.bypasses.delete(read);
			}
		};
		// Browser no-store fetches for images send no-cache on the wire. An
		// authenticated revalidation is mandatory here even without this directive.
		const image = content?.category === 'images';
		const bypass = ['cache-control', 'pragma'].some(name => request.headers.has(name) &&
			(!image || request.headers.get(name)?.toLowerCase() !== 'no-cache'));
		if (bypass || (image && new URL(request.url).searchParams.has('jiro-retry'))) {
			this.remove(key);
			this.flights.delete(key);
			return direct();
		}
		if (auth.until <= Date.now()) return accessChanged(auth);
		// Comment pages have no trustworthy Space or issue security fields.
		// Only the matching retained full detail can establish eligibility.
		if (content?.parent && (this.entries.get(content.parent)?.expires ?? 0) <= Date.now()) return direct();
		const old = this.entries.get(key);
		if (old) {
			if (old.expires <= Date.now()) this.remove(key);
			else if (!old.validator) {
				this.entries.delete(key);
				this.entries.set(key, old);
				this.counts.hits++;
				return freshResponse(old.payload);
			}
		}

		const current = this.flights.get(key);
		if (current) {
			if (current.followers >= 8) return direct();
			current.followers++;
			const result = await current.result;
			if (result instanceof Response) {
				// Do not amplify a denial, throttling or provider outage for the same read.
				if (!result.ok) {
					const retry = result.headers.get('retry-after');
					return new Response(null, { status: result.status, headers: retry ? { 'Retry-After': retry } : {} });
				}
				return direct(true);
			}
			this.counts.joined++;
			return freshResponse(result);
		}
		if (this.active >= Math.min(32, this.limit / maxBody)) return direct();

		this.active++;
		this.counts.misses++;
		const flight: Flight = {
			followers: 0, result: Promise.resolve().then(() => this.load(key, kind, content, auth, origin, flight, () => direct(true)))
		};
		this.flights.set(key, flight);
		try {
			const result = await flight.result;
			return result instanceof Response ? result : freshResponse(result);
		} finally {
			this.active--;
			if (this.flights.get(key) === flight) this.flights.delete(key);
		}
	}

	private async load(key: string, kind: string | undefined, content: ContentRead | undefined,
		auth: ReadAuthority, send: Send, flight: Flight, direct: () => Promise<Response>) {
		const started = Date.now();
		const current = () => this.flights.get(key) === flight;
		if (!current()) return direct();
		// Avoid pinning the payload after expiry or revocation while awaiting Jira.
		const validator = this.entries.get(key)?.validator;
		const res = await send(validator, content?.get);
		const old = current() ? this.entries.get(key) : undefined;
		const retry = () => {
			discard(res);
			return direct();
		};
		if (validator && res.status === 304) {
			// A 304 cannot extend the original deadline, nor revive an evicted entry.
			const tag = res.headers.get('etag');
			const expires = Math.min(old?.expires ?? 0, started + lifetime(res.headers, this.ttl, started));
			if (old && old.validator === validator && expires > Date.now() &&
				(content ? allowsContent(content, res.headers) && tag === validator : !tag || tag === validator)) {
				if (expires === old.expires) {
					this.entries.delete(key);
					this.entries.set(key, old);
				} else this.put(key, old.payload, old.validator, expires, old.people, old.parent);
				this.counts.hits++;
				return old.payload;
			}
			if (old) this.remove(key);
			return retry();
		}
		if (old) this.remove(key);
		if (res.ok && (!current() || auth.until <= Date.now())) return retry();
		// Never reuse a POST response under a GET validator. Unsupported GETs
		// fall back to the original, uncached POST for this request only.
		if (content?.get && [400, 405, 414, 431].includes(res.status)) return retry();
		// A waiting request is a separate consumer even with zero local retention.
		// Return the original stream to its caller only. Followers take the guarded
		// direct path on success, or receive just the failure status and retry delay.
		const shareUntil = started + lifetime(res.headers, Infinity, started);
		if (!(shareUntil > Date.now()) || res.headers.has('location') || (content && !allowsContent(content, res.headers))) return res;
		const failure = res.status >= 400;
		const tag = content && entityTag(res.headers);
		const until = content && tag && !tag.startsWith('W/') ?
			Math.min(auth.until, started + lifetime(res.headers, Math.min(this.ttl, contentLifetime(content)), started)) : 0;
		if ((!failure && res.status !== 200) || ((failure || (!kind && until <= Date.now())) && !flight.followers)) return res;
		const raw = await boundedBody(res, !failure && content?.category === 'images');
		if (!failure && (!current() || auth.until <= Date.now())) return retry();
		if (!raw || shareUntil <= Date.now()) return res;
		if (failure) {
			discard(res);
			return { bytes: raw, type: res.headers.get('content-type')!, status: res.status, retry: res.headers.get('retry-after') };
		}
		if (content && tag && until > Date.now()) {
			const projected = projectContent(content.category, raw, this.enabled);
			if (projected) {
				const type = content.category === 'images' ? res.headers.get('content-type')! : 'application/json';
				const payload = { bytes: projected.bytes, type, status: 200 };
				this.put(key, payload, tag, until, projected.subjects.length ? {
					client: auth.client, site: auth.site, accounts: new Set(projected.subjects), collected: started
				} : undefined, content.parent);
				discard(res);
				return payload;
			}
		}
		const bytes = kind && projectCatalog(kind, raw);
		if (kind && bytes) {
			const payload = { bytes, type: 'application/json', status: 200 };
			const validator = catalogValidator(kind, res.headers);
			const expires = Math.min(auth.until, started + lifetime(res.headers, this.ttl, started));
			if (validator !== null) this.put(key, payload, validator, expires);
			discard(res);
			return payload;
		}
		if (!flight.followers) return res;
		discard(res);
		return { bytes: raw, type: res.headers.get('content-type')!, status: 200 };
	}
}

export const jiraCache = new JiraCache(env);
