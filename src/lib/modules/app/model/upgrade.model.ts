import { computed } from 'nanostores';
import * as db from '#lib/shared/db/db.ts';
import { updateLocks } from '#lib/shared/helpers/update-lock.ts';
import type { Me } from '#lib/shared/jira/api.ts';
import { requestFiles } from '#lib/modules/issue/model/service-request.ts';
import { queue } from '#lib/modules/issue/model/queue.model.ts';
import { noFeatures, type Features } from '#lib/shared/jira/oauth.ts';
import { features, me } from '#lib/modules/session/model/session.model.ts';
import { settingsStatus } from '#lib/modules/views/model/personal-setting.ts';
import { drafts } from '#lib/modules/views/model/search.model.ts';

export type SignInOptions = { site: string | null; upgrade?: true; required?: boolean; reconnect?: true; orphan?: { sessionId?: string }; profile?: { account: string; sessionId?: string } };

export async function signInOptions(resume = false): Promise<SignInOptions> {
	const response = await fetch('/api/oauth', {
		cache: 'no-store', signal: AbortSignal.timeout(10_000), headers: resume ? { 'X-Jiro-Resume': '1' } : {}
	});
	if (!response.ok) throw new Error('Could not check Atlassian sign-in.');
	return response.json();
}

const unsaved = computed([updateLocks, requestFiles, drafts, settingsStatus], (busy, files, views, settings) =>
	!!busy || Object.keys(files).length > 0 || Object.keys(views).length > 0 || settings.saving);
const owner = (m: Me) => JSON.stringify([m.site, m.user.id]);
const lock = (m: Me) => 'jiro:upgrade:' + owner(m);

// An upload, a live filter draft or a preference write in another open tab must not be
// discarded when that tab retires. Saved comment drafts already live under this account.
export function watchUpgrade(account: Me) {
	if (account.kind !== 'cloud') return;
	if (account.oauth && account.sessionId) {
		let checked = 0;
		let revision = 0;
		const check = async () => {
			if (!matches(account, me.get()) || document.hidden || !navigator.onLine || Date.now() - checked < 60_000) return;
			const current = ++revision;
			const before = features.get();
			checked = Date.now();
			try {
				const res = await fetch('/api/oauth', {
					cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10_000),
					headers: { 'X-Jiro-Session': account.sessionId! }
				});
				if (!res.ok) throw new Error();
				const options: { site: string; features?: Features } = await res.json();
				if (revision === current && before === features.get() && matches(account, me.get()) && options.site === account.site)
					features.set(options.features ?? noFeatures);
			} catch { if (revision === current) checked = 0; }
		};
		window.addEventListener('online', check);
		window.addEventListener('storage', (event) => {
			if (event.key !== 'jiro.permissions') return;
			checked = 0;
			void check();
		});
		document.addEventListener('visibilitychange', check);
		void check();
	}
	if (!navigator.locks) return;
	let release: (() => void) | undefined;
	unsaved.subscribe((busy) => {
		if (!busy) {
			release?.();
			release = undefined;
		} else if (!release) {
			const pending = new Promise<void>((done) => release = done);
			void navigator.locks.request(lock(account), { mode: 'shared' }, () => pending);
		}
	});
}

const changed = 'The connection changed. Reopen Jiro in the same browser and try again.';
const blocked = 'Finish pending changes, file uploads and view edits in all tabs before switching.';

// The normal sign-in and callback also handle a change in workspace permissions.
export async function renewSignIn(ready: () => boolean) {
	const active = me.get();
	if (!active?.oauth || !active.sessionId || !features.get().renew) throw new Error(changed);
	return startUpgrade({ site: active.site }, active, ready);
}

// Check twice, including after the provider redirect. Share the queue lock with submissions
// and replays. A device locked out by a switch elsewhere must be able to resume its queue.
async function guarded(options: SignInOptions, active: Me | undefined, run: (account: Me) => Promise<void>) {
	let stored = (await db.everySite<Me>('me')).find((a) => a.site === options.site);
	if (!stored && !active && options.upgrade && options.site) {
		const { profile, site } = await signInOptions(true);
		if (profile && site === options.site)
			stored = { site, kind: 'cloud', user: { id: profile.account, name: '' }, sessionId: profile.sessionId };
	}
	const account = stored;
	if (!account || !!account.oauth !== !!active?.oauth || account.kind !== 'cloud' || (active && !matches(account, active))) throw new Error(changed);
	const check = async () => {
		const pending = await db.readQueue(account);
		if (!pending || (active && !matches(account, me.get()))) throw new Error(changed);
		if (unsaved.get() || (!options.required && (pending.length || (active && queue.get().length)))) throw new Error(blocked);
		await run(account);
	};
	if (!navigator.locks) return check();
	await navigator.locks.request(lock(account), { ifAvailable: true }, async (available) => {
		if (!available) throw new Error(blocked);
		await navigator.locks.request('jiro:queue:' + owner(account), { ifAvailable: true }, (available) => {
			if (!available) throw new Error(blocked);
			return check();
		});
	});
}

const matches = (a: Me, b?: Me | null) => a.site === b?.site && a.user.id === b.user.id && a.sessionId === b.sessionId;
const request = (account: Me) => ({
	method: 'POST',
	headers: { 'Content-Type': 'application/json', ...(account.sessionId && { 'X-Jiro-Session': account.sessionId }) },
	body: JSON.stringify({ site: account.site, account: account.user.id })
});

export async function startUpgrade(options: SignInOptions, active?: Me, ready?: () => boolean) {
	if (options.reconnect && !active && options.site && !(await db.everySite<Me>('me')).some((a) => a.site === options.site)) {
		const { orphan, site } = await signInOptions(true);
		if (!orphan || site !== options.site || unsaved.get()) throw new Error(changed);
		const res = await fetch('/api/oauth', {
			method: 'POST',
			headers: { 'Content-Type': 'application/json', ...(orphan.sessionId && { 'X-Jiro-Session': orphan.sessionId }) },
			body: JSON.stringify({ site, reconnect: true })
		});
		if (!res.ok) throw new Error(changed);
		location.assign((await res.json()).url);
		return;
	}
	return guarded(options, active, async (account) => {
		const res = await fetch('/api/oauth', request(account));
		if (!res.ok) throw new Error(changed);
		const { url } = await res.json();
		if (unsaved.get() || (active?.oauth && queue.get().length) || (active && !matches(account, me.get())) || (ready && !ready())) throw new Error(blocked);
		location.assign(url);
	});
}

export async function finishUpgrade(signIn: (m: Me) => Promise<void>) {
	const options = await signInOptions();
	if (!options.upgrade) throw new Error(changed);
	await guarded(options, undefined, async (previous) => {
		const res = await fetch('/api/oauth/finish', request(previous));
		if (!res.ok) throw new Error(changed);
		const next: Me = await res.json();
		if (!next.oauth || next.site !== previous.site || next.user.id !== previous.user.id) throw new Error(changed);
		await signIn(next);
	});
}
