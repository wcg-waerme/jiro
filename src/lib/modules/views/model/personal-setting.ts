import { atom, computed } from 'nanostores';
import { me } from '#lib/modules/session/model/session.model.ts';
import { cloudPreference, currentCloud } from './cloud-preference.ts';

type Operation = { saving: boolean; error?: string; retry: () => void };
const operations = atom<Record<string, Operation>>({});
export const settingsStatus = computed(operations, (all) => {
	const jobs = Object.values(all);
	const failure = jobs.find((job) => job.error && job.saving) ?? jobs.find((job) => job.error);
	return { busy: jobs.length > 0, saving: jobs.some((job) => job.saving), failure };
});
export function retrySettings() {
	for (const job of Object.values(operations.get())) if (job.error) job.retry();
}

// A session may end while a request or a queued edit is still in flight.
let session = 0;
const reset = new Set<() => void>();
me.listen((_, previous) => {
	if (currentCloud(previous)) return;
	session++;
	operations.set({});
	for (const clear of reset) clear();
});

/** Optimistic changes are replayed in order against Jira's latest value. A slow read or earlier
 * save must not undo newer clicks. A refused save remains visible and retryable in this tab. */
export function personalSetting<T>(scope: string, empty: () => T, decode: (text: string) => T, encode: (data: T) => string) {
	const remote = cloudPreference('settings', empty, decode, encode, scope);
	const value = atom<T>(empty());
	type Edit = (data: T) => T;
	let pending: Edit[] = [];
	let writing = false;
	let revision = 0;
	reset.add(() => {
		pending = [];
		writing = false;
		revision++;
		value.set(empty());
	});

	function status(job?: Operation) {
		const next = { ...operations.get() };
		if (job) next[scope] = job;
		else delete next[scope];
		operations.set(next);
	}

	async function sync() {
		const account = me.get();
		if (account?.kind !== 'cloud' || writing) return;
		const reading = ++revision;
		const current = session;
		writing = !!pending.length;
		status({ saving: writing, retry: sync });
		try {
			if (!writing) {
				const saved = await remote.read(account);
				if (reading !== revision) return;
				value.set(saved);
			} else {
				// Coalesce a synchronous batch, including Mark all read, into one request.
				await Promise.resolve();
				while (current === session && pending.length) {
					const batch = pending.slice();
					const saved = await remote.change(account, (data) => batch.reduce<T>((state, apply) => apply(state), data));
					if (current !== session) return;
					pending.splice(0, batch.length);
					value.set(pending.reduce<T>((state, apply) => apply(state), saved as T));
				}
			}
			status();
		} catch (e) {
			if (reading === revision) status({ saving: writing, error: (e as Error).message, retry: sync });
		} finally {
			if (reading === revision) writing = false;
		}
	}

	function edit(apply: Edit) {
		const next = apply(value.get());
		if (next === value.get()) return;
		value.set(next);
		if (me.get()?.kind !== 'cloud') return;
		pending.push(apply);
		void sync();
	}
	return { value, sync, edit };
}

// Preferences can be edited outside Jiro. Accept only the options this version understands.
// Validate writes too, so no extra fields (such as an issue summary or query) can reach Jira.
type Check = (value: unknown) => boolean;
export const flag: Check = (v) => typeof v === 'boolean';
export const oneOf = (allowed: readonly string[]): Check => (v) => typeof v === 'string' && allowed.includes(v);
export const listOf = (check: Check): Check => (v) => Array.isArray(v) && v.every(check) && new Set(v).size === v.length;
export const invalidSetting = () => new Error('Invalid personal settings. Jira was left unchanged.');

/** A chip only changes its own membership, even if another device edited the list meanwhile. */
export function mergeSelection<T>(before: T[], next: T[], current?: T[]): T[] {
	if (!current) return next;
	return [
		...current.filter((item) => !before.includes(item) || next.includes(item)),
		...next.filter((item) => !before.includes(item) && !current.includes(item))
	];
}

export function options<T extends object>(scope: string, checks: Record<keyof T, Check>) {
	function checked(data: unknown): Partial<T> {
		if (!data || typeof data !== 'object' || Array.isArray(data)) throw invalidSetting();
		for (const [key, value] of Object.entries(data)) {
			if (!Object.hasOwn(checks, key) || !checks[key as keyof T](value)) throw invalidSetting();
		}
		return data as Partial<T>;
	}
	const decode = (text: string) => {
		try {
			return checked(JSON.parse(text));
		} catch {
			throw invalidSetting();
		}
	};
	return personalSetting<Partial<T>>(scope, () => ({}), decode, (data) => JSON.stringify(checked(data)));
}
