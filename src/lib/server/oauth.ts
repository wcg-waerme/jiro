import { jiraCache } from './jira-cache.ts';
import { inventoryEnabled, minimizeData } from '#lib/server/minimization.ts';
import { bindInventory, requireInventory, ensureSchedule, expireUntracked, inventory, knownAccount, prepareRemoval, prepareSubject, privacyGeneration, report, ReportingError, tag } from './privacy.ts';
import { ensureSettings, touchSettings } from './preference-review.ts';
import { env, getBuiltinModule } from 'node:process';
import { join, isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { JIRO_HOSTS, JIRO_READONLY, JIRO_SECRET } from '$app/env/private';
import { listed } from './guard.ts';
import { seal, unseal } from './seal.ts';
import { CALLBACK, CLOUD_SITE, loginScopes, noFeatures, PLANNING_SCOPES, SCOPES } from '#lib/shared/jira/oauth.ts';
import type { Session } from './session.ts';
import { binding, requiresOAuth, upgrade } from './upgrades.ts';

// A temporary client configuration error must not reopen an upgraded account to token sign-in.
export function installation() {
	const { JIRO_OAUTH_SITE: site, JIRO_DATA_DIR: dir } = env;
	if (!dir || !isAbsolute(dir) || !site || !CLOUD_SITE.test(site) || !JIRO_HOSTS || !listed(new URL(site).host, JIRO_HOSTS)) return null;
	return { site, dir };
}

/** Explicitly opt into one site. Neither the redirect URI nor the site comes from request headers. */
export function config() {
	const { ORIGIN: origin, JIRO_OAUTH_CLIENT_ID: id, JIRO_OAUTH_CLIENT_SECRET: secret } = env;
	const target = installation();
	if (!target || !origin || !/^https:\/\/[a-z0-9.-]+(:\d+)?$/i.test(origin) || !id || !secret || !JIRO_SECRET || JIRO_SECRET.length < 32)
		return null;
	return { ...target, origin, id, secret, redirect: origin + CALLBACK, key: JIRO_SECRET };
}
type Config = NonNullable<ReturnType<typeof config>>;

let database: DatabaseSync | undefined;
function grants(c: Pick<Config, 'dir'>) {
	if (database) return database;
	// Lazy so the token-only path needs neither SQLite nor a writable filesystem.
	const db = new (getBuiltinModule('node:sqlite')!.DatabaseSync)(join(c.dir, 'grants.sqlite'));
	db.exec('CREATE TABLE IF NOT EXISTS grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	db.exec('CREATE INDEX IF NOT EXISTS grant_expiry ON grants(expires)');
	database = db;
	return db;
}

export function expireSessions() {
	const target = installation();
	if (target && !inventoryEnabled()) expireUntracked(grants(target));
}

export function preferenceStore(c: Config, account: string) {
	if (!inventoryEnabled()) throw new ReportingError('invalid');
	return { db: grants(c), tag: tag(c, account) };
}

export function reportingStore() {
	const target = installation();
	if (!target || env.JIRO_PRIVACY_REPORTING !== '1') throw new ReportingError('invalid');
	return grants(target);
}

type Tokens = { access: string; refresh: string; expires: number; scope: string };
type Grant = Tokens & { collected?: number; cloud: string; site: string; account: string; session: string; client?: string; planning?: boolean };
export function products() {
	const planning = env.JIRO_PLANNING === '1';
	return {
		planning, write: planning && !JIRO_READONLY && env.JIRO_PLANNING_WRITE === '1',
		assets: env.JIRO_ASSETS === '1', confluence: env.JIRO_CONFLUENCE === '1'
	};
}
const requested = () => loginScopes(products());
// Older grants predate the unified scope set. Only trust what they actually requested.
const savedScope = (grant: Grant) => grant.scope ?? [SCOPES, ...(grant.planning ? PLANNING_SCOPES : [])].join(' ');
function features(grant: Grant) {
	const granted = new Set(savedScope(grant).split(' '));
	if (!requested().split(' ').every(scope => granted.has(scope))) return { ...noFeatures, renew: true };
	const enabled = products();
	const issueWrites = !JIRO_READONLY && (enabled.assets || enabled.confluence);
	return { ...enabled, ...(issueWrites && { issueWrites }), renew: false };
}
const gateway = (cloud: string) => 'https://api.atlassian.com/ex/jira/' + cloud;
const auth = 'https://auth.atlassian.com';
const flowTTL = 600_000;
const sessionTTL = 30 * 86_400_000;

export async function begin(c: Config, current?: Session, account?: string, reconnect = false, renew?: { account: string; cloud: string }) {
	const state = crypto.randomUUID();
	const scope = requested();
	const challenge = await seal(JSON.stringify({ state, site: c.site, previous: binding(current), account, reconnect, renew, scope, client: c.id, until: Date.now() + flowTTL }), c.key);
	const query = new URLSearchParams({
		audience: 'api.atlassian.com', client_id: c.id, scope, redirect_uri: c.redirect,
		state, response_type: 'code', prompt: 'consent'
	});
	return { challenge, url: auth + '/authorize?' + query };
}

async function exchange(c: Config, flow: Record<string, string>, scope: string): Promise<Tokens | null> {
	const res = await fetch(auth + '/oauth/token', {
		method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ client_id: c.id, client_secret: c.secret, ...flow })
	});
	const data = await res.json();
	if (!res.ok && data.error === 'invalid_grant') return null;
	if (!res.ok || !data.access_token || !data.refresh_token || !(data.expires_in > 0)) throw new Error('Token exchange failed');
	if (data.scope !== undefined) {
		const granted = new Set(typeof data.scope === 'string' ? data.scope.split(/\s+/) : []);
		// The refresh token already proves offline_access. Never trade away Jira permissions.
		const allowed = scope.split(' ').filter(s => s === 'offline_access' || granted.has(s)).join(' ');
		if (flow.grant_type === 'authorization_code' && allowed !== scope) return null;
		// A rotating token may narrow the approved set, never silently enlarge it.
		scope = allowed;
	}
	return { scope, access: data.access_token, refresh: data.refresh_token, expires: Date.now() + data.expires_in * 1000 };
}

