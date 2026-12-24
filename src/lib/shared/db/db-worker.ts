// SQLite in OPFS, as Slow Reader keeps it: the `opfs-sahpool` VFS needs no cross-origin isolation and is the fastest.
// It lets one tab hold the file: with `shared`, the worker of the tab that has it answers the queries of the others.
import { wasmWorker } from '@nanostores/sql/wasm-worker';

// not inlined: SQLite's types miss `forceReinitIfPreviouslyFailed`
const poolOptions = {
	// a closed tab can still hold the files for a moment: the next open tries the pool again, not its saved error
	forceReinitIfPreviouslyFailed: true,
	// a file per slot: the database, its journal, temporary files of big queries
	initialCapacity: 6,
	// by default a failed open deletes the pool with the database in it
	preserveOnInitFailure: true
};

/** No OPFS (private windows, blocked site data): SQLite would wait seconds for it before failing. */
async function opfs() {
	try {
		await navigator.storage.getDirectory();
		return 'createSyncAccessHandle' in (globalThis.FileSystemFileHandle?.prototype ?? {});
	} catch {
		return false;
	}
}

wasmWorker(
	async (sqlite3) => {
		// without it: a database for this page only, so the app works, only without its cache
		if (!(await opfs())) return new sqlite3.oo1.DB(':memory:');
		const pool = await sqlite3.installOpfsSAHPoolVfs(poolOptions);
		const db = new pool.OpfsSAHPoolDb('jiro.sqlite');
		db.exec('PRAGMA locking_mode = EXCLUSIVE');
		return db;
	},
	{ shared: 'jiro:db' }
).catch(() => console.error('No database, Jiro runs without its cache'));
