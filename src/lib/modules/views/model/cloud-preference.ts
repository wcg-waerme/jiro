import { revalidate } from '#lib/modules/session/model/resume.model.ts';
import { personalSync } from '#lib/shared/cache-policy.ts';
import { preferenceScope, PRIVATE_LIMIT, type Preference } from '#lib/shared/jira/personal-preferences.ts';
import { JiraError, rest, type Me } from '#lib/shared/jira/api.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import { fail, me } from '#lib/modules/session/model/session.model.ts';
import { FAVORITES_LIMIT as PARTS_LIMIT } from './favorites.ts';
import { sameSession } from '#lib/modules/issue/model/service-request.ts';

export { PARTS_LIMIT };
export const privateSync = (account = me.get()) => !!account?.oauth && !!account.sessionId && personalSync.get();
export const preferenceLimit = () => privateSync() ? PRIVATE_LIMIT : PARTS_LIMIT;

// Refreshing the profile replaces Me even when the login hasn't changed.
export const currentCloud = (account?: Me | null) =>
	account?.kind === 'cloud' && me.get()?.kind === 'cloud' && !!account.oauth === !!me.get()?.oauth && sameSession(account);

function checkAccount(account: Me) {
	if (!currentCloud(account)) throw new Error('The active account changed.');
}

async function verify(account: Me) {
	checkAccount(account);
	if (account.oauth && !await revalidate()) throw new JiraError('Waiting to verify this session.', 503);
	checkAccount(account);
}

async function stored(account: Me, scope: Preference, update?: { revision: string | null; value: string }) {
	await verify(account);
	const response = await fetch('/api/personal-settings', {
		method: update ? 'PUT' : 'GET', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15000),
		headers: {
			'X-Jiro-Session': account.sessionId!, 'X-Jiro-Preference': scope,
			...(update && { 'Content-Type': 'application/json' })
		},
		body: update && JSON.stringify(update)
	});
	checkAccount(account);
	if (!response.ok) {
		const err = new JiraError('Could not sync personal settings (' + response.status + ').', response.status);
		if (response.status === 401) fail(err);
		throw err;
	}
	const data = await response.json() as { revision: string | null; value: string | null };
	checkAccount(account);
	if (!update && data?.revision === null && data.value === null) return data;
	if (typeof data?.revision !== 'string' || (!update && typeof data.value !== 'string')) {
		throw new Error('Could not verify personal settings. Refresh and try again.');
	}
	return data;
}

