import { json, type RequestHandler } from '@sveltejs/kit';
import { config, credentials, products } from './oauth.ts';
import { current } from './session.ts';
import { readBytes } from './jira-read.ts';

type Grant = NonNullable<Awaited<ReturnType<typeof credentials>>>;
type Product = keyof ReturnType<typeof products>;
type Action = (grant: Grant, input: Record<string, unknown>, active: () => boolean) => Promise<object>;

const reply = (status: number, body: object = {}) => json(body, { status, headers: { 'Cache-Control': 'no-store' } });
const limit = 8192;

// Each adapter accepts a fixed set of operations and supplies its own provider URL.
// Keep all products on the same origin, session and Cloud site as Jira.
export function productRequest(product: Product, run: Action, status: (error: unknown) => number | undefined): RequestHandler {
	return async ({ request, cookies }) => {
		const c = config();
		if (!c || !products()[product]) return reply(404);
		if (request.headers.get('origin') !== c.origin) return reply(403);
		if (request.headers.get('content-type') !== 'application/json') return reply(415);
		if (Number(request.headers.get('content-length')) > limit) return reply(413);
		const session = await current(cookies, c.site);
		if (!session?.oauth || !session.sessionId || session.sessionId !== request.headers.get('x-jiro-session')) return reply(401);
		if (!request.body) return reply(400);
		let input;
		try {
			const bytes = await readBytes(request.body, limit);
			if (!bytes) return reply(413);
			input = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
			if (!input || typeof input !== 'object' || Array.isArray(input)) return reply(400);
		} catch { return reply(400); }
		const grant = await credentials(session).catch(() => undefined);
		if (grant === undefined) return reply(502);
		if (!grant) return reply(401);
		if (!grant.features[product]) return reply(428);
		const active = () => grant.access.active() && grant.access.until > Date.now() && products()[product];
		const changed = () => reply(grant.access.sessionAlive() ? 503 : 401);
		if (!active()) return changed();
		try {
			const result = await run(grant, input, active);
			// A lost session after dispatch cannot prove the mutation was rejected.
			return active() ? reply(200, result) : product === 'write' ? reply(502) : changed();
		} catch (error) {
			return reply(status(error) ?? (error instanceof TypeError ? 400 : 502));
		}
	};
}
