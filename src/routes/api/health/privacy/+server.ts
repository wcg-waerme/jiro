import { env } from 'node:process';
import { privacyWorker } from '#lib/server/privacy-worker.ts';

// For an independent watcher. Never expose the cause, recipients, counts or timestamps.
export function GET() {
	const status = env.JIRO_PRIVACY_REPORTING !== '1' ? 404 : privacyWorker.healthy() ? 204 : 503;
	return new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
}