async function get(url: string, access: string) {
	const res = await fetch(url, {
		redirect: 'error', signal: AbortSignal.timeout(15_000), headers: { Authorization: 'Bearer ' + access, Accept: 'application/json' }
	});
	if (!res.ok) throw new Error('Jira authorization failed');
	return res.json();
}

export async function callback(c: Config, query: URLSearchParams, cookie: string) {
	const generation = privacyGeneration();
	const flow = cookie.startsWith('v1.') && JSON.parse(await unseal(cookie, c.key) || 'null');
	const code = query.get('code');
	if (!code || !flow?.state || flow.state !== query.get('state') || !(flow.until > Date.now()) || flow.site !== c.site ||
		flow.client !== c.id || flow.scope !== requested()) return null;
	const tokens = await exchange(c, { grant_type: 'authorization_code', code, redirect_uri: c.redirect }, flow.scope);
	if (!tokens) return null;
	const sites = await get('https://api.atlassian.com/oauth/token/accessible-resources', tokens.access);
	const cloud = sites.find((item: { url: string; scopes: string[] }) => item.url === c.site && item.scopes?.includes('read:jira-work'))?.id;
	if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cloud)) return null;
	const collected = Date.now();
	const me = await get(gateway(cloud) + '/rest/api/3/myself', tokens.access);
	if (flow.renew && (flow.renew.cloud !== cloud || flow.renew.account !== me.accountId)) return null;
	if (!knownAccount(me.accountId) || !me.displayName || me.active === false || (flow.account && me.accountId !== flow.account)) return null;
	// A revoked legacy token no longer proves its owner's identity. Only reconnect an
	// independently verified OAuth account whose switch was already recorded elsewhere.
	if (flow.reconnect && !requiresOAuth(c.dir, c.site, me.accountId)) return null;
	const user = minimizeData() ? { id: me.accountId, name: '' }
		: { id: me.accountId, name: me.displayName, avatar: me.avatarUrls?.['48x48'] };
	const grant: Grant = { ...tokens, collected, client: c.id, site: c.site, cloud, account: user.id, session: crypto.randomUUID() };
	const pending = crypto.randomUUID();
	const db = grants(c);
	const data = await seal(JSON.stringify({ grant, user, previous: flow.previous, account: flow.account, renew: !!flow.renew }), c.key);
	if (generation !== privacyGeneration()) return null;
	db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(pending, Date.now() + flowTTL, data);
	return { pending, upgrading: !!flow.account };
}

