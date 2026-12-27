// The same schemas serve the running app and a fresh, isolated recovery directory.
import type { DatabaseSync } from 'node:sqlite';

export function ensureViews(db: DatabaseSync) {
	db.exec('CREATE TABLE IF NOT EXISTS views (cloud TEXT, id TEXT, symbol TEXT NOT NULL, revision TEXT NOT NULL, PRIMARY KEY (cloud, id)) STRICT');
	if (!db.prepare('PRAGMA table_info(views)').all().some(column => column.name === 'defaults'))
		db.exec('ALTER TABLE views ADD COLUMN defaults TEXT');
}

export function ensureUpgrades(db: DatabaseSync) {
	db.exec('CREATE TABLE IF NOT EXISTS upgrades (identity TEXT PRIMARY KEY) STRICT');
}
