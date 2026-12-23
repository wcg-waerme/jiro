export type CachePolicy = 'allow' | 'minimize' | 'unknown';

// Unknown authorizes neither disclosure nor destruction of past downloads.
export async function cachePolicy(request?: Promise<Response>): Promise<CachePolicy> {
	try {
		const response = await (request ?? fetch('/api/privacy', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) }));
		if (response.ok) {
			const policy = await response.json();
			if (typeof policy.minimize === 'boolean') return policy.minimize ? 'minimize' : 'allow';
		}
	} catch {}
	return 'unknown';
}
