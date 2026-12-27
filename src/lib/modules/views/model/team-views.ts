import { revalidate } from '#lib/modules/session/model/resume.model.ts';
import { atom, computed } from 'nanostores';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { me } from '#lib/modules/session/model/session.model.ts';
import { sharingScope, type SymbolName, type TeamView } from '#lib/shared/jira/team-view.ts';
import { canCache } from '#lib/shared/db/db.ts';
import { restrictedDefaults, validDefaults, type ViewDefaults } from '#lib/shared/jira/view-defaults.ts';
import { currentCloud } from './cloud-preference.ts';
import { viewScopes, loadSharing, sameAccess, type Access } from './view-sharing.ts';

// Never persist the team catalog or its permissions. Publishing defaults does not place a
// view in anyone's sidebar. A person already needs to be able to open the Jira filter.
export const teamCatalog = atom<Record<string, TeamView>>({});
export const teamViews = computed(teamCatalog, (all) => Object.fromEntries(Object.entries(all).filter(([, v]) => v.symbol)));
export const sharedFilters = computed([viewScopes, teamCatalog], (scopes, catalog) => {
	const shared = new Set(Object.keys(catalog));
	for (const [id, scope] of Object.entries(scopes)) if (scope && scope !== 'Private') shared.add(id);
	return shared;
});
export const teamError = atom('');
let request = 0;
me.listen((_, previous) => {
	if (currentCloud(previous)) return;
	request++;
	teamCatalog.set({});
	teamError.set('');
});

export async function refreshTeamViews() {
	const login = me.get();
	const ticket = ++request;
	if (!login?.oauth || !login.sessionId) return;
	try {
		if (!await revalidate() || !currentCloud(login)) return;
		const res = await fetch('/api/team-views', { cache: 'no-store', headers: { 'X-Jiro-Session': login.sessionId } });
		if (res.status === 422 && ticket === request && currentCloud(login)) {
			teamCatalog.set({});
			teamError.set('Legacy shared filters require privacy review. Contact your administrator.');
			return;
		}
		if (!res.ok) throw new Error();
		const views: TeamView[] = await res.json();
		if (views.some((v) => v.defaults !== undefined && !canShareDefaults(v.defaults))) throw new Error();
		if (ticket !== request || !currentCloud(login)) return;
		teamCatalog.set(Object.fromEntries(views.map((v) => [v.id, v])));
		teamError.set('');
	} catch {
		if (ticket !== request || !currentCloud(login)) return;
		teamCatalog.set({});
		teamError.set('Shared views unavailable. Sync to retry.');
	}
}

export function canShareDefaults(defaults: ViewDefaults, minimized = !canCache()) {
	return validDefaults(defaults) && (!minimized || !restrictedDefaults(defaults));
}

async function change(id: string, revision: string | null, data: { symbol: SymbolName | null } | { defaults: ViewDefaults }) {
	const account = me.get();
	if (!account?.sessionId || !account.oauth || !/^f-\d+$/.test(id)) throw new Error('Sign in with Atlassian to manage shared views.');
	const release = holdUpdate();
	try {
		if (!await revalidate() || !currentCloud(account)) throw new Error('Verify your session before sharing changes.');
		if ('defaults' in data && !canShareDefaults(data.defaults)) throw new Error('These settings cannot be shared. Save them for yourself instead.');
		const response = await fetch('/api/team-views', {
			method: 'symbol' in data && !data.symbol ? 'DELETE' : 'PUT',
			headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': account.sessionId },
			body: JSON.stringify({ id: id.slice(2), revision, ...data })
		});
		if (!currentCloud(account)) throw new Error('Your session changed.');
		if (response.ok || [403, 404, 409].includes(response.status)) await refreshTeamViews();
		if (!currentCloud(account)) throw new Error('Your session changed.');
		if (response.status === 422) throw new Error('Remove named filters before publishing this layout or save it for yourself.');
		if (response.status === 409) throw new Error('This view changed. Review the latest settings before saving again.');
		if (response.status === 403) throw new Error('Only the owner of a view already shared in Jira can do this.');
		if (!response.ok) throw new Error('Could not update this shared view. Sync and try again.');
		if ('defaults' in data) {
			const result: { revision?: string } = await response.json();
			if (!currentCloud(account) || !result.revision || teamCatalog.get()[id]?.revision !== result.revision)
				throw new Error('Could not confirm the shared settings. Sync before trying again.');
			return result.revision;
		}
	} finally {
		release();
	}
}

export const updateTeamView = (id: string, revision: string | null, symbol: SymbolName | null) =>
	change(id, revision, { symbol });

export async function publishDefaults(id: string, revision: string | null, defaults: ViewDefaults, seen: Access) {
	const account = me.get();
	if (!account?.oauth || !canShareDefaults(defaults)) throw new Error('These settings cannot be shared.');
	const fresh = await loadSharing(account, id);
	if (!currentCloud(account) || fresh.owner?.accountId !== account.user.id || sharingScope(fresh) !== 'Shared' || !sameAccess(seen, fresh))
		throw new Error('The saved query or access changed in Jira. Check sharing before saving again.');
	return change(id, revision, { defaults });
}
