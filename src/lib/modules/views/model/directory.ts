import { api, type Me } from '#lib/shared/jira/api.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';

export type JiraSpace = { id?: string; key: string; name: string; avatarUrls?: Record<string, string>; favourite?: boolean };
export type JiraBoard = { id: number; name: string; type: string; location?: { avatarURI?: string }; favourite?: boolean };

type Page<T> = { values: T[]; isLast?: boolean; total?: number; startAt?: number };

/** Jira may cap a page below the requested size. Only advance by what it actually returned. */
export async function* directory<T>(path: string, account: Me) {
	let startAt = 0;
	while (sameSession(account)) {
		const page = await api<Page<T>>('GET', `${path}?maxResults=100&startAt=${startAt}`);
		if (!sameSession(account)) return;
		if (page.startAt !== undefined && page.startAt !== startAt) throw new Error('Unexpected Jira page.');
		yield* page.values;
		startAt += page.values.length;
		if (!page.values.length || page.isLast || (page.total !== undefined ? startAt >= page.total : page.isLast !== false)) return;
	}
}
