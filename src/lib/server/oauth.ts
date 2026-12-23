import { minimizeData } from '#lib/server/minimization.ts';
import { knownAccount, prepareSubject, privacyGeneration, report } from './privacy.ts';
import { env, getBuiltinModule } from 'node:process';
import { join, isAbsolute } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { JIRO_HOSTS, JIRO_SECRET } from '$app/env/private';
import { listed } from './guard.ts';
import { seal, unseal } from './seal.ts';
import { CALLBACK, CLOUD_SITE, SCOPES } from '#lib/shared/jira/oauth.ts';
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
function grants(c: Config) {
	if (database) return database;
	// Lazy so the token-only path needs neither SQLite nor a writable filesystem.
	const db = new (getBuiltinModule('node:sqlite')!.DatabaseSync)(join(c.dir, 'grants.sqlite'));
	db.exec('CREATE TABLE IF NOT EXISTS grants (handle TEXT PRIMARY KEY, expires INTEGER NOT NULL, data TEXT NOT NULL) STRICT');
	database = db;
	return db;
}

type Tokens = { access: string; refresh: string; expires: number };
type Grant = Tokens & { collected?: number; cloud: string; site: string; account: string; session: string };
const gateway = (cloud: string) => 'https://api.atlassian.com/ex/jira/' + cloud;
const auth = 'https://auth.atlassian.com';
const flowTTL = 600_000;

export async function begin(c: Config, current?: Session, account?: string, reconnect = false) {
	const state = crypto.randomUUID();
	const challenge = await seal(JSON.stringify({ state, site: c.site, previous: binding(current), account, reconnect, until: Date.now() + flowTTL }), c.key);
	const query = new URLSearchParams({
		audience: 'api.atlassian.com', client_id: c.id, scope: SCOPES, redirect_uri: c.redirect,
		state, response_type: 'code', prompt: 'consent'
	});
	return { challenge, url: auth + '/authorize?' + query };
}

async function exchange(c: Config, flow: Record<string, string>): Promise<Tokens | null> {
	const res = await fetch(auth + '/oauth/token', {
		method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
		headers: { 'Content-Type': 'application/json' },
		body: JSON.stringify({ client_id: c.id, client_secret: c.secret, ...flow })
	});
	const data = await res.json();
	if (!res.ok && data.error === 'invalid_grant') return null;
	if (!res.ok || !data.access_token || !data.refresh_token || !(data.expires_in > 0)) throw new Error('Token exchange failed');
	return { access: data.access_token, refresh: data.refresh_token, expires: Date.now() + data.expires_in * 1000 };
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
	if (!code || !flow?.state || flow.state !== query.get('state') || !(flow.until > Date.now()) || flow.site !== c.site) return null;
	const tokens = await exchange(c, { grant_type: 'authorization_code', code, redirect_uri: c.redirect });
	if (!tokens) return null;
	const sites = await get('https://api.atlassian.com/oauth/token/accessible-resources', tokens.access);
	const cloud = sites.find((item: { url: string; scopes: string[] }) => item.url === c.site && item.scopes?.includes('read:jira-work'))?.id;
	if (!/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/i.test(cloud)) return null;
	const collected = Date.now();
	const me = await get(gateway(cloud) + '/rest/api/3/myself', tokens.access);
	if (!knownAccount(me.accountId) || !me.displayName || me.active === false || (flow.account && me.accountId !== flow.account)) return null;
	// A revoked legacy token no longer proves its owner's identity. Only reconnect an
	// independently verified OAuth account whose switch was already recorded elsewhere.
	if (flow.reconnect && !requiresOAuth(c.dir, c.site, me.accountId)) return null;
	const user = minimizeData() ? { id: me.accountId, name: '' }
		: { id: me.accountId, name: me.displayName, avatar: me.avatarUrls?.['48x48'] };
	const grant: Grant = { ...tokens, collected, site: c.site, cloud, account: user.id, session: crypto.randomUUID() };
	const pending = crypto.randomUUID();
	const db = grants(c);
	db.prepare('DELETE FROM grants WHERE expires <= ?').run(Date.now());
	const data = await seal(JSON.stringify({ grant, user, previous: flow.previous, account: flow.account }), c.key);
	if (generation !== privacyGeneration()) return null;
	db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(pending, Date.now() + flowTTL, data);
	return { pending, upgrading: !!flow.account };
}

