import type { DatabaseSync } from 'node:sqlite';
import { validPreference, type Preference } from '../shared/jira/personal-preferences.ts';
import { seal, unseal } from './seal.ts';
import { ensureSettings } from './preference-review.ts';

type Owner = { tag: string; cloud: string; key: string; active: () => boolean };
type Update = { revision: string | null; value: string };

// The encrypted envelope binds the plaintext to the exact account, site, key and revision.
// Use one installation secret with seal's existing key cache, never one cached key per update.
export async function personalPreference(db: DatabaseSync, owner: Owner, scope: Preference, update?: Update) {
	ensureSettings(db);
	const { tag, cloud, key, active } = owner;
	if (!active()) return { status: 401 };
	if (!update) {
		const row = db.prepare('SELECT revision, data FROM personal_preferences WHERE tag = ? AND cloud = ? AND scope = ?')
			.get(tag, cloud, scope);
		if (!row) return { status: 200, revision: null, value: null };
		const text = typeof row.data === 'string' && row.data.startsWith('v1.') && await unseal(row.data, key);
		if (!active()) return { status: 401 };
		const data = text && JSON.parse(text);
		if (!data || data.tag !== tag || data.cloud !== cloud || data.scope !== scope || data.revision !== row.revision ||
			!validPreference(scope, data.value)) return { status: 503 };
		return { status: 200, revision: data.revision as string, value: data.value as string };
	}

	const { revision, value } = update;
	if (Object.keys(update).length !== 2 || !(revision === null || typeof revision === 'string' && revision.length === 36) ||
		!validPreference(scope, value)) return { status: 400 };
	const next = crypto.randomUUID();
	const data = await seal(JSON.stringify({ tag, cloud, scope, revision: next, value }), key);
	// No await between the final session check and the compare-and-swap. Logout and erasure win.
	if (!active()) return { status: 401 };
	const result = revision === null
		? db.prepare('INSERT INTO personal_preferences (tag, cloud, scope, revision, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
			.run(tag, cloud, scope, next, data)
		: db.prepare('UPDATE personal_preferences SET revision = ?, data = ? WHERE tag = ? AND cloud = ? AND scope = ? AND revision = ?')
			.run(next, data, tag, cloud, scope, revision);
	return result.changes ? { status: 200, revision: next } : { status: 409 };
}
