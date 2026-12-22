// Unknown policy cannot authorize new cache entries or deletion of existing data.
export async function minimize(): Promise<boolean | undefined> {
	try {
		const response = await fetch('/api/privacy', { cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(4000) });
		if (!response.ok) return;
		const policy = await response.json();
		if (typeof policy.minimize === 'boolean') return policy.minimize;
	} catch {}
}
