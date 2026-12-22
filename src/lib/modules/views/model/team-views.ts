import { atom } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import type { SymbolName, TeamView } from '#lib/shared/jira/team-view.ts';

// Never persist the team catalog or its permissions. Jira supplies fresh visibility for each signed-in person.
export const teamViews = atom<Record<string, TeamView>>({});
export const teamError = atom('');
let request = 0;

export async function refreshTeamViews() {
	const login = me.get();
	const ticket = ++request;
	if (!login?.oauth || !login.sessionId) return;
	try {
		const res = await fetch('/api/team-views', { cache: 'no-store', headers: { 'X-Jiro-Session': login.sessionId } });
		if (!res.ok) throw new Error();
		const views: TeamView[] = await res.json();
		if (ticket !== request || me.get()?.sessionId !== login.sessionId) return;
		teamViews.set(Object.fromEntries(views.map((v) => [v.id, v])));
		teamError.set('');
	} catch {
		if (ticket !== request || me.get()?.sessionId !== login.sessionId) return;
		teamViews.set({});
		teamError.set('Shared sidebar items unavailable. Sync to retry.');
	}
}

export async function updateTeamView(id: string, revision: string | null, symbol: SymbolName | null) {
	const session = me.get()?.sessionId;
	if (!session || !me.get()?.oauth) throw new Error('Sign in with Atlassian to manage shared sidebar items.');
	const response = await fetch('/api/team-views', {
		method: symbol ? 'PUT' : 'DELETE', headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': session },
		body: JSON.stringify({ id: id.slice(2), revision, symbol })
	});
	if (session !== me.get()?.sessionId) throw new Error('Your session changed.');
	if (response.ok || response.status === 409) await refreshTeamViews();
	if (response.status === 409) throw new Error('This view changed. Reopen the menu to use the latest version.');
	if (response.status === 403) throw new Error('Only the owner of a view already shared in Jira can do this.');
	if (!response.ok) throw new Error('Could not update this sidebar item. Sync and try again.');
}
