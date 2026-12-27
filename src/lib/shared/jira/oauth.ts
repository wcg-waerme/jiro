// Public console permissions. The guide and the authorization request must agree.
export const PERMISSIONS = {
	'Jira API · classic': ['read:jira-user', 'read:jira-work', 'write:jira-work'],
	'Jira API · granular': [
		'read:user-configuration:jira', 'write:user-configuration:jira', 'delete:user-configuration:jira',
		'read:project:jira', 'read:issue-details:jira', 'read:jql:jira',
		'read:user:jira', 'read:group:jira', 'read:avatar:jira', 'read:project-category:jira',
		'read:project-role:jira', 'write:project-role:jira', 'delete:project-role:jira'
	],
	'Jira Software API': [
		'read:board-scope:jira-software', 'read:board-scope.admin:jira-software', 'write:board-scope:jira-software',
		'read:sprint:jira-software', 'write:sprint:jira-software', 'write:issue:jira-software'
	],
	'Jira Service Management API': ['read:servicedesk-request', 'write:servicedesk-request']
};
export const SCOPES = ['offline_access', ...Object.values(PERMISSIONS).flat()].join(' ');
export const PLANNING_SCOPES = ['read:goal:goals', 'read:project:projects'];
export const PLANNING_WRITE_SCOPES = ['write:goal:goals', 'write:project:projects'];
export const ASSETS_SCOPES = ['read:cmdb-object:jira'];
export const CONFLUENCE_SCOPES = ['read:page:confluence'];
export type Features = { planning: boolean; write: boolean; assets: boolean; issueWrites?: boolean; confluence: boolean; renew: boolean };
export const noFeatures: Features = { planning: false, write: false, assets: false, confluence: false, renew: false };

// An installation requests all enabled products in the same Atlassian sign-in.
export function loginScopes({ planning, write, assets, confluence }: Omit<Features, 'renew'>) {
	return [SCOPES, ...(planning ? PLANNING_SCOPES : []), ...(planning && write ? PLANNING_WRITE_SCOPES : []),
		...(assets ? ASSETS_SCOPES : []), ...(confluence ? CONFLUENCE_SCOPES : [])].join(' ');
}
export const CALLBACK = '/api/oauth/callback';
export const CLOUD_SITE = /^https:\/\/[a-z0-9-]+\.atlassian\.net$/;
