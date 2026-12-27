import { atom } from 'nanostores';
import { policyLinks } from './helpers/links.ts';

export type CachePolicy = 'allow' | 'minimize' | 'unknown';

// Reuse the page's public policy check. No extra request or persistent browser state.
export const personalSync = atom(false);
export const policyDocuments = atom<ReturnType<typeof policyLinks>>({});

// Unknown authorizes neither disclosure nor destruction of past downloads.
export async function cachePolicy(request?: Promise<Response>): Promise<CachePolicy> {
	try {
		const response = await (request ?? fetch('/api/privacy', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) }));
		if (response.ok) {
			const policy = await response.json();
			if (typeof policy.minimize === 'boolean') {
				// Don't switch a live tab back to legacy writes on an incomplete or older response.
				if (typeof window !== 'undefined' && policy.personalSync === true) personalSync.set(true);
				if (typeof window !== 'undefined') policyDocuments.set(policyLinks(policy.privacy, policy.terms));
				return policy.minimize ? 'minimize' : 'allow';
			}
		}
	} catch {}
	return 'unknown';
}
