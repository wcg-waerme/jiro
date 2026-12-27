import { json } from '@sveltejs/kit';
import { begin, config, credentials, planningEnabled } from '#lib/server/oauth.ts';
import { current, tokenAccount } from '#lib/server/session.ts';
import { requiresOAuth } from '#lib/server/upgrades.ts';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store' };

export const GET: RequestHandler = async ({ cookies, request }) => {
	const c = config();
	const session = c && await current(cookies, c.site);
	if (!c || !session || session.oauth || session.kind !== 'cloud') return json({ site: c?.site ?? null }, { headers });
	const account = await tokenAccount(session);
	if (!account) {
		const orphan = request.headers.get('x-jiro-resume') === '1' ? { sessionId: session.sessionId } : undefined;
		return json({ site: c.site, upgrade: true, required: true, reconnect: true, orphan }, { headers });
	}
	// An installed app may inherit a working cookie without the browser's local database.
	// Only supply the public login identifiers on an explicit same-origin recovery request.
	const profile = request.headers.get('x-jiro-resume') === '1' ? { account, sessionId: session.sessionId } : undefined;
	return json({ site: c.site, upgrade: true, required: requiresOAuth(c.dir, c.site, account), profile }, { headers });
};

export const POST: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c || request.headers.get('origin') !== c.origin) return new Response(null, { status: 403 });
	const session = await current(cookies, c.site);
	const expected = await request.json().catch(() => null);
	let reconnect = false;
	let planning: 'goals' | 'projects' | undefined;
	let account: string | undefined;
	// A normal sign-in must never replace a token connection, even from the Add site page.
	if (session && !session.oauth) {
		if (session.kind !== 'cloud' || expected?.site !== c.site ||
			(request.headers.get('x-jiro-session') ?? undefined) !== session.sessionId) return new Response(null, { status: 409 });
		const previous = await tokenAccount(session);
		if (expected.reconnect === true) {
			// A profile with neither a local identity nor a valid token cannot initiate a switch.
			// The callback only accepts an account already switched on another device.
			if (previous || expected.account !== undefined) return new Response(null, { status: 409 });
		} else if (typeof expected.account !== 'string' || !expected.account || (previous && previous !== expected.account))
			return new Response(null, { status: 409 });
		reconnect = !previous;
		account = expected.account;
	} else if (expected) {
		if (!planningEnabled() || !session?.oauth || !session.sessionId || request.headers.get('x-jiro-session') !== session.sessionId ||
			(expected.planning !== 'goals' && expected.planning !== 'projects')) return new Response(null, { status: 409 });
		const grant = await credentials(session);
		if (!grant) return new Response(null, { status: 401 });
		planning = expected.planning;
		account = grant.account;
	}
	const { challenge, url } = await begin(c, session, account, reconnect, planning);
	cookies.set('__Host-jiro-flow', challenge, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 });
	return json({ url }, { headers });
};
