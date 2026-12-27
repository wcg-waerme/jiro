import { config, callback } from '#lib/server/oauth.ts';
import type { RequestHandler } from './$types';

export const GET: RequestHandler = async ({ url, cookies }) => {
	const c = config();
	const challenge = cookies.get('__Host-jiro-flow') ?? '';
	cookies.delete('__Host-jiro-flow', { path: '/', secure: true });
	const result = c && await callback(c, url.searchParams, challenge).catch(() => null);
	if (result) cookies.set('__Host-jiro-pending', result.pending, { path: '/', secure: true, httpOnly: true, sameSite: 'strict', maxAge: 600 });
	return new Response(null, { status: 303, headers: {
		Location: '/login?oauth=' + (!result ? 'error' : result.planning ? 'planning' : result.upgrading ? 'upgrade' : 'finish'), 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer'
	} });
};
