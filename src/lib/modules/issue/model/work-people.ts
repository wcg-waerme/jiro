import { resolveWork, UnresolvedPerson } from '#lib/shared/db/work-data.ts';
import { api, JiraError, type Me } from '#lib/shared/jira/api.ts';
import { me, unreachable } from '#lib/modules/session/model/session.model.ts';

// Bind every read to the same site, grant and owner as the pending write.
// A refusal holds the entry. Only transient failures can retry without a new decision.
export async function freshWork<T>(body: T, owner: Me | null) {
	if (!owner?.oauth) return body;
	const guard = () => {
		const now = me.get();
		if (now?.sessionId !== owner.sessionId || now?.site !== owner.site || now?.user.id !== owner.user.id)
			throw new JiraError('Session changed. Sign in again.', 401);
	};
	return resolveWork(body, async id => {
		guard();
		let user;
		try {
			user = await api('GET', 'api/3/user?accountId=' + encodeURIComponent(id));
		} catch (error) {
			if (unreachable(error) || error instanceof JiraError && error.status === 401) throw error;
			throw new UnresolvedPerson();
		}
		guard();
		return user;
	});
}
