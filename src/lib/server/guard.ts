// What keeps the two proxies (Jira's, GitLab's) from being turned on the server's own network, or on the page.
import { lookup } from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';

/**
 * Whether the proxies may call `host` (a URL's host, with its port if it has one). With a JIRO_HOSTS list (`hosts`):
 * one on it, by name or as `*.domain`. Without: any, as `reach` refuses the server's own network when it resolves it.
 */
export function listed(host: string, hosts?: string): boolean {
	host = host.toLowerCase();
	// a host and nothing else: no `user@`, no path, nothing a URL would read as another host
	if (!/^[a-z0-9.-]+(:\d+)?$/.test(host)) return false;
	if (!hosts) return true;
	return hosts
		.split(',')
		.map((h) => h.trim().toLowerCase())
		.some((h) => (h.startsWith('*.') ? host.endsWith(h.slice(1)) : h !== '' && host === h));
}

// the server itself and the networks around it: loopback, private, shared (CGNAT), link-local, multicast and the rest
const LOCAL = new BlockList();
for (const [a, n] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 3]] as const)
	LOCAL.addSubnet(a, n, 'ipv4');
for (const [a, n] of [['::', 127], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8]] as const) LOCAL.addSubnet(a, n, 'ipv6');

/** Whether an address is the server's own or on its network (an IPv4 one written as IPv6 too). */
export function local(ip: string) {
	const v4 = ip.replace(/^::ffff:(?=\d+\.)/i, '');
	return LOCAL.check(v4, isIP(v4) === 6 ? 'ipv6' : 'ipv4');
}

/**
 * fetch for the proxies: https only, to a listed host (`hosts`: JIRO_HOSTS), or with no list to any whose addresses
 * are all outside the server's network; each redirect checked again (Jira's files live on Atlassian's media hosts),
 * the credentials left behind when it leaves the origin. `url`: where the answer came from at last.
 * The server fetches what a cookie names, and a cookie is the browser's to write: unchecked, anyone could read the
 * server's own network through it.
 * ponytail: the name is resolved here and again by fetch, so a DNS answer that changes in between (rebinding) slips
 * through; pin the address with an undici Agent's `connect.lookup` if this Jiro runs beside anything worth that
 */
export async function reach(url: string, init: RequestInit = {}, hosts?: string): Promise<{ res: Response; url: string }> {
	for (let hop = 0; hop < 5; hop++) {
		const u = new URL(url);
		if (u.protocol !== 'https:' || !listed(u.host, hosts)) throw new Error(`Not allowed: ${u.host}`);
		if (!hosts && (await lookup(u.hostname.replace(/^\[|\]$/g, ''), { all: true })).some((a) => local(a.address))) throw new Error(`On the server's network: ${u.host}`);
		const res = await fetch(url, { ...init, redirect: 'manual' });
		const to = res.status >= 300 && res.status < 400 && res.headers.get('Location');
		// Metadata requests need only the first Jira response. The caller must
		// discard the redirect itself, which may contain a signed URL.
		if (!to || init.redirect === 'manual') return { res, url };
		const next = new URL(to, url);
		// as fetch does: a 303, or a POST's 301/302, goes on as a GET; another origin gets no credentials
		const get = res.status === 303 || ((res.status === 301 || res.status === 302) && init.method === 'POST');
		const keep = new Headers(init.headers);
		if (next.origin !== u.origin) for (const h of ['Authorization', 'PRIVATE-TOKEN', 'Cookie']) keep.delete(h);
		init = { ...init, headers: keep, ...(get ? { method: 'GET', body: undefined } : {}) };
		url = next.href;
	}
	throw new Error('Too many redirects');
}

// run nothing as they are; Chrome's PDF viewer does not open in a sandbox
const PASSIVE = /^(image\/(?!svg)|video\/|audio\/|application\/(pdf|json)\b)/i;

/**
 * Headers for an answer passed on from Jira or GitLab. A file there is any of its users' to upload, and a link opens it
 * under Jiro's own address: what a browser could run as a page (HTML, SVG, XML) is sandboxed, so it runs no script and
 * is no part of this origin, and nothing is taken for another type than it says.
 */
export const inert = (type: string): Record<string, string> => ({
	'X-Content-Type-Options': 'nosniff',
	...(PASSIVE.test(type) ? {} : { 'Content-Security-Policy': 'sandbox' })
});