// Finish on a same-origin POST. The existing Strict multi-site cookie isn't available on Atlassian's redirect.
export async function finish(c: Config, pending: string, current?: Session, account?: string) {
	const db = grants(c);
	const generation = privacyGeneration();
	const row = db.prepare('DELETE FROM grants WHERE handle = ? AND expires > ? RETURNING data, expires').get(pending, Date.now());
	if (!row) return null;
	const { grant, user, previous, account: expected } = JSON.parse(await unseal(String(row.data), c.key) || '{}');
	if (!grant || grant.site !== c.site || previous !== binding(current) || expected !== account ||
		(expected && (!current || current.oauth || expected !== grant.account))) return null;
	if (!knownAccount(grant.account) || user?.id !== grant.account) return null;
	// A callback from an earlier build can still be pending during an upgrade.
	grant.collected ??= Number(row.expires) - flowTTL;
	const token = crypto.randomUUID();
	const session: Session = { site: c.site, kind: 'cloud', oauth: true, sessionId: grant.session, token };
	const data = await seal(JSON.stringify(grant), c.key);
	const reporting = env.JIRO_PRIVACY_REPORTING === '1';
	const remember = reporting
		? await prepareSubject(db, c, grant.account, grant.collected) : undefined;
	// Prepare the replacement cookie before committing the one-way switch. A failed
	// grant or marker write leaves the old session usable and sends no new cookie.
	function commit() {
		if (generation !== privacyGeneration()) return false;
		db.exec('BEGIN IMMEDIATE');
		try {
			db.prepare('INSERT INTO grants VALUES (?, ?, ?)').run(token, Date.now() + 30 * 86_400_000, data);
			remember?.();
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

export function forget(s: Session) {
	const c = config();
	if (s.oauth && c && c.site === s.site) grants(c).prepare('DELETE FROM grants WHERE handle = ?').run(s.token);
}

async function resolve(s: Session, c: Config): Promise<Grant | null> {
	const db = grants(c);
	const row = db.prepare('SELECT data FROM grants WHERE handle = ? AND expires > ?').get(s.token, Date.now());
	if (!row || typeof row.data !== 'string' || !row.data.startsWith('v1.')) return null;
	const grant = JSON.parse(await unseal(row.data, c.key) || 'null') as Grant | null;
	if (!grant || grant.session !== s.sessionId || grant.site !== c.site || !grant.account) return null;
	if (grant.expires > Date.now() + 60_000) return grant;
	const tokens = await exchange(c, { grant_type: 'refresh_token', refresh_token: grant.refresh });
	if (!tokens) {
		forget(s);
		return null;
	}
	const renewed = { ...grant, ...tokens };
	const sealed = await seal(JSON.stringify(renewed), c.key);
	// A logout during renewal must never resurrect the session.
	const result = db.prepare('UPDATE grants SET data = ? WHERE handle = ? AND data = ?').run(sealed, s.token, row.data);
	return result.changes ? renewed : null;
}

// One process owns the volume. Concurrent reads share a single rotating refresh token exchange.
const pending = new Map<string, Promise<Grant | null>>();
export async function credentials(s: Session) {
	const c = config();
	if (!s.oauth || !s.sessionId || !c || s.site !== c.site) return null;
	const current = pending.get(s.token) ?? resolve(s, c).finally(() => pending.delete(s.token));
	pending.set(s.token, current);
	const grant = await current;
	if (!grant || grant.session !== s.sessionId) return null;
	return { base: gateway(grant.cloud), authorization: 'Bearer ' + grant.access, cloud: grant.cloud, account: grant.account };
}

export async function runPrivacyReport(onReview: (due: boolean) => void) {
	const c = config();
	if (!c) throw new Error('Reporting requires a configured OAuth installation');
	return report(grants(c), { ...c, reporter: env.JIRO_PRIVACY_REPORTER_ACCOUNT, onReview }, async (token, sessionId) => {
		const auth = await credentials({ token, sessionId, site: c.site, kind: 'cloud', oauth: true });
		return auth?.authorization;
	});
}