async function consume(c: Config, pending: string) {
	const row = grants(c).prepare('DELETE FROM grants WHERE handle = ? AND expires > ? RETURNING data').get(pending, Date.now());
	if (!row) return {};
	return JSON.parse(await unseal(String(row.data), c.key) || '{}');
}

// A sign-in for new permissions must match the initiating account and site.
// Keep its original deadline, collection time, device binding and queued work.
async function replaceGrant(c: Config, current: Session, grant: Grant, generation: number) {
	if (!current.oauth || !current.sessionId || current.site !== c.site) return null;
	const db = grants(c);
	const row = db.prepare('SELECT data FROM grants WHERE handle = ? AND expires > ?').get(current.token, Date.now());
	if (typeof row?.data !== 'string') return null;
	const old = JSON.parse(await unseal(row.data, c.key) || 'null') as Grant | null;
	if (!old || old.session !== current.sessionId || old.site !== c.site || old.cloud !== grant.cloud ||
		old.account !== grant.account || (old.client && old.client !== c.id)) return null;
	const replacement = await seal(JSON.stringify({
		...grant, session: old.session, collected: old.collected
	}), c.key);
	return () => {
		if (generation !== privacyGeneration() || requested() !== grant.scope) return false;
		const saved = db.prepare('UPDATE grants SET data = ? WHERE handle = ? AND data = ? AND expires > ?')
			.run(replacement, current.token, row.data, Date.now());
		if (saved.changes) jiraCache.clear(current.sessionId);
		return !!saved.changes;
	};
}

// Finish on a same-origin POST. The existing Strict multi-site cookie isn't available on Atlassian's redirect.
export async function finish(c: Config, pending: string, current?: Session, account?: string) {
	const db = grants(c);
	const generation = privacyGeneration();
	const { grant, user, previous, account: expected, renew } = await consume(c, pending);
	if (!grant || grant.client !== c.id || grant.scope !== requested() || grant.site !== c.site || previous !== binding(current) || expected !== account ||
		(expected && (!current || current.oauth || expected !== grant.account))) return null;
	if (!knownAccount(grant.account) || user?.id !== grant.account) return null;
	// A pending callback from before collection tracking must restart the flow.
	if (!Number.isSafeInteger(grant.collected) || grant.collected <= 0 || grant.collected > Date.now()) return null;
	if (renew) {
		if (!current || expected) return null;
		const commit = await replaceGrant(c, current, grant, generation);
		return commit && { session: current, user: minimizeData() ? { id: grant.account, name: '' } : user, commit };
	}
	const token = crypto.randomUUID();
	const until = Date.now() + sessionTTL;
	const session: Session = { site: c.site, kind: 'cloud', oauth: true, sessionId: grant.session, token, until };
	const data = await seal(JSON.stringify(grant), c.key);
	const remember = inventoryEnabled()
		? await prepareSubject(db, c, grant.account, grant.collected) : undefined;
	if (remember) ensureSettings(db);
	// Prepare the replacement cookie before committing the one-way switch. A failed
	// grant or marker write leaves the old session usable and sends no new cookie.
	function commit() {
		if (generation !== privacyGeneration() || requested() !== grant.scope) return false;
		db.exec('BEGIN IMMEDIATE');
		try {
			db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(token, until, data);
			remember?.();
			if (remember) touchSettings(db, tag(c, grant.account));
			if (expected) upgrade(c.dir, c.site, expected);
			db.exec('COMMIT');
			return true;
		} catch (error) {
			db.exec('ROLLBACK');
			throw error;
		}
	}
	return { session, user: minimizeData() ? { id: grant.account, name: '' } : user, commit };
}

export async function prepareForget(s: Session) {
	const target = installation();
	if (!s.oauth || !target || target.site !== s.site) return () => {};
	const db = grants(target);
	let remove: () => void;
	if (inventoryEnabled()) {
		const c = config();
		if (!c) throw new ReportingError('invalid');
		remove = await prepareRemoval(db, c, s.token, s.sessionId);
	} else remove = () => db.prepare('DELETE FROM grants WHERE handle = ?').run(s.token);
	return () => {
		remove();
		jiraCache.clear(s.sessionId);
	};
}

