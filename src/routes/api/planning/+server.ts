import { json } from '@sveltejs/kit';
import { config, credentials, planningEnabled } from '#lib/server/oauth.ts';
import { graphActivity, graphPage } from '#lib/server/planning-graph.ts';
import { current } from '#lib/server/session.ts';
import type { RequestHandler } from './$types';

const reply = (status: number, body: object = {}) => json(body, { status, headers: { 'Cache-Control': 'no-store' } });

// Only typed reads against the site of this session. No arbitrary GraphQL
// documents, alternate URLs, app-level credentials or shared response cache.
export const POST: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c || !planningEnabled()) return reply(404);
	if (request.headers.get('origin') !== c.origin) return reply(403);
	if (request.headers.get('content-type') !== 'application/json') return reply(415);
	if (Number(request.headers.get('content-length')) > 8192) return reply(413);
	const session = await current(cookies, c.site);
	if (!session?.oauth || !session.sessionId || session.sessionId !== request.headers.get('x-jiro-session')) return reply(401);
	try {
		const grant = await credentials(session);
		if (!grant) return reply(401);
		if (!grant.planning) return reply(428);
		const input = await request.json().catch(() => null);
		const page = input?.section == null
			? await graphPage(grant.cloud, grant.authorization, input, grant.account)
			: await graphActivity(grant.cloud, grant.authorization, input);
		return grant.access.active() && grant.access.until > Date.now() ? reply(200, page) : reply(401);
	} catch (error) {
		return reply(error instanceof TypeError ? 400 : 502);
	}
};
