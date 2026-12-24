import { atom, type WritableAtom } from 'nanostores';
import { kept } from '#lib/shared/helpers/ui.ts';
import { me } from './session.model.ts';

/** A browser choice for one site and user. Never assume ownership of an old, unscoped key.
 * OAuth quick filters may identify other people, so only keep them for this signed-in tab.
 * A profile refresh must not reset the current login's choices. */
export function localChoice<T>(key: string, empty: T, transientOAuth = false) {
	const value = atom<T>(empty);
	const show = value.set;
	let source: WritableAtom<T> | undefined;
	let detach: (() => void) | undefined;
	me.subscribe((account, previous) => {
		if (account && previous && previous.site === account.site && previous.user.id === account.user.id &&
			previous.sessionId === account.sessionId && previous.oauth === account.oauth) return;
		detach?.();
		source = undefined;
		if (!account?.site || !account.user.id) return show(empty);
		const owner = JSON.stringify([account.site, account.user.id]);
		source = transientOAuth && account.oauth ? atom<T>(empty) : kept<T>(key + '.' + owner, empty);
		detach = source.subscribe(show);
	});
	value.set = (next) => source?.set(next);
	return value;
}
