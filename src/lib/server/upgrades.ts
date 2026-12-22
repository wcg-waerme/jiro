import { createHash } from 'node:crypto';
import { getBuiltinModule } from 'node:process';
import { join } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { Session } from './session.ts';

// Keep this decision across sign-out, grant expiry and cookie key rotation. There is no
// token or email in this separately restorable database. The site is part of the key.
const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
let database: DatabaseSync | undefined;
function store(dir: string) {
	if (database) return database;
	const db = new (getBuiltinModule('node:sqlite')!.DatabaseSync)(join(dir, 'upgrades.sqlite'));
	db.exec('CREATE TABLE IF NOT EXISTS upgrades (identity TEXT PRIMARY KEY) STRICT');
	database = db;
	return db;
}
export function requiresOAuth(dir: string, site: string, account: string) {
	return !!store(dir).prepare('SELECT 1 FROM upgrades WHERE identity = ?').get(digest([site, account]));
}
export function upgrade(dir: string, site: string, account: string) {
	store(dir).prepare('INSERT OR IGNORE INTO upgrades VALUES (?)').run(digest([site, account]));
}

// Bind the pending grant even to a legacy cookie without a session id.
// No credentials are copied to the OAuth flow cookie or the pending grant.
export const binding = (s?: Session) => s && digest([s.site, s.sessionId, s.email, s.token, s.oauth]);
