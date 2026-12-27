// Local read-only status. Stop the application before acknowledgement. Never contact Jira.
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import { argv, env } from 'node:process';
import { DatabaseSync } from 'node:sqlite';
import { acknowledgeFollowup, enrolledSettingsDue, settingsFollowup } from './preference-review.ts';
import { requireInventory } from './privacy.ts';

// A missing schedule means a first report is due. Tombstones only enforce
// a waiting period after erasure and must not inflate the subject count.
function summary(db: DatabaseSync, now: number) {
	const row = db.prepare(`SELECT count(*) AS enrolled,
		count(*) FILTER (WHERE p.due IS NULL OR p.due <= ?) AS due,
		min(p.due) FILTER (WHERE p.due > ?) AS next,
		(SELECT count(*) FROM privacy_unresolved) AS unknownAge,
		(SELECT count(*) FROM privacy_attempts) AS openAttempts,
		EXISTS (SELECT 1 FROM privacy WHERE tag = 'retry' AND due > ?) AS backoff
		FROM privacy_subjects s LEFT JOIN privacy p ON s.tag = p.tag`).get(now, now, now)!;
	return {
		enrolled: row.enrolled, due: row.due, nextScheduled: row.next === null ? null : new Date(Number(row.next)).toISOString(),
		unknownAge: row.unknownAge, openAttempts: row.openAttempts, backoff: !!row.backoff, settingsReviews: enrolledSettingsDue(db, now)
	};
}

function main() {
	const [command, revision, ...extra] = argv.slice(2);
	const write = command === 'acknowledge';
	if (command !== 'status' && !write) throw new Error();
	if (extra.length || write !== (revision !== undefined)) throw new Error();
	const dir = env.JIRO_DATA_DIR;
	if (!dir || !isAbsolute(dir)) throw new Error();
	const file = join(dir, 'grants.sqlite');
	if (!existsSync(file)) throw new Error();
	const db = new DatabaseSync(file, { readOnly: !write });
	try {
		if (!write) db.exec('BEGIN');
		requireInventory(db, {
			site: env.JIRO_OAUTH_SITE ?? '', id: env.JIRO_OAUTH_CLIENT_ID ?? '', key: env.JIRO_SECRET ?? ''
		});
		if (write) acknowledgeFollowup(db, revision);
		const current = settingsFollowup(db);
		if (write && current === undefined) throw new Error();
		const result = write ? {} : summary(db, Date.now());
		if (!write) db.exec('COMMIT');
		console.log(JSON.stringify({ revision: current, ...result }));
	} finally {
		db.close();
	}
}

try {
	main();
} catch {
	console.error('Check the installation and the current settings review revision.');
	process.exitCode = 1;
}
