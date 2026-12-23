import type { Cookies } from '@sveltejs/kit';
import { JIRO_HOSTS, JIRO_SECRET } from '$app/env/private';
import { listed, reach } from './guard.ts';
import { seal, unseal } from './seal.ts';
import { prepareForget, installation } from './oauth.ts';
import { binding, requiresOAuth } from './upgrades.ts';

/** Where Jira is and how to sign in to it: Cloud takes an email and an API token, Server/DC a personal access token. */
export type Session = { site: string; kind: 'cloud' | 'server'; email?: string; token: string; sessionId?: string; oauth?: true; until?: number; account?: string };

// httpOnly, same site, and sealed with JIRO_SECRET when it is set (seal.ts). A cookie holds 4 KB: about eight sites.
const COOKIE = 'jiro';

/** Whether `site` is one the proxy may call: https, on a listed host (guard.ts). */
export function reachable(site: unknown): boolean {
	try {
		const u = new URL(String(site));
		return u.protocol === 'https:' && listed(u.host, JIRO_HOSTS);
	} catch {
		return false;
	}
}

/** Every site signed in to. The cookie is the browser's to write: a site in it the proxy may not call is not one. */
export async function all(cookies: Cookies): Promise<Session[]> {
	try {
		const raw = cookies.get(COOKIE) ?? '';
		const s = JSON.parse(await unseal(raw, JIRO_SECRET) || '[]');
		const sealed = raw.startsWith('v1.');
		// Old plaintext cookies are never a source of verified identity, even after a later cookie rewrite.
		return (Array.isArray(s) ? s : [s]).filter((x) => reachable(x?.site) && (!x.oauth ||
			(sealed && (x.until === undefined || x.until > Date.now()))))
			.map((x) => sealed ? x : { ...x, account: undefined });
	} catch {
		return [];
	}
}

/** An older device can still upgrade its own connection after another device has switched. */
export const current = async (cookies: Cookies, site: string) => (await all(cookies)).find((s) => s.site === site);

/**
 * The session of the site on `host`, as the proxy's URLs name it.
 * ponytail: by host, so two Server/DC sites under paths of one host (https://h/a, https://h/b) are one; key by the path
 * too if anyone has that
 */
export async function read(cookies: Cookies, host: string) {
	const session = (await all(cookies)).find((s) => new URL(s.site).host === host);
	if (!session) return null;
	const target = installation();
	if (target && host === new URL(target.site).host && !session.oauth) {
		if (session.site !== target.site || session.kind !== 'cloud') return null;
		const account = await tokenAccount(session);
		if (!account || requiresOAuth(target.dir, session.site, account)) return null;
	}
	return session;
}

/** Stage the complete cookie first. Only the returned function changes the session. */
export async function prepare(cookies: Cookies, site: string, next?: Session) {
	const old = await all(cookies);
	const keep = old.filter((x) => x.site !== site);
	const list = next ? [...keep, next] : keep;
	const value = list.length ? await seal(JSON.stringify(list), JIRO_SECRET) : '';
	if (encodeURIComponent(value).length > 4000) throw new Error('Too many sites');
	const removals = await Promise.all(old.filter(x => !keep.includes(x) && x.oauth).map(prepareForget));
	return () => {
		// Keep unrelated token sites signed in. Each OAuth handle still has its own absolute deadline.
		const maxAge = list.length === 1 && list[0].oauth && list[0].until
			? Math.max(0, Math.floor((list[0].until - Date.now()) / 1000)) : 60 * 60 * 24 * 365;
		if (value) cookies.set(COOKIE, value, { path: '/', httpOnly: true, sameSite: 'strict', maxAge });
		else cookies.delete(COOKIE, { path: '/' });
		for (const remove of removals) remove();
	};
}

export const drop = async (cookies: Cookies, site: string) => (await prepare(cookies, site))();

const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

export const authorization = (s: Session) =>
	s.kind === 'cloud' ? `Basic ${base64(`${s.email}:${s.token}`)}` : `Bearer ${s.token}`;

// Cookies from before Jiro recorded the account id need one verification with Jira.
// A token always belongs to the same account. Keep only a bounded set of fingerprints.
const verified = new Map<string, Promise<string | null>>();
export async function tokenAccount(s: Session) {
	if (s.account) return s.account;
	const id = binding(s)!;
	const existing = verified.get(id);
	if (existing) return existing;
	const verify = async () => {
		const { res } = await reach(s.site + '/rest/api/2/myself', {
			redirect: 'manual', signal: AbortSignal.timeout(10_000),
			headers: { Authorization: authorization(s), Accept: 'application/json' }
		}, new URL(s.site).host);
		if (res.status === 401 || res.status === 403) return null;
		if (!res.ok) throw new Error('Could not verify Jira account');
		const user = await res.json();
		return typeof user.accountId === 'string' && user.active !== false ? user.accountId as string : null;
	};
	const pending = verify();
	if (verified.size >= 256) verified.delete(verified.keys().next().value!);
	verified.set(id, pending);
	try {
		const account = await pending;
		if (!account) verified.delete(id);
		return account;
	} catch (error) {
		verified.delete(id);
		throw error;
	}
}
