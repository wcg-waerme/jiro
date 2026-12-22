# Personal data reporting for OAuth grants

This worker covers server-side OAuth grants on one Node process with one site, one client and a private data directory. It is disabled by default. The [Atlassian guide](https://developer.atlassian.com/cloud/jira/platform/user-privacy-developer-guide/) describes periodic reporting and required erasure.

## Before enabling sharing

- Review the complete inventory. This worker cannot reach SQLite, offline issues, people, drafts or attachment caches on user devices. Determine how affected users are identified and how invalidation reaches offline devices before attesting to coverage. Do not discard queued work or copy arbitrary Jira payloads into the reporting database.
- Review the separate token-migration digest, backups and any other store. Never discard the OAuth-only decision in order to clear a session. Shared view metadata does not contain a separate user directory.
- Validate the reporting endpoint and the app's permissions with an isolated installation and Atlassian's designated test accounts. Check the actual cycle header and rate limits. A successful fake provider test cannot establish live authorization. Monitor reporting failures before enabling distribution.

## Operation

For an isolated trial set `JIRO_PRIVACY_REPORTING=1` on the OAuth overlay. Do not share the data directory between clients. On startup and every five minutes after the previous pass, the worker removes expired grants and enumerates sealed grants. Pending grants alone do not authorize reporting. For each due account it sends the account ID and oldest retrieval timestamp only, using a current session for that same account. The provider recommends using an owner token. This implementation instead avoids keeping a separate privileged token or sending one user's identifier under another user's grant. Verify that this is supported before rollout.

The worker uses the normal refresh lock. Invalid grants follow normal sign-out behavior. It never creates a session, extends the local session lifetime or calls a Jira issue operation. A keyed digest and next due time live in the excluded grants database. Preserve the session secret. A successful report defaults to seven days unless Cycle-Period specifies another interval. Retry-After on throttling or temporary unavailability delays the whole worker. Check generic warnings for refused requests, invalid responses and unavailable credentials. No account IDs or response bodies belong in logs.

For closed and updated accounts, the worker removes matching active and pending server grants. In-flight sign-ins may need a retry. Users must reauthorize to obtain current data. Erased grants cannot be recovered. Disable the worker by removing the opt-in and restarting the single process. Retain the OAuth site, secret, volume and upgrades database. Never restore grants from a snapshot.

## Local verification

Run `bun run check`, `bun test`, `bun run build`, `node tests/oauth.mjs`, `node --test tests/privacy.mjs` and `node tests/privacy-startup.mjs`. The reporting tests replace network calls with a synthetic provider and use disposable SQLite databases.
