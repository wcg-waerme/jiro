import { json } from '@sveltejs/kit';
import { all, drop } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

/** Signs out of one site: { site }. */
export const POST: RequestHandler = async ({ request, cookies }) => {
	const { site, sessionId } = (await request.json().catch(() => ({}))) as { site?: string; sessionId?: string };
	if (site) {
		const active = (await all(cookies)).find((s) => s.site === site);
		if (active && active.sessionId !== sessionId) return json({ error: 'Session changed' }, { status: 401 });
		await drop(cookies, site);
	}
	return json({});
};