type Resolved = { grant: Grant; sealed: string };
async function resolve(s: Session, c: Config, refresh = true): Promise<Resolved | null> {
	const db = grants(c);
	const row = db.prepare('SELECT data FROM grants WHERE handle = ? AND expires > ?').get(s.token, Date.now());
	if (!row || typeof row.data !== 'string' || !row.data.startsWith('v1.')) return null;
	const grant = JSON.parse(await unseal(row.data, c.key) || 'null') as Grant | null;
	if (!grant || grant.session !== s.sessionId || grant.site !== c.site || !grant.account || (grant.client && grant.client !== c.id)) return null;
	if (grant.expires > Date.now() + 60_000) return { grant, sealed: row.data };
	if (!refresh) return null;
	jiraCache.clear(s.sessionId);
	const tokens = await exchange(c, { grant_type: 'refresh_token', refresh_token: grant.refresh }, savedScope(grant));
	if (!tokens) {
		// Consent can replace the grant under this same handle while refresh
		// or removal is pending. Only retire the credentials that failed.
		const remove = await prepareForget(s);
		if (!db.prepare('SELECT 1 FROM grants WHERE handle = ? AND data = ?').get(s.token, row.data))
			return resolve(s, c, false);
		remove();
		return null;
	}
	const renewed = { ...grant, ...tokens };
	const sealed = await seal(JSON.stringify(renewed), c.key);
	// A refresh crossing logout or the original 30-day deadline never revives or extends the session.
	const result = db.prepare('UPDATE grants SET data = ? WHERE handle = ? AND data = ? AND expires > ?')
		.run(sealed, s.token, row.data, Date.now());
	return result.changes ? { grant: renewed, sealed } : resolve(s, c, false);
}

// One process owns the volume. Concurrent reads share a single rotating refresh token exchange.
const pending = new Map<string, Promise<Resolved | null>>();
export async function credentials(s: Session, interactive = true) {
	const c = config();
	if (!s.oauth || !s.sessionId || !c || s.site !== c.site) return null;
	const current = pending.get(s.token) ?? resolve(s, c).finally(() => pending.delete(s.token));
	pending.set(s.token, current);
	const resolved = await current;
	if (!resolved || resolved.grant.session !== s.sessionId) return null;
	const { grant, sealed } = resolved;
	// Recheck after the last await. A concurrent logout or erasure must win over activity.
	const db = grants(c);
	const lookup = () => db.prepare('SELECT expires FROM grants WHERE handle = ? AND expires > ? AND data = ?').get(s.token, Date.now(), sealed);
	const row = lookup();
	const sessionAlive = () => !!db.prepare('SELECT 1 FROM grants WHERE handle = ? AND expires > ?').get(s.token, Date.now());
	if (!row) {
		if (sessionAlive()) throw new Error('Credentials changed during this request.');
		return null;
	}
	if (interactive && inventoryEnabled()) touchSettings(db, tag(c, grant.account));
	const access = {
		origin: c.origin, client: c.id, site: c.site, account: grant.account, session: grant.session,
		until: Math.min(Number(row.expires), grant.expires), version: grant.expires, active: () => !!lookup(), sessionAlive
	};
	return { base: gateway(grant.cloud), authorization: 'Bearer ' + grant.access, cloud: grant.cloud, account: grant.account, access, features: features(grant) };
}

// An inventory-only pass has no network dependency or outbound alert target.
export async function runPrivacyInventory(onReview: (due: boolean) => void) {
	const c = config();
	if (!c || !inventoryEnabled()) throw new ReportingError('invalid');
	const db = grants(c);
	ensureSchedule(db);
	const { review, unknownAge } = await inventory(db, c, Date.now());
	onReview(review);
	if (unknownAge) throw new ReportingError('unknown-age');
	bindInventory(db, c);
	return undefined;
}

export async function runPrivacyReport(onReview: (due: boolean) => void) {
	const c = config();
	if (!c || env.JIRO_PRIVACY_REPORTING !== '1') throw new ReportingError('invalid');
	const db = grants(c);
	requireInventory(db, c);
	return report(db, { ...c, reporter: env.JIRO_PRIVACY_REPORTER_ACCOUNT, onReview }, async (token, sessionId) => {
		const auth = await credentials({ token, sessionId, site: c.site, kind: 'cloud', oauth: true }, false);
		return auth?.authorization;
	});
}
