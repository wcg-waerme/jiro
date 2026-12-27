// Who is signed in, and whether Jira answers. The leaf of the models: the others read it, it reads none of them.
import { noFeatures, type Features } from '#lib/shared/jira/oauth.ts';
import { atom } from 'nanostores';
import { JiraError, type Me } from '#lib/shared/jira/api.ts';

/** Who is signed in; null after signing out or when Jira refuses the session (the page then goes to /login). */
export const me = atom<Me | null>(null);
export const features = atom<Features>(noFeatures);
me.listen((next, old) => {
	if (!next || next.sessionId !== old?.sessionId || next.site !== old?.site) features.set(noFeatures);
});

// All products use one grant. If a refresh loses a permission, stop offering
// actions in this workspace immediately, even in a tab that never lost focus.
export async function postProduct(path: 'assets' | 'confluence' | 'planning' | 'planning/actions',
	sessionId: string, input: object, signal: AbortSignal) {
	const options = features.get();
	const response = await fetch('/api/' + path, {
		method: 'POST', cache: 'no-store', redirect: 'error', signal,
		headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': sessionId },
		body: JSON.stringify(input)
	});
	const account = me.get();
	if (response.status === 428 && !signal.aborted && account?.oauth && account.sessionId === sessionId && features.get() === options)
		features.set({ ...noFeatures, renew: true });
	return response;
}

/** Every site signed in to in this browser, the one shown among them. */
export const accounts = atom<Me[]>([]);
/** The last sync's failure; cleared by the next one that works. */
export const error = atom('');
/** That failure was no answer at all: the page shows the cache. */
export const offline = atom(false);

// no answer from Jira (offline, the proxy can't reach it), or one that only says "not now" (its rate limit, a gateway's
// 503 or 504), as against Jira saying no: a write is kept and sent later, not put back
export const unreachable = (e: unknown) => !(e instanceof JiraError) || [429, 502, 503, 504].includes(e.status);

/** A request that failed: a refused session signs out, anything else is shown as the error. */
export function fail(e: unknown) {
	// the session cookie is gone or Jira revoked the token: the stored `me` stays, so signing in to the same site keeps the cache
	if (e instanceof JiraError && e.status === 401) return me.set(null);
	error.set((e as Error).message);
	offline.set(unreachable(e));
}

/** A request that worked: Jira answers. */
export function recover() {
	error.set('');
	offline.set(false);
}
