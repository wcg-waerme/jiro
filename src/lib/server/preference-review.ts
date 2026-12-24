import type { DatabaseSync } from 'node:sqlite';

const day = 86_400_000;
const period = 90 * day;
const prepared = new WeakSet<DatabaseSync>();

// One coarse time per existing subject. Never keep a history of visits or
// anything about which settings, pages, devices or issues someone used.
export function ensureSettings(db: DatabaseSync) {
	if (prepared.has(db)) return;
	db.exec(`CREATE TABLE IF NOT EXISTS privacy_settings (
		tag TEXT PRIMARY KEY, anchor INTEGER NOT NULL, pending INTEGER NOT NULL CHECK(pending IN (0,1))
	) STRICT`);
	prepared.add(db);
}

// Authenticated app use only. A reporting token refresh is not account activity.
// Round down to the day. A late return must not cancel an outstanding review.
export function touchSettings(db: DatabaseSync, id: string, now = Date.now()) {
	ensureSettings(db);
	const today = Math.floor(now / day) * day;
	db.prepare(`INSERT INTO privacy_settings (tag,anchor,pending) VALUES (?, ?, 0)
		ON CONFLICT(tag) DO UPDATE SET
			pending = max(pending, anchor <= ?), anchor = excluded.anchor
		WHERE anchor < excluded.anchor`).run(id, today, today - period);
}

export function forgetSettings(db: DatabaseSync, id: string) {
	ensureSettings(db);
	db.prepare('DELETE FROM privacy_settings WHERE tag = ?').run(id);
}

// On inventory activation, prior use of a legacy login is unknown.
// Queue it for inspection instead of fabricating an activity date.
export function enrollSettings(db: DatabaseSync) {
	ensureSettings(db);
	db.exec(`INSERT OR IGNORE INTO privacy_settings (tag,anchor,pending)
		SELECT tag, 0, 1 FROM privacy_subjects UNION SELECT tag, 0, 1 FROM privacy_unresolved`);
}

export function settingsDue(db: DatabaseSync, now = Date.now()) {
	ensureSettings(db);
	return !!db.prepare('SELECT 1 FROM privacy_settings WHERE pending = 1 OR anchor <= ? OR anchor > ? LIMIT 1')
		.get(now - period, now);
}

// Offline operator action after an actual review. Match the exact state that
// was inspected. Never delete or overwrite a Jira preference.
export function acknowledgeSettings(db: DatabaseSync, id: string, anchor: number, now = Date.now()) {
	ensureSettings(db);
	const result = db.prepare(`UPDATE privacy_settings SET pending = 0, anchor = ?
		WHERE tag = ? AND anchor = ? AND (pending = 1 OR anchor <= ? OR anchor > ?)`)
		.run(Math.floor(now / day) * day, id, anchor, now - period, now);
	if (!result.changes) throw new Error('Review state changed or no review is due.');
}
