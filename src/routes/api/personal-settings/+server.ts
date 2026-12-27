import { json } from '@sveltejs/kit';
import { JIRO_READONLY } from '$app/env/private';
import { config, credentials, preferenceStore } from '#lib/server/oauth.ts';
import { inventoryEnabled } from '#lib/server/minimization.ts';
import { personalPreference } from '#lib/server/personal-preferences.ts';
import { read } from '#lib/server/session.ts';
import { preferenceScope, PRIVATE_LIMIT } from '#lib/shared/jira/personal-preferences.ts';
import type { RequestHandler } from './$types';

const reply = (status: number, body: object = {}) => json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const handle: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c || !inventoryEnabled() || JIRO_READONLY) return reply(404);
	const session = await read(cookies, new URL(c.site).host);
	if (!session?.oauth || !session.sessionId || session.sessionId !== request.headers.get('x-jiro-session')) return reply(401);
	const scope = preferenceScope(request.headers.get('x-jiro-preference'));
	if (!scope) return reply(400);
	let update;
	if (request.method === 'PUT') {
		if (request.headers.get('origin') !== c.origin) return reply(403);
		if (request.headers.get('content-type') !== 'application/json') return reply(415);
		if (Number(request.headers.get('content-length')) > 2 * PRIVATE_LIMIT + 256) return reply(413);
		update = await request.json().catch(() => null);
		if (!update || typeof update !== 'object' || Array.isArray(update)) return reply(400);
	}
	try {
		const grant = await credentials(session);
		if (!grant) return reply(401);
		const { db, tag } = preferenceStore(c, grant.account);
		const { status, ...payload } = await personalPreference(db, {
			tag, cloud: grant.cloud, key: c.key, active: grant.access.active
		}, scope, update);
		return grant.access.active() ? reply(status, payload) : reply(401);
	} catch {
		return reply(503);
	}
};

export { handle as GET, handle as PUT };
