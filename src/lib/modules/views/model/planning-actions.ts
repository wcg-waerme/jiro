import { atom } from 'nanostores';
import { revalidate } from '#lib/modules/session/model/resume.model.ts';
import { offline } from '#lib/modules/session/model/session.model.ts';
import { holdUpdate } from '#lib/shared/helpers/update-lock.ts';
import type { Me } from '#lib/shared/jira/api.ts';
import type { PlanningAction, PlanningActionResult } from '#lib/shared/jira/planning-actions.ts';
import type { GraphPage, PlanningItem } from '#lib/shared/jira/planning-directory.ts';
import { planningResource } from '#lib/shared/jira/planning-identity.ts';
import { currentCloud } from './cloud-preference.ts';

export async function planningRead<T = GraphPage>(sessionId: string, input: object, signal: AbortSignal): Promise<T> {
	const res = await fetch('/api/planning', {
		method: 'POST', cache: 'no-store', redirect: 'error', signal,
		headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': sessionId },
		body: JSON.stringify(input)
	});
	if (!res.ok) throw res.status;
	return res.json();
}

// A dialog can unmount on navigation while the provider is still processing the write.
export const planningSaving = atom(false);

function confirms(request: PlanningAction, item?: PlanningItem) {
	if (!item || planningResource.exec(item.id)?.[2] !== item.kind || !item.label) return false;
	if (request.action === 'link') return item.kind === 'goal' && item.id === request.goal;
	return item.kind === request.kind && (request.action === 'create' || item.id === request.id) &&
		item.label === request.name && (!request.targetDate || item.targetDate === request.targetDate);
}

const rejected: Record<number, string> = {
	400: 'Check the details and try again.',
	401: 'Your session needs to be verified. Reopen this form after signing in.',
	403: 'You don’t have permission to make this change.',
	409: 'The details have changed. Refresh and review them before saving.',
	422: 'Atlassian does not support this change.',
	428: 'Workspace permissions changed. Sign in with Atlassian again.'
};

type Outcome = PlanningActionResult | { error: string; uncertain?: boolean };

export async function savePlanning(account: Me | null, input: PlanningAction, allowed: () => boolean): Promise<Outcome> {
	const unavailable = { error: 'Couldn’t verify access. Nothing was sent.' };
	if (!account?.oauth || !account.sessionId || !currentCloud(account) || planningSaving.get()) return unavailable;
	planningSaving.set(true);
	const release = holdUpdate();
	try {
		if (!await revalidate() || !currentCloud(account) || !allowed() || offline.get()) return unavailable;
		const response = await fetch('/api/planning/actions', {
			method: 'POST', cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(45_000),
			headers: { 'Content-Type': 'application/json', 'X-Jiro-Session': account.sessionId },
			body: JSON.stringify(input)
		});
		if (response.status === 401 && currentCloud(account)) void revalidate(true);
		if (rejected[response.status]) return { error: rejected[response.status] };
		if (response.status === 200) {
			const result: PlanningActionResult = await response.json();
			if (currentCloud(account) && confirms(input, result?.item)) return result;
		}
	} catch {
		// Network loss and unreadable acknowledgements can both follow a successful write.
	} finally {
		release();
		planningSaving.set(false);
	}
	return { uncertain: true, error: 'Couldn’t confirm the change. Check Atlassian before trying again.' };
}
