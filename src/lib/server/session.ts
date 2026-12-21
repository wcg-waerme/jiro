import type { Cookies } from '@sveltejs/kit';
import { JIRO_HOSTS, JIRO_SECRET } from '$app/env/private';
import { listed } from './guard.ts';
import { seal, unseal } from './seal.ts';

/** Where Jira is and how to sign in to it: Cloud takes an email and an API token, Server/DC a personal access token. */
export type Session = { site: string; kind: 'cloud' | 'server'; email?: string; token: string; sessionId?: string; oauth?: true };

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
		// the cookie of one site, before there were several
		return (Array.isArray(s) ? s : [s]).filter((x) => reachable(x?.site) && (!x.oauth || raw.startsWith('v1.')));
	} catch {
		return [];
	}
}

/**
 * The session of the site on `host`, as the proxy's URLs name it.
 * ponytail: by host, so two Server/DC sites under paths of one host (https://h/a, https://h/b) are one; key by the path
 * too if anyone has that
 */
export const read = async (cookies: Cookies, host: string) => (await all(cookies)).find((s) => new URL(s.site).host === host) ?? null;

const write = async (cookies: Cookies, list: Session[]) =>
	list.length
		? cookies.set(COOKIE, await seal(JSON.stringify(list), JIRO_SECRET), { path: '/', httpOnly: true, sameSite: 'strict', maxAge: 60 * 60 * 24 * 365 })
		: cookies.delete(COOKIE, { path: '/' });

/** Adds the site, or replaces its credentials. */
async function replace(cookies: Cookies, site: string, next?: Session) {
	const old = await all(cookies);
	const keep = old.filter((x) => x.site !== site);
	await write(cookies, next ? [...keep, next] : keep);
	for (const x of old) if (!keep.includes(x) && x.oauth) (await import('./oauth.ts')).forget(x);
}

export const save = (cookies: Cookies, s: Session) => replace(cookies, s.site, s);
export const drop = (cookies: Cookies, site: string) => replace(cookies, site);

const base64 = (s: string) => btoa(String.fromCharCode(...new TextEncoder().encode(s)));

export const authorization = (s: Session) =>
	s.kind === 'cloud' ? `Basic ${base64(`${s.email}:${s.token}`)}` : `Bearer ${s.token}`;
