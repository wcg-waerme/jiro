import { json } from '@sveltejs/kit';
import { JIRO_READONLY } from '$app/env/private';
import { getBuiltinModule } from 'node:process';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { config, credentials } from '#lib/server/oauth.ts';
import { read } from '#lib/server/session.ts';
import { symbols, type TeamView } from '#lib/shared/jira/team-view.ts';
import type { RequestHandler } from './$types';

// Keep portable team definitions separate from short-lived grants. No names, queries, issue data or ACLs on disk.
let database: DatabaseSync | undefined;
function store(dir: string) {
	if (database) return database;
	const db = new (getBuiltinModule('node:sqlite')!.DatabaseSync)(join(dir, 'views.sqlite'));
	db.exec('CREATE TABLE IF NOT EXISTS views (cloud TEXT, id TEXT, symbol TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (cloud, id)) STRICT');
	database = db;
	return db;
}

type Filter = {
	id: string; name: string; jql: string; favourite?: boolean; owner?: { accountId?: string };
	sharePermissions?: { type: string }[];
};
const shared = (f: Filter) => f.sharePermissions?.some((p) => ['group', 'project', 'projectRole', 'user', 'authenticated', 'loggedin', 'global'].includes(p.type));
const reply = (data: unknown, status = 200) => json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const expand = 'expand=owner,sharePermissions,jql,favourite';

const handle: RequestHandler = async ({ request, cookies }) => {
	const c = config();
	if (!c) return reply({}, 404);
	const session = await read(cookies, new URL(c.site).host);
	if (!session?.oauth || !session.sessionId || session.sessionId !== request.headers.get('x-jiro-session')) return reply({}, 401);
	const write = request.method !== 'GET';
	if (write && (JIRO_READONLY || request.headers.get('origin') !== c.origin)) return reply({}, 403);
	try {
		const grant = await credentials(session);
		if (!grant) return reply({}, 401);
		const { cloud, account, authorization, base } = grant;
		const db = store(c.dir);
		const jira = (path: string) => fetch(base + '/rest/api/3/filter/' + path, {
			redirect: 'error', signal: AbortSignal.timeout(10_000), headers: { Authorization: authorization, Accept: 'application/json' }
		});
		if (!write) {
			const rows = db.prepare('SELECT id, symbol, revision FROM views WHERE cloud = ?').all(cloud);
			const result: TeamView[] = [];
			for (let start = 0; start < rows.length; start += 40) {
				const batch = rows.slice(start, start + 40);
				const query = new URLSearchParams(expand);
				for (const { id } of batch) query.append('id', String(id));
				const res = await jira('search?' + query);
				if (!res.ok) return reply({}, res.status === 401 ? 401 : 503);
				const { values } = await res.json() as { values: Filter[] };
				for (const f of values) {
					const row = batch.find((r) => r.id === String(f.id));
					const symbol = symbols.find((s) => s === row?.symbol);
					if (!row || !symbol || !f.jql || !shared(f)) continue;
					result.push({ id: 'f-' + f.id, name: f.name, jql: f.jql, favourite: !!f.favourite, owner: f.owner?.accountId === account,
						symbol, revision: String(row.revision) });
				}
			}
			return reply(result);
		}

		const body = await request.json().catch(() => null);
		if (!body || typeof body.id !== 'string' || !/^\d{1,20}$/.test(body.id) ||
			!(body.revision === null || typeof body.revision === 'string') ||
			(request.method === 'PUT' && !symbols.includes(body.symbol))) return reply({}, 400);
		const { id, revision, symbol } = body;
		const res = await jira(id + '?' + expand);
		if (!res.ok) return reply({}, [401, 403, 404].includes(res.status) ? res.status : 503);
		const f = await res.json() as Filter;
		if (String(f.id) !== id || f.owner?.accountId !== account || !shared(f)) return reply({}, 403);
		const next = crypto.randomUUID();
		const result = request.method === 'DELETE'
			? db.prepare('DELETE FROM views WHERE cloud = ? AND id = ? AND revision = ?').run(cloud, id, revision)
			: revision === null
				? db.prepare('INSERT OR IGNORE INTO views VALUES (?, ?, ?, ?)').run(cloud, id, symbol, next)
				: db.prepare('UPDATE views SET symbol = ?, revision = ? WHERE cloud = ? AND id = ? AND revision = ?').run(symbol, next, cloud, id, revision);
		return result.changes ? reply({}) : reply({}, 409);
	} catch {
		return reply({}, 503);
	}
};

export const GET = handle;
export const PUT = handle;
export const DELETE = handle;
