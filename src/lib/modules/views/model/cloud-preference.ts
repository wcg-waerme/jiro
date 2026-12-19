import { JiraError, rest, type Me } from '#lib/shared/jira/api.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { fail, me } from '#lib/modules/session/model/session.model.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';

// Refreshing the profile replaces Me even when the login hasn't changed.
export const currentCloud = (account?: Me | null) =>
	account?.kind === 'cloud' && me.get()?.kind === 'cloud' && sameSession(account);

function checkAccount(account: Me) {
	if (!currentCloud(account)) throw new Error('The active account changed.');
}

/** Jira scopes these plain-text preferences to a site and user. A missing preference starts empty. */
export function cloudPreference<T>(name: 'favorites' | 'inbox', empty: () => T, decode: (text: string) => T, encode: (data: T) => string) {
	const path = `api/3/mypreferences?key=jiro.${name}.v1`;

	async function request(account: Me, value?: string) {
		checkAccount(account);
		const response = await fetch(rest(path), {
			method: value === undefined ? 'GET' : 'PUT',
			headers: {
				...(account.sessionId && { 'X-Jiro-Session': account.sessionId }),
				...(value !== undefined && { 'Content-Type': 'text/plain' })
			},
			cache: 'no-store',
			body: value
		});
		const text = response.ok && value === undefined ? await response.text() : null;
		checkAccount(account);
		if (!response.ok && !(response.status === 404 && value === undefined)) {
			const err = new JiraError(`Jira refused the ${name} preference (${response.status}).`, response.status);
			if (response.status === 401) fail(err);
			throw err;
		}
		return text;
	}

	async function read(account: Me) {
		const text = await request(account);
		return text === null ? empty() : decode(text);
	}

	async function change(account: Me, update: (current: T) => T) {
		// Serialize read-modify-write across tabs. Different devices still share Jira's last write.
		const save = async () => {
			const current = await read(account);
			checkAccount(account);
			const next = update(current);
			await request(account, encode(next));
			return next;
		};
		const owner = JSON.stringify([account.site, account.user.id]);
		const release = holdUpdate();
		try {
			const locks = globalThis.navigator?.locks;
			const saved = locks ? await locks.request(`jiro:${name}:${owner}`, save) : await save();
			checkAccount(account);
			return saved;
		} finally {
			release();
		}
	}

	return { read, change };
}
