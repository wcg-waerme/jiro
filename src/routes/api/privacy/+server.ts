import { env } from 'node:process';
import { json } from '@sveltejs/kit';

export function GET() {
	return json({ minimize: env.JIRO_PRIVACY_REPORTING === '1' }, { headers: { 'Cache-Control': 'no-store' } });
}
