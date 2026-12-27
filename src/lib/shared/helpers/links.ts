// Smart links, regular hyperlinks and Jira remote links have different allowed schemes.
// Parse untrusted web destinations once with the same credential and host checks.
export function destination(value: unknown, apps = false): URL | null {
	if (typeof value !== 'string' || /[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
	if (!/^https?:\/\//i.test(value) && !(apps && /^(?:linear|jira|confluence|slack|msteams):\/\//i.test(value))) return null;
	try {
		const url = new URL(value);
		return url.host && !url.username && !url.password ? url : null;
	} catch {
		return null;
	}
}

export const webUrl = (value: unknown): value is string => !!destination(value);

// These URLs are visible before sign-in. Never publish signed queries or token fragments.
export function policyLinks(privacy?: unknown, terms?: unknown) {
	const documentUrl = (value: unknown) => {
		const url = destination(value);
		return url?.protocol === 'https:' && !url.search && !url.hash ? url.href : undefined;
	};
	const notice = documentUrl(privacy);
	const conditions = documentUrl(terms);
	return { ...(notice && { privacy: notice }), ...(conditions && { terms: conditions }) };
}
