import { AsyncLocalStorage } from 'node:async_hooks';
import { env } from 'node:process';
import { catalogValidator, lifetime, projectCatalog } from './jira-catalog.ts';
import { boundedJson, maxBody, readKey, searchPath, sessionHash, type JiraCall, type ReadAuthority } from './jira-read.ts';

type Send = (validator?: string) => Promise<Response>;
type Payload = { bytes: Uint8Array<ArrayBuffer>; status: number; type: string; retry?: string | null };
type Entry = { payload: Payload; validator: string; expires: number; timer: NodeJS.Timeout };
type Flight = { result: Promise<Response | Payload>; followers: number };

// The server hooks import this module before serving requests. Timers created
// inside a handler would otherwise retain its SvelteKit event, including cookies.
const outsideRequest = AsyncLocalStorage.snapshot();

const freshResponse = ({ bytes, status, type, retry }: Payload) => new Response(bytes, {
	status, headers: { 'Content-Type': type, ...(retry && { 'Retry-After': retry }) }
});
const discard = (res: Response) => void res.body?.cancel().catch(() => {});
const signedOut = () => Response.json({ error: 'Sign in again' }, { status: 401 });

// One process owns the grants. No persistence, background fetches or credential store.
export class JiraCache {
	private readonly limit: number;
	private readonly ttl: number;
	private entries = new Map<string, Entry>();
	private flights = new Map<string, Flight>();
	private active = 0;
	private bypasses = new Set<{ key: string }>();
	private bytes = 0;
	private counts = { hits: 0, joined: 0, misses: 0, evictions: 0 };

	constructor(config: { JIRO_JIRA_CACHE_MIB?: string; JIRO_JIRA_CACHE_SECONDS?: string }) {
		const mib = config.JIRO_JIRA_CACHE_MIB ?? '0';
		const ttl = config.JIRO_JIRA_CACHE_SECONDS ?? '60';
		this.limit = /^\d+$/.test(mib) && +mib <= 128 ? +mib * 1024 * 1024 : 0;
		this.ttl = /^\d+$/.test(ttl) && +ttl <= 900 ? +ttl * 1000 : 0;
	}

	stats() {
		return { ...this.counts, entries: this.entries.size, bytes: this.bytes, active: this.active };
	}

	private remove(key: string) {
		const entry = this.entries.get(key);
		if (!entry) return;
		clearTimeout(entry.timer);
		this.entries.delete(key);
		this.bytes -= entry.payload.bytes.byteLength;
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

	private put(key: string, payload: Payload, validator: string, expires: number) {
		if (!(expires > Date.now()) || payload.bytes.length > maxBody) return;
		this.remove(key);
		while (this.entries.size >= 1024 || this.bytes + payload.bytes.length > this.limit) {
			this.remove(this.entries.keys().next().value!);
			this.counts.evictions++;
		}
		const timer = outsideRequest(() => setTimeout(() => this.remove(key), expires - Date.now()));
		timer.unref();
		this.entries.set(key, { payload, validator, expires, timer });
		this.bytes += payload.bytes.length;
	}

	async run(call: JiraCall, send: Send): Promise<Response> {
		if (!this.limit) return send();
		const { auth, request, path } = call;
		const origin: Send = async validator => {
			const res = await send(validator);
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
		const read = readKey(call);
		if (!read) return origin();
		const { key, kind } = read;
		// An overflow or retry runs outside the flight map. A second invalidation
		// must still win, without starting an unbounded chain of retries.
		const direct = async (recheck = false) => {
			if (auth.until <= Date.now() || (recheck && !auth.active())) return signedOut();
			const read = { key };
			this.bypasses.add(read);
			try {
				const result = await origin();
				if (!result.ok || (this.bypasses.has(read) && auth.until > Date.now())) return result;
				discard(result);
				if (auth.until <= Date.now() || !auth.active()) return signedOut();
				return Response.json({ error: 'Access changed. Refresh to try again.' }, { status: 503 });
			} finally {
				this.bypasses.delete(read);
			}
		};
		if (request.headers.has('cache-control') || request.headers.has('pragma')) {
			this.remove(key);
			this.flights.delete(key);
			return direct();
		}
		if (auth.until <= Date.now()) return signedOut();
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
			followers: 0, result: Promise.resolve().then(() => this.load(key, kind, auth, origin, flight, () => direct(true)))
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

	private async load(key: string, kind: string | undefined, auth: ReadAuthority, send: Send, flight: Flight, direct: () => Promise<Response>) {
		const started = Date.now();
		const current = () => this.flights.get(key) === flight;
		if (!current()) return direct();
		// Avoid pinning the payload after expiry or revocation while awaiting Jira.
		const validator = this.entries.get(key)?.validator;
		const res = await send(validator);
		const old = current() ? this.entries.get(key) : undefined;
		const retry = () => {
			discard(res);
			return direct();
		};
		if (validator && res.status === 304) {
			// A 304 cannot extend the original deadline, nor revive an evicted entry.
			const tag = res.headers.get('etag');
			const expires = Math.min(old?.expires ?? 0, started + lifetime(res.headers, this.ttl, started));
			if (old && old.validator === validator && expires > Date.now() && (!tag || tag === validator)) {
				this.put(key, old.payload, old.validator, expires);
				this.counts.hits++;
				return old.payload;
			}
			if (old) this.remove(key);
			return retry();
		}
		if (old) this.remove(key);
		if (res.ok && (!current() || auth.until <= Date.now())) return retry();
		const failure = res.status >= 400;
		if ((!failure && res.status !== 200) || ((failure || !kind) && !flight.followers)) return res;
		const raw = await boundedJson(res);
		if (failure) {
			if (!raw) return res;
			discard(res);
			return { bytes: raw, type: res.headers.get('content-type')!, status: res.status, retry: res.headers.get('retry-after') };
		}
		if (!current() || auth.until <= Date.now()) return retry();
		if (!raw) return res;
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
