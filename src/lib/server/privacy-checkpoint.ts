// Run with Node 24 from an isolated checkout. No network or application startup.
import { readFileSync, writeFileSync } from 'node:fs';
import { isAbsolute } from 'node:path';
import { argv, env } from 'node:process';
import { capture, fingerprint, inspectViews, reconcile, stage } from './privacy-recovery.ts';

const read = (file: string) => readFileSync(file, 'utf8');
function save(file: string, blob: string) {
	writeFileSync(file, blob, { flag: 'wx', mode: 0o600, flush: true });
	if (read(file) !== blob) throw new Error();
	console.log(JSON.stringify({ sha256: fingerprint(blob) }));
}

async function main() {
	const [command, ...args] = argv.slice(2);
	const [base, delta, target] = args;
	if (!args.every(isAbsolute)) throw new Error();
	const c = { site: env.JIRO_OAUTH_SITE ?? '', key: env.JIRO_SECRET ?? '', id: env.JIRO_OAUTH_CLIENT_ID ?? '' };
	if (command === 'stage' && args.length === 3) {
		const counts = await stage(target, c, read(base), read(delta), env.JIRO_RECOVERY_DIGEST ?? '');
		console.log(JSON.stringify(counts));
		return;
	}
	const dir = env.JIRO_DATA_DIR;
	if (!dir || !isAbsolute(dir)) throw new Error();
	if (command === 'check-views' && !args.length) {
		const counts = inspectViews(dir);
		console.log(JSON.stringify(counts));
		if (counts.blocked || counts.invalid) process.exitCode = 2;
	} else if (command === 'capture' && args.length === 1) {
		save(base, await capture(dir, c));
	} else if (command === 'reconcile' && args.length === 2) {
		save(delta, await reconcile(dir, c, read(base)));
	} else throw new Error();
}

main().catch(() => {
	console.error('Recovery check failed. Keep the installation closed and verify the inputs.');
	process.exitCode = 1;
});
