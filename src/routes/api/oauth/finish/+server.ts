import { json } from '@sveltejs/kit';
import { config, finish, connectPlanning } from '#lib/server/oauth.ts';
import { current, prepare } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

export const POST: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c || request.headers.get('origin') !== c.origin) return new Response(null, { status: 403 });
	const pending = cookies.get('__Host-jiro-pending') ?? '';
	cookies.delete('__Host-jiro-pending', { path: '/', secure: true });
	const active = await current(cookies, c.site);
	const expected = await request.json().catch(() => null);
	if (expected?.planning === true) {
		const destination = await connectPlanning(c, pending, active).catch(() => null);
		if (!destination) return new Response(null, { status: 409 });
		return json({ destination }, { headers: { 'Cache-Control': 'no-store' } });
	}
	if (expected && (expected.site !== c.site || (request.headers.get('x-jiro-session') ?? undefined) !== active?.sessionId))
		return new Response(null, { status: 409 });
	const result = await finish(c, pending, active, expected?.account);
	if (!result) return new Response(null, { status: 401 });
	const { session, user, commit } = result;
	const save = await prepare(cookies, session.site, session).catch(() => null);
	if (!save) return new Response(null, { status: 409 });
	if (!commit()) return new Response(null, { status: 409 });
	save();
	return json({ site: session.site, kind: session.kind, sessionId: session.sessionId, oauth: true, user }, { headers: { 'Cache-Control': 'no-store' } });
};
