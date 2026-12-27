import { fail, features, me, offline } from '#lib/modules/session/model/session.model.ts';
import { api, JiraError, type Issue } from '#lib/shared/jira/api.ts';
import { objectFieldIds, type AssetRef } from '#lib/shared/jira/assets.ts';
import { open, path } from './issue.model.ts';
import { hideOnDenial, issues, readGuard } from './issue-reads.ts';
import { queue } from './queue.model.ts';
import { sameSession } from './service-request.ts';
import { confirmedObjects, editableObjects, objectEdit, type ObjectField, type ObjectIssue } from './object-fields.ts';

const changed = 'The field or your access changed. Reopen the issue to check the latest objects.';
const unconfirmed = 'Could not confirm the links. Check the issue before trying again.';

// Live reads only. A site or issue-type cache of edit metadata cannot tell us
// whether this account can still set this particular field on this issue.
export function objectEditor(issue: Issue, active: () => boolean) {
	const { key } = issue;
	const account = me.get();
	const guard = readGuard(key);
	const ids = objectFieldIds(issue);
	const current = () => {
		const flags = features.get();
		const live = issues.get()[key];
		return active() && guard() && sameSession(account) && account.oauth && account.sessionId && account.kind === 'cloud' &&
			flags.assets && flags.issueWrites && !offline.get() && !!live && ids.length > 0 &&
			ids.every(id => objectFieldIds(live).includes(id));
	};

	async function read(fields: string[], edit: boolean) {
		if (!current()) return;
		const url = path(key, true) + '?fields=' + fields.join(',') + (edit ? '&expand=editmeta' : '');
		const result = await api<ObjectIssue>('GET', url).catch(error => {
			if (current()) {
				if (error instanceof JiraError && error.status === 401) fail(error);
				else hideOnDenial(key, error);
			}
			return undefined;
		});
		if (current() && result?.key === key) return result;
	}

	async function load() {
		const details = await read(ids, true);
		return details && editableObjects(details, ids);
	}

	async function save(field: ObjectField, additions: AssetRef[], removals: string[]) {
		if (!ids.includes(field.id)) return changed;
		const fresh = await read([field.id], true);
		if (!current()) return changed;
		if (!fresh) return 'Could not verify the object field. Check your connection and reopen the issue.';
		const edit = objectEdit(field, editableObjects(fresh, [field.id])[0], additions, removals);
		if (!edit) {
			void open(key, true);
			return changed;
		}
		if (queue.get().some(entry => entry.key === key)) return 'Sync pending issue changes before editing objects.';
		// Target the stable issue ID. Never queue a replacement or repeat a PUT
		// on a lost acknowledgement. Read the actual set back from Jira instead.
		try {
			await api('PUT', path(field.issueId, true), edit.body);
		} catch (error) {
			if (error instanceof JiraError && [400, 401, 403, 404, 409, 422, 429].includes(error.status)) {
				if (current() && error.status === 401) fail(error);
				else if (current()) void open(key, true);
				return error.status === 400 || error.status === 422
					? 'Jira rejected this selection. Check the field’s object type and number of allowed links.'
					: 'Jira declined the change. Check your access and reopen the issue.';
			}
		}
		const stored = await read([field.id], false);
		if (!current()) return unconfirmed;
		void open(key, true);
		if (!stored || !confirmedObjects(stored, field, edit.expected)) return unconfirmed;
	}

	return { load, save };
}
