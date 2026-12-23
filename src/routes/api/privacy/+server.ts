import { minimizeData } from '#lib/server/minimization.ts';
import { json } from '@sveltejs/kit';

export function GET() {
	return json({ minimize: minimizeData() }, { headers: { 'Cache-Control': 'no-store' } });
}
