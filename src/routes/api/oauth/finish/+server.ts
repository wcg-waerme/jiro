import { json } from '@sveltejs/kit';
import { config, finish } from '#lib/server/oauth.ts';
import { save } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c || request.headers.get('origin') !== c.origin) return new Response(null, { status: 403 });
	const pending = cookies.get('__Host-jiro-pending') ?? '';
	cookies.delete('__Host-jiro-pending', { path: '/', secure: true });
	const result = await finish(c, pending);
	if (!result) return new Response(null, { status: 401 });
	const { session, user } = result;
	await save(cookies, session);
	return json({ site: session.site, kind: session.kind, sessionId: session.sessionId, oauth: true, user }, { headers: { 'Cache-Control': 'no-store' } });
};