/** Unmigrated preferences and per-view layouts use Jira's account-scoped storage. */
export function cloudPreference<T>(name: 'favorites' | 'inbox' | 'settings', empty: () => T, decode: (text: string) => T, encode: (data: T) => string, scope = '') {
	const key = `jiro.${name}.v1` + (scope ? '.' + scope : '');
	const path = 'api/3/mypreferences?key=' + encodeURIComponent(key);
	const category = preferenceScope(name === 'settings' ? scope || 'sidebar' : name === 'inbox' ? 'triage' : name);

	async function request(account: Me, value?: string | null, part = ''): Promise<string | null> {
		await verify(account);
		const response = await fetch(rest(path + part), {
			method: value === undefined ? 'GET' : value === null ? 'DELETE' : 'PUT',
			headers: {
				...(account.sessionId && { 'X-Jiro-Session': account.sessionId }),
				...(typeof value === 'string' && { 'Content-Type': 'text/plain' })
			},
			cache: 'no-store',
			body: value
		});
		const text = response.ok && value === undefined ? await response.text() : null;
		checkAccount(account);
		if (!response.ok && !(response.status === 404 && value == null)) {
			const err = new JiraError(`Jira refused the ${name} preference (${response.status}).`, response.status);
			if (response.status === 401) fail(err);
			throw err;
		}
		// Jira confirms a write with 204. A proxy may return e.g. a 200 sign-in
		// page instead. Verify an ambiguous write before replacing any old data.
		if (typeof value === 'string' && response.status !== 204 && await request(account, undefined, part) !== value) {
			throw new Error(`Could not confirm the ${name} change in Jira. Refresh and try again.`);
		}
		return text;
	}

	// A user's Jira preference holds 255 characters. Small lists keep the original format.
	// Large lists publish one pointer last, so a failed part upload never replaces a usable list.
	const partKeys = (id: string, count: number) => Array.from({ length: count }, (_, i) => `.${id}.${i}`);
	const incomplete = () => new Error(`Could not load all ${name} from Jira. Refresh before editing them.`);
	async function snapshot(account: Me) {
		const text = await request(account);
		const pointer = text?.match(/^parts:([0-9a-f-]{36}):(\d{1,2}):(\d{1,4})$/);
		if (!pointer) return { data: text === null ? empty() : decode(text), parts: [] as string[] };
		const [, id, count, size] = pointer;
		if (+count < 2 || +count > 16 || +size > PARTS_LIMIT) throw incomplete();
		const parts = partKeys(id, +count);
		const values = await Promise.all(parts.map((part) => request(account, undefined, part)));
		const joined = values.map((value) => {
			if (!value?.startsWith('|') || !value.endsWith('|')) throw incomplete();
			return value.slice(1, -1);
		}).join('');
		if (joined.length !== +size) throw incomplete();
		return { data: decode(joined), parts };
	}

	// A confirmed empty row alone allows a legacy read. Keep Jira's original intact, and
	// never seed the server from the device cache or fall back on a failed server request.
	async function latest(account: Me, target: Preference) {
		const { revision, value } = await stored(account, target);
		const data = value !== null ? decode(value) : target === 'read' ? empty() : (await snapshot(account)).data;
		return { revision, data };
	}
	async function read(account: Me) {
		await verify(account);
		if (category && privateSync(account)) return (await latest(account, category)).data;
		if (category === 'read') return empty();
		return (await snapshot(account)).data;
	}
	const discard = (account: Me, parts: string[]) => Promise.allSettled(parts.map((part) => request(account, null, part)));
	async function publish(account: Me, text: string) {
		if (text.length <= 255) return request(account, text);
		if (text.length > PARTS_LIMIT) throw new Error(`The ${name} preference is too large. Jira was left unchanged.`);
		const chunks: string[] = [];
		for (let start = 0; start < text.length;) {
			let end = start + 250;
			// Don't split an emoji between requests. Delimiters preserve spaces at either end.
			if (/[\uD800-\uDBFF]/.test(text.charAt(end - 1))) end++;
			chunks.push('|' + text.slice(start, end) + '|');
			start = end;
		}
		const id = crypto.randomUUID();
		const parts = partKeys(id, chunks.length);
		const staged = await Promise.allSettled(parts.map((part, i) => request(account, chunks[i], part)));
		const failure = staged.find((r) => r.status === 'rejected');
		if (failure) {
			await discard(account, parts);
			throw failure.reason;
		}
		// If the acknowledgement is lost, the pointer may already be live. Keep its parts.
		return request(account, `parts:${id}:${parts.length}:${text.length}`);
	}

	async function change(account: Me, update: (current: T) => T) {
		// Serialize locally. On a cross-device race replay this edit on the winning value.
		const save = async () => {
			await verify(account);
			if (category && privateSync(account)) {
				for (let attempt = 0; ; attempt++) {
					const { revision, data } = await latest(account, category);
					checkAccount(account);
					const previous = revision && encode(data);
					const next = update(data);
					const value = encode(next);
					if (new TextEncoder().encode(value).length > PRIVATE_LIMIT) throw new Error('These settings exceed 64 KiB.');
					if (value === previous) return next;
					try {
						await stored(account, category, { revision, value });
						return next;
					} catch (e) {
						if (!(e instanceof JiraError && e.status === 409)) throw e;
						if (attempt >= 2) throw new Error('Settings changed on another device. Retry to sync.');
					}
				}
			}
			if (category === 'read') throw new Error('Inbox history sync is unavailable.');
			const { data, parts } = await snapshot(account);
			checkAccount(account);
			const next = update(data);
			await publish(account, encode(next));
			// Only the confirmed replacement makes this snapshot disposable.
			void discard(account, parts);
			return next;
		};
		const owner = JSON.stringify([account.site, account.user.id]);
		const release = holdUpdate();
		try {
			const locks = globalThis.navigator?.locks;
			const lock = name === 'settings' ? key : name;
			const saved = locks ? await locks.request(`jiro:${lock}:${owner}`, save) : await save();
			checkAccount(account);
			return saved;
		} finally {
			release();
		}
	}

	return { read, change };
}
