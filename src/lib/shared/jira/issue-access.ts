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
	// An omitted level gives us no evidence that the issue is unrestricted.
	return fields?.security === null && spaceKind(fields.project?.projectTypeKey) === 'ordinary' &&
		!hasRestrictions(fields.issuerestriction);
}
