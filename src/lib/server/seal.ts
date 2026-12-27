// A cookie's value sealed with the server's secret (AES-256-GCM, Web Crypto): unreadable and untouchable without it.
const PREFIX = 'v1.';
const keys = new Map<string, Promise<CryptoKey>>();
const key = (secret: string) => {
	if (!keys.has(secret))
		keys.set(
			secret,
			crypto.subtle.digest('SHA-256', new TextEncoder().encode(secret)).then((d) => crypto.subtle.importKey('raw', d, 'AES-GCM', false, ['encrypt', 'decrypt']))
		);
	return keys.get(secret)!;
};
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

/** `text` sealed with `secret`; as it is with none (no JIRO_SECRET set). */
export async function seal(text: string, secret?: string): Promise<string> {
	if (!secret) return text;
	const iv = crypto.getRandomValues(new Uint8Array(12));
	const body = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(secret), new TextEncoder().encode(text)));
	// Large recovery checkpoints would exceed the argument limit of String.fromCharCode(...bytes).
	return PREFIX + Buffer.concat([iv, body]).toString('base64url');
}

/**
 * What `seal` sealed; a value never sealed (from before the secret was set) as it is, sealed on its next write. Null:
 * sealed with another secret, or tampered with.
 */
export async function unseal(value: string, secret?: string): Promise<string | null> {
	if (!value.startsWith(PREFIX)) return value;
	if (!secret) return null;
	try {
		const raw = unb64(value.slice(PREFIX.length));
		const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: raw.subarray(0, 12) }, await key(secret), raw.subarray(12));
		return new TextDecoder().decode(text);
	} catch {
		return null;
	}
}
