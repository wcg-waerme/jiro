import { env } from 'node:process';
import { config } from '#lib/server/oauth.ts';
import { JIRO_READONLY } from '$app/env/private';
import { inventoryEnabled, minimizeData } from '#lib/server/minimization.ts';
import { policyLinks } from '#lib/shared/helpers/links.ts';
import { json } from '@sveltejs/kit';

export function GET() {
	const links = policyLinks(env.JIRO_PRIVACY_NOTICE_URL, env.JIRO_TERMS_URL);
	const sync = inventoryEnabled() && !JIRO_READONLY && config();
	return json({ minimize: minimizeData(), ...links, ...(sync && { personalSync: true }) }, { headers: { 'Cache-Control': 'no-store' } });
}
