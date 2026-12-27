// Shared by the GraphQL server and Jira UI. Keep this independent of the browser client.
export const planningResource = /^ari:cloud:townsquare:([a-zA-Z0-9][a-zA-Z0-9-]{0,127}):(goal|project)\/([a-zA-Z0-9][a-zA-Z0-9_-]{0,127})$/;
export const planningKey = (key: unknown): key is string => typeof key === 'string' && /^[A-Z][A-Z0-9_]{0,63}-\d{1,20}$/.test(key);
