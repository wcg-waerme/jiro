import { json } from '@sveltejs/kit';
import { JIRO_HOSTS } from '$app/env/private';
import { reach } from '#lib/server/guard.ts';
import { authorization, reachable, prepare, type Session } from '#lib/server/session.ts';
import { installation } from '#lib/server/oauth.ts';
import { requiresOAuth } from '#lib/server/upgrades.ts';
import type { RequestHandler } from './$types';

/** Checks the credentials against Jira's /myself and keeps them in the session cookie; answers who signed in. */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const b = (await request.json().catch(() => ({}))) as Record<string, unknown>;
	const kind = b.kind === 'server' ? 'server' : 'cloud';
	let url: URL;
	try {
		url = new URL(String(b.site ?? '').trim());
	} catch {
		return json({ error: 'Enter Jira’s address, like https://acme.atlassian.net' }, { status: 400 });
	}
	if (url.protocol !== 'https:') return json({ error: 'Jira must be on https' }, { status: 400 });
	// before anything is fetched: the server calls no host its owner didn't list
	if (!reachable(url)) return json({ error: `This Jiro isn’t set up to reach ${url.host}: whoever runs it adds the host to JIRO_HOSTS` }, { status: 400 });

	// Server/DC may live under a path (https://host/jira)
	const s: Session = {
		site: (url.origin + url.pathname).replace(/\/+$/, ''),
		kind,
		email: kind === 'cloud' ? String(b.email ?? '').trim() : undefined,
		token: String(b.token ?? '').trim()
	};
	if (!s.token || (kind === 'cloud' && !s.email)) return json({ error: 'Fill in every field' }, { status: 400 });

	const target = installation();
	const cloud = target && url.host === new URL(target.site).host ? target : null;
	if (cloud && (s.site !== cloud.site || kind !== 'cloud'))
		return json({ error: 'Use the exact Jira Cloud site address.' }, { status: 400 });

	let res: Response;
	try {
		({ res } = await reach(`${s.site}/rest/api/2/myself`, { headers: { Authorization: authorization(s), Accept: 'application/json' } }, JIRO_HOSTS));
	} catch {
		// 400, not 502: the address is the user's to fix, and Cloudflare's tunnel swaps a 502's body for its own page
		return json({ error: `Can’t reach ${s.site}` }, { status: 400 });
	}
	if (res.status === 401 || res.status === 403) {
		const hint = kind === 'cloud' ? ': the email must be the one of the Atlassian account that made the token' : '';
		return json({ error: `Jira refused these credentials${hint}` }, { status: 401 });
	}
	const me = (res.ok ? await res.json().catch(() => null) : null) as { active?: boolean; displayName?: string; accountId?: string; name?: string; key?: string; avatarUrls?: Record<string, string> } | null;
	if (!me?.displayName || me.active === false || (cloud && !me.accountId)) return json({ error: `That doesn’t look like Jira (${res.status})` }, { status: 400 });

	// Correlate requests with this login across tabs. This public nonce carries no credentials.
	s.sessionId = crypto.randomUUID();
	if (kind === 'cloud' && me.accountId) s.account = me.accountId;
	const save = await prepare(cookies, s.site, s).catch(() => null);
	if (!save) return json({ error: 'Could not save this session. Check the number of signed-in sites.' }, { status: 400 });
	if (cloud && requiresOAuth(cloud.dir, cloud.site, s.account!))
		return json({ error: 'This account has switched to Atlassian sign-in. Continue with Atlassian.' }, { status: 403 });
	save();
	return json({ user: { id: me.accountId ?? me.name ?? me.key, name: me.displayName, avatar: me.avatarUrls?.['48x48'] }, site: s.site, kind, sessionId: s.sessionId });
};
