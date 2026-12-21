import { json } from '@sveltejs/kit';
import { begin, config } from '#lib/server/oauth.ts';
import type { RequestHandler } from './$types';

const headers = { 'Cache-Control': 'no-store' };

export const GET: RequestHandler = () => json({ site: config()?.site ?? null }, { headers });

export const POST: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c || request.headers.get('origin') !== c.origin) return new Response(null, { status: 403 });
	const { challenge, url } = await begin(c);
	cookies.set('__Host-jiro-flow', challenge, { path: '/', httpOnly: true, secure: true, sameSite: 'lax', maxAge: 600 });
	return json({ url }, { headers });
};
