import { minimizeData } from '#lib/server/minimization.ts';
import { json } from '@sveltejs/kit';
import { JIRO_READONLY } from '$app/env/private';
import { getBuiltinModule } from 'node:process';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { config, credentials } from '#lib/server/oauth.ts';
import { read } from '#lib/server/session.ts';
import { symbols, sharingScope, type FilterSharing, type TeamView } from '#lib/shared/jira/team-view.ts';
import { validDefaults } from '#lib/shared/jira/view-defaults.ts';
import type { RequestHandler } from './$types';

// An empty symbol means this view publishes defaults without appearing in sidebars.
// No filter queries, account IDs, permission lists or issue records belong in this database.
let database: DatabaseSync | undefined;
function store(dir: string) {
	if (database) return database;
	const db = new (getBuiltinModule('node:sqlite')!.DatabaseSync)(join(dir, 'views.sqlite'));
	db.exec('CREATE TABLE IF NOT EXISTS views (cloud TEXT, id TEXT, symbol TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (cloud, id)) STRICT');
	if (!db.prepare('PRAGMA table_info(views)').all().some((column) => column.name === 'defaults'))
		db.exec('ALTER TABLE views ADD COLUMN defaults TEXT');
	database = db;
	return db;
}

type Filter = FilterSharing & {
	id: string; name: string; jql: string; favourite?: boolean; owner?: { accountId?: string };
};
const shared = (f: Filter) => sharingScope(f) === 'Shared';
const reply = (data: unknown, status = 200) => json(data, { status, headers: { 'Cache-Control': 'no-store' } });
const expand = 'expand=owner,sharePermissions,editPermissions,jql,favourite';

// A shared layout may outlive its sidebar entry. In reporting mode keep only
// status IDs and built-in categories, never labels, team names or other free text.
function restricted(defaults: { facets?: string[] }) {
	return minimizeData() &&
		defaults.facets?.some(value => !/^(s:[0-9]{1,20}|c:(To Do|In Progress|Done))$/.test(value));
}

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
			const rows = db.prepare('SELECT id, symbol, revision, defaults FROM views WHERE cloud = ?').all(cloud);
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
					if (!row || !f.jql || !shared(f)) continue;
					const defaults = row.defaults ? JSON.parse(String(row.defaults)) : undefined;
					if (defaults && !validDefaults(defaults)) return reply({}, 503);
					if (!symbol && !defaults) continue;
					// Never silently widen a legacy filter by dropping individual criteria.
					if (defaults && restricted(defaults)) return reply({}, 422);
					result.push({ id: 'f-' + f.id, name: f.name, jql: f.jql, favourite: !!f.favourite, owner: f.owner?.accountId === account,
						symbol, defaults, revision: String(row.revision) });
				}
			}
			return reply(result);
		}

		const body = await request.json().catch(() => null);
		const layout = request.method === 'PUT' && body?.defaults !== undefined;
		const allowed = ['id', 'revision', layout ? 'defaults' : 'symbol'];
		if (!body || typeof body.id !== 'string' || !/^\d{1,20}$/.test(body.id) ||
			!(body.revision === null || typeof body.revision === 'string') ||
			Object.keys(body).some((key) => !allowed.includes(key)) ||
			(layout ? !validDefaults(body.defaults) : request.method === 'PUT' && !symbols.includes(body.symbol))) return reply({}, 400);
		const { id, revision, symbol } = body;
		const res = await jira(id + '?' + expand);
		if (!res.ok) return reply({}, [401, 403, 404].includes(res.status) ? res.status : 503);
		const f = await res.json() as Filter;
		if (String(f.id) !== id || f.owner?.accountId !== account || !shared(f)) return reply({}, 403);
		if (layout && restricted(body.defaults)) return reply({}, 422);
		const next = crypto.randomUUID();
		const data = layout ? JSON.stringify(body.defaults) : null;
		// Compare-and-swap the revision in every branch, including first publication and removal.
		// Sidebar actions never change defaults. Publishing defaults cannot add a sidebar item.
		if (request.method === 'DELETE') {
			const hidden = db.prepare("UPDATE views SET symbol = '', revision = ? WHERE cloud = ? AND id = ? AND revision = ? AND defaults IS NOT NULL")
				.run(next, cloud, id, revision);
			if (hidden.changes) return reply({});
			const removed = db.prepare('DELETE FROM views WHERE cloud = ? AND id = ? AND revision = ? AND defaults IS NULL').run(cloud, id, revision);
			return removed.changes ? reply({}) : reply({}, 409);
		}
		const result = revision === null
			? db.prepare('INSERT OR IGNORE INTO views (cloud, id, symbol, revision, defaults) VALUES (?, ?, ?, ?, ?)')
				.run(cloud, id, layout ? '' : symbol, next, data)
			: layout
				? db.prepare('UPDATE views SET defaults = ?, revision = ? WHERE cloud = ? AND id = ? AND revision = ?').run(data, next, cloud, id, revision)
				: db.prepare('UPDATE views SET symbol = ?, revision = ? WHERE cloud = ? AND id = ? AND revision = ?').run(symbol, next, cloud, id, revision);
		return result.changes ? reply({ revision: next }) : reply({}, 409);
	} catch {
		return reply({}, 503);
	}
};

export const GET = handle;
export const PUT = handle;
export const DELETE = handle;
