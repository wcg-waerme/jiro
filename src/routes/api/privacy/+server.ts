import { env } from 'node:process';
import { minimizeData } from '#lib/server/minimization.ts';
import { policyLinks } from '#lib/shared/helpers/links.ts';
import { json } from '@sveltejs/kit';

export function GET() {
	const links = policyLinks(env.JIRO_PRIVACY_NOTICE_URL, env.JIRO_TERMS_URL);
	return json({ minimize: minimizeData(), ...links }, { headers: { 'Cache-Control': 'no-store' } });
}
