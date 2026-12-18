// The app as a whole: starting from the cache, and signing in and out, which touch every model's state.
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { useSite, type Me, type View } from '#lib/shared/jira/api.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { accounts, me } from '#lib/modules/session/model/session.model.ts';
import { choices, fieldMeta, issues, known, restoreEditable, seen, sprintField } from '#lib/modules/issue/model/issue.model.ts';
import { forgetDrafts } from '#lib/modules/issue/model/drafts.model.ts';
import { queue } from '#lib/modules/issue/model/queue.model.ts';
import { undos } from '#lib/modules/issue/model/edit.model.ts';
import { mrFieldIds, pipelineEvents } from '#lib/modules/issue/model/mr.model.ts';
import { releases } from '#lib/modules/views/model/releases.model.ts';
import { sprints } from '#lib/modules/views/model/sprints.model.ts';
import { adoptViews, boards, catalog, filters, inboxSince, lists, criteria, searched, searchView, reviewerField, startField, teamField, type List } from '#lib/modules/views/model/views.model.ts';

/** The cache is read: the page can render. */
export const ready = atom(false);
/** The site last shown in this browser, of those signed in to. */
export const lastSite = kept('site', '');

// bumped when an Issue gains fields: the delta sync never refetches an unchanged issue, so the cached ones are dropped
const SCHEMA = 13;

export async function load() {
	// the site last picked here, or any signed in to
	const all = await db.everySite<Me>('me');
	const pick = lastSite.get();
	const shown = all.find((a) => a.site === pick) ?? all[0];
	accounts.set(all);
	if (shown) {
		db.use(shown.site);
		useSite(shown.site);
	}
	const { kv, issues: kept, lists: l } = await db.load<List>();
	const current = kv.schema === SCHEMA;
	// Schema 13 adds an optional sprint. Keep v12 readable offline and refresh each issue on its next sync.
	const upgrade = kv.schema === 12;
	if (upgrade) for (const list of Object.values(l)) list.at = 0;
	if (!current) {
		if (!upgrade) db.clearIssues();
		db.set('schema', SCHEMA);
	}
	me.set(kv.me ?? null);
	adoptViews(kv.views);
	filters.set(kv.filters ?? []);
	const query = kv.search?.user === kv.me?.user.id ? kv.search : undefined;
	searched.set(query?.q ?? '');
	criteria.set(query?.c ?? {});
	catalog.set(kv.catalog ?? null);
	teamField.set(current ? kv.teamField : undefined);
	startField.set(current ? kv.startField : undefined);
	reviewerField.set(current ? kv.reviewerField : undefined);
	sprintField.set(current ? kv.sprintField : undefined);
	sprints.set(kv.sprints ?? {});
	// a new schema may read boards anew too (a Scrum board's backlog): their JQL comes again with the next sync
	boards.set((kv.boards ?? []).map((b: View) => (current ? b : { ...b, jql: '' })));
	releases.set(kv.releases ?? []);
	fieldMeta.set((current && kv.fields) || {});
	restoreEditable((current && kv.editmeta) || {});
	seen.set(kv.seen ?? {});
	known.set(kv.people ?? {});
	choices.set(kv.choices ?? {});
	mrFieldIds.set(kv.mrFields ?? []);
	// Inbox's first run here: what came before it is read
	inboxSince.set(kv.inboxSince ?? Date.now());
	if (shown && !kv.inboxSince) db.set('inboxSince', inboxSince.get());
	queue.set(kv.queue ?? []);
	undos.set(kv.undo ?? []);
	pipelineEvents.set(kv.pipelines ?? []);
	// Never restore results for an older search or for a discarded filter draft.
	if (!query || l.search?.jql !== searchView(searched.get(), criteria.get()).jql) delete l.search;
	for (const f of filters.get()) if (l[f.id]?.jql && l[f.id].jql !== f.jql) delete l[f.id];
	lists.set(current || upgrade ? l : {});
	// an issue in no list, never looked at and with nothing to send (moved out of every view, deleted) is let go
	const keep = new Set([...Object.values(lists.get()).flatMap((x) => x.keys), ...Object.keys(seen.get()), ...queue.get().map((w) => w.key)]);
	const gone = current ? kept.filter((i) => !keep.has(i.key)).map((i) => i.key) : [];
	if (gone.length) db.dropIssues(gone);
	issues.set(current || upgrade ? Object.fromEntries(kept.filter((i) => keep.has(i.key)).map((i) => [i.key, i])) : {});
	ready.set(true);
}

// a fresh start on the site: every model's state is one site's, and starting over is simpler than resetting each
function show(site: string, page = '/') {
	lastSite.set(site);
	location.replace(page);
}

/** Signed in to a site, one more or one again: it is shown. Each site keeps its own cache. */
export async function signIn(m: Me) {
	db.use(m.site);
	const previous = (await db.everySite<Me>('me')).find((a) => a.site === m.site);
	if (previous && previous.user.id !== m.user.id) {
		await globalThis.caches?.delete('jiro-files');
		await db.changeAccount(m, previous.user.id);
	} else await db.set('me', m);
	show(m.site);
}

/** Shows another site signed in to. */
export const switchTo = (site: string) => show(site);

/** Signs out of the site shown, dropping its cache; the next site signed in to is shown, or the sign-in page. */
export async function signOut() {
	const site = me.get()?.site ?? '';
	const account = me.get()?.user.id;
	const response = await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site }) });
	if (!response.ok) throw new Error('Could not sign out. Please try again.');
	forgetDrafts(site, account);
	await db.clear();
	// ponytail: the pictures the service worker keeps go for every site; per site, by the proxy's /api/jira/<host>/, if
	// refetching the others' ever matters
	await globalThis.caches?.delete('jiro-files');
	const next = accounts.get().find((a) => a.site !== site);
	show(next?.site ?? '', next ? '/' : '/login');
}
