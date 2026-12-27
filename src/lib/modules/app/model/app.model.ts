import { startSession, revalidate, sessionRetired } from '#lib/modules/session/model/resume.model.ts';
// The app as a whole: starting from the cache, and signing in and out, which touch every model's state.
import { watchUpgrade } from './upgrade.model.ts';
import { atom } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { useSite, type Me, type View } from '#lib/shared/jira/api.ts';
import { kept } from '#lib/shared/helpers/ui.ts';
import { accounts, me } from '#lib/modules/session/model/session.model.ts';
import { choices, fieldMeta, issues, known, restoreEditable, seen, sprintField } from '#lib/modules/issue/model/issue.model.ts';
import { draftsFor, forgetDrafts } from '#lib/modules/issue/model/drafts.model.ts';
import { requestFiles } from '#lib/modules/issue/model/service-request.ts';
import { queue } from '#lib/modules/issue/model/queue.model.ts';
import { undos } from '#lib/modules/issue/model/edit-history.ts';
import { mrFieldIds, pipelineEvents } from '#lib/modules/issue/model/mr.model.ts';
import { releases } from '#lib/modules/views/model/releases.model.ts';
import { sprints } from '#lib/modules/views/model/sprints.model.ts';
import { restoreStatusChoices } from '#lib/modules/views/model/display.model.ts';
import { restoreFavorites } from '#lib/modules/views/model/favorites.model.ts';
import { adoptViews, boards, catalog, filters, inboxSince, lists, criteria, advancedSearch, SEARCH_LIFETIME, searched, searchView, reviewerField, startField, teamField, type List } from '#lib/modules/views/model/views.model.ts';

/** The cache is read: the page can render. */
export const ready = atom(false);
/** The site last shown in this browser, of those signed in to. */
export const lastSite = kept('site', '');

// bumped when an Issue gains fields: the delta sync never refetches an unchanged issue, so the cached ones are dropped
const SCHEMA = 14;

export async function load() {
	// the site last picked here, or any signed in to
	const all = await db.everySite<Me>('me');
	const pick = lastSite.get();
	const shown = all.find((a) => a.site === pick) ?? all[0];
	accounts.set(all);
	if (shown) {
		await db.use(shown);
		useSite(shown.site, shown.sessionId, shown.oauth ? revalidate : undefined);
		await startSession(shown);
		if (sessionRetired()) {
			ready.set(true);
			return;
		}
		const key = loginKey(shown.site);
		const marker = localStorage.getItem(key);
		const retire = () => {
			if (marker === localStorage.getItem(key)) return;
			me.set(null);
			location.replace('/login');
		};
		window.addEventListener('storage', (event) => { if (event.key === key) retire(); });
		window.addEventListener('pageshow', retire);
	}
	const { kv, issues: kept, lists: l } = await db.load<List>();
	const current = kv.schema === SCHEMA;
	// Old entries do not say whether a project is a service desk. Keep them available offline,
	// including pending writes, and get fresh metadata on the next sync.
	const upgrade = kv.schema === 12 || kv.schema === 13;
	if (upgrade) for (const list of Object.values(l)) list.at = 0;
	if (!current && db.canCache()) {
		if (!upgrade) db.clearIssues();
		db.set('schema', SCHEMA);
	}
	me.set(shown ?? null);
	if (shown) watchUpgrade(shown);
	restoreStatusChoices(kv.statusChoices);
	adoptViews(shown?.oauth ? undefined : kv.views);
	filters.set(kv.filters ?? []);
	restoreFavorites(kv.favorites);
	const query = shown && kv.search?.user === shown.user.id && Date.now() - kv.search.at < SEARCH_LIFETIME ? kv.search : undefined;
	advancedSearch.set(!!query?.advanced);
	searched.set(query?.q ?? '');
	criteria.set(query?.c ?? {});
	catalog.set(kv.catalog ?? null);
	// The only reusable Jira discovery data in minimized mode is a tuple of field ids.
	const ids = db.fieldIds(kv.fieldIds) ? kv.fieldIds : [];
	teamField.set(current ? kv.teamField : ids[0]);
	startField.set(current ? kv.startField : ids[1]);
	reviewerField.set(current ? kv.reviewerField : ids[2]);
	sprintField.set(current ? kv.sprintField : ids[3]);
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
const loginKey = (site: string) => `jiro.session.${site}`;
export async function signIn(m: Me) {
	const previous = (await db.everySite<Me>('me')).find((a) => a.site === m.site);
	if (m.oauth || (previous && (previous.user.id !== m.user.id || previous.oauth))) await forgetPictures(m.site);
	await db.login(m, previous);
	localStorage.setItem(loginKey(m.site), crypto.randomUUID());
	show(m.site);
}

/** Shows another site signed in to. */
export const switchTo = (site: string) => show(site);

// Renewed access still belongs to the same session. Retiring the session
// would interrupt edits in tabs that stayed open during consent.
export function resumeWorkspace(site: string) {
	localStorage.setItem('jiro.permissions', crypto.randomUUID());
	show(site);
}

/** Signs out of the site shown, dropping its cache; the next site signed in to is shown, or the sign-in page. */
export async function signOut() {
	const active = me.get();
	if (!active) return;
	const { site, sessionId } = active;
	const [pending, views] = await Promise.all([db.readQueue(), db.localViewCount(active)]);
	const drafts = draftsFor(site, active.user.id)?.get() ?? {};
	if (active !== me.get()) return;
	if ((views || pending?.length || queue.get().length || Object.keys(requestFiles.get()).length || Object.values(drafts).some(Boolean))
		&& !confirm('This account has unsent drafts, local views or changes in this browser. Sign out and discard them?')) return;
	const response = await fetch('/api/logout', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ site, sessionId }) });
	if (!response.ok) throw new Error('Could not sign out. Please try again.');
	await db.clear(active);
	forgetDrafts(site, active.user.id);
	if (me.get() === active) requestFiles.set({});
	localStorage.setItem(loginKey(site), crypto.randomUUID());
	await forgetPictures(site);
	const next = accounts.get().find((a) => a.site !== site);
	show(next?.site ?? '', next ? '/' : '/login');
}

// Only this site's protected media changes with the session. Other sites remain usable offline.
async function forgetPictures(site: string) {
	const host = new URL(site).host;
	navigator.serviceWorker?.controller?.postMessage({ type: 'JIRO_FORGET_SITE', host });
	const cache = await globalThis.caches?.open('jiro-files');
	if (!cache) return;
	const prefix = location.origin + '/api/jira/' + host + '/';
	await Promise.all((await cache.keys()).filter((r) => r.url.startsWith(prefix)).map((r) => cache.delete(r)));
}
