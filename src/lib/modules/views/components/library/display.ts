import type { Directory } from '../../model/library-navigation.ts';

export function problem(status: unknown, kind: Directory) {
	if (status === 400) return kind === 'documents' ? 'Use a title or a page link from this site.' : 'Use a name or key without special query characters.';
	if (status === 403 || status === 404) return kind === 'documents' ? 'Document unavailable or access denied.' : 'Object unavailable or access denied.';
	if (status === 401 || status === 428) return 'Sign in with Atlassian to continue.';
	if (status === 429) return 'Too many requests. Try again later.';
	return 'Could not load ' + kind + '.';
}
