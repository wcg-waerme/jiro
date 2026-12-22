import People from '@lucide/svelte/icons/users';
import Target from '@lucide/svelte/icons/target';
import Flag from '@lucide/svelte/icons/flag';
import Calendar from '@lucide/svelte/icons/calendar';
import Inbox from '@lucide/svelte/icons/inbox';
import Rocket from '@lucide/svelte/icons/rocket';

import type { SymbolName } from '#lib/shared/jira/team-view.ts';

export const viewIcons = { People, Target, Flag, Calendar, Inbox, Rocket };

/** A shared view has the same icon in Quick find, Views and Favorites. */
export function sharedIcon(scope?: string, pin?: SymbolName) {
	if (scope === 'Private' || (!scope && !pin)) return;
	return viewIcons[pin ?? 'People'];
}
