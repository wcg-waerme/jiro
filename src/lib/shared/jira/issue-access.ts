import type { Issue } from './api.ts';

// Use the full detail shape to decide whether a separate comment page can
// share the issue's retention window. Search and permission probes are partial.
export const issueDetailQuery = '?fields=*all&expand=names,schema';

export function spaceKind(type?: string) {
	if (type === 'service_desk') return 'service';
	if (type === 'software' || type === 'business' || type === 'product_discovery') return 'ordinary';
	return 'unknown';
}

type Restriction = { shouldDisplay?: boolean; issuerestrictions?: Record<string, unknown> };

export function hasRestrictions(value?: Restriction) {
	return !!value?.shouldDisplay || Object.keys(value?.issuerestrictions ?? {}).length > 0;
}

export function ordinaryAccess(fields?: {
	project?: { projectTypeKey?: string }; security?: unknown; issuerestriction?: Restriction;
}) {
	// Opt in to retention only on explicit evidence for both access schemes.
	// An absent or unfamiliar shape can still be displayed on the live path.
	const restriction = fields?.issuerestriction;
	const rules = restriction?.issuerestrictions;
	return fields?.security === null && spaceKind(fields.project?.projectTypeKey) === 'ordinary' &&
		restriction?.shouldDisplay === false && Object.keys(restriction).length === 2 &&
		typeof rules === 'object' && rules !== null && !Array.isArray(rules) && !hasRestrictions(restriction);
}

// A role or agent change can hide a reply without changing the issue's
// timestamp. A local draft is not evidence about the sender's current access.
export function withoutPrivateComments(issue: Issue): Issue {
	if (!issue.comments?.length) return issue;
	const ordinary = spaceKind(issue.project?.type) === 'ordinary';
	const comments = issue.comments.filter(c => c.pending ||
		(!c.restricted && c.jsdPublic !== false && (ordinary || c.jsdPublic === true)));
	return comments.length === issue.comments.length ? issue : { ...issue, comments, detailed: undefined };
}
