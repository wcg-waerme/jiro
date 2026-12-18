import { atom } from 'nanostores';

/** Outstanding writes or other work the current tab cannot restore after a reload. */
export const updateLocks = atom(0);

export function holdUpdate() {
	updateLocks.set(updateLocks.get() + 1);
	let held = true;
	return () => {
		if (!held) return;
		held = false;
		updateLocks.set(updateLocks.get() - 1);
	};
}
