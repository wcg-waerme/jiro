# Optional Atlassian sign-in and shared views

An organization running Jiro internally can register its own integration. Each deployment uses one Jira Cloud site, one HTTPS origin and one OAuth client. Users choose **Continue with Atlassian**. **Sign in with an API token** opens the existing fallback. Installations without OAuth keep the token form.

This guide covers an internally operated instance with [its own callback URL](https://community.developer.atlassian.com/t/3l0-app-for-customer-with-diffrent-urls/92967/2). For a service offered to customers, follow [Atlassian's 3LO requirements](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/). Atlassian calls for a single distributable integration and warns against collecting customers’ API tokens or asking them to register individual apps.

## Configure each deployment

Production sign-in can go live independently of a development sandbox. Keep both instances on the same reviewed release. Give the sandbox a separate origin, OAuth app, cookie secret, data directory and Jira host. If they share a proxy network, replace the sandbox's `jiro-web` alias with a unique one. Check the effective routing and host restrictions on both instances before any write tests. Use only synthetic data in the sandbox.

1. Save the current deployment settings for rollback. Set `ORIGIN` to the HTTPS address of Jiro without a trailing slash. Set `JIRO_OAUTH_SITE` to the exact Jira origin, such as `https://example.atlassian.net`, and `JIRO_HOSTS` to that hostname alone, such as `example.atlassian.net`. Keep the existing stable, random `JIRO_SECRET` of at least 32 characters. Generate a separate one for a new instance.
2. In the [Atlassian developer console](https://developer.atlassian.com/console/myapps/), select **Create → OAuth 2.0 integration**. Under **Authorization**, configure OAuth 2.0 (3LO) with the exact callback `https://<app-host>/api/oauth/callback` on your Jiro origin. Under **Permissions**, add the APIs and scopes below. Check the [requested list](../src/lib/server/oauth.ts) against your console, especially the granular user preference scopes.
3. From **Settings**, supply the client ID and secret as `JIRO_OAUTH_CLIENT_ID` and `JIRO_OAUTH_CLIENT_SECRET` in the protected deployment environment. Keep secrets out of the checkout. Redact callback queries, authorization headers and cookies from logs.
4. Set `JIRO_DATA_PATH` to an existing absolute path outside the checkout, writable only by the container's node user (UID 1000, directory mode 0700). Apply [the OAuth overlay](compose.oauth.yaml) after the [base file](../compose.production.yaml). Without Compose, set `JIRO_DATA_DIR` to the writable directory in the container. Use a single application process with a persistent local filesystem. Keep this directory outside the web root.
5. Restrict access to Jiro to the intended audience. Initially only the app owner can authorize it. To allow other accounts, [enable sharing under **Distribution**](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/#distributing-your-oauth-2-0--3lo--apps). This does not publish a Marketplace listing or restrict users to your organization. Atlassian may display a warning for an unreviewed integration.
6. Confirm that `GET /api/oauth` returns the intended site. A null site means OAuth is disabled. Choose **Continue with Atlassian** and verify the site, account and read access in a browser and the installed web app. The callback must return to the same browser profile. Authorizing an additional site in Atlassian must never change the selected site.

| Purpose | Requested access |
| --- | --- |
| Identity, issues, filters and files | `read:jira-user`, `read:jira-work`, `write:jira-work` |
| [Personal preferences](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/) including multipart cleanup | `read:user-configuration:jira`, `write:user-configuration:jira`, `delete:user-configuration:jira` |
| [Boards and sprints](https://developer.atlassian.com/cloud/jira/software/scopes-for-oauth-2-3LO-and-forge-apps/) | `read:project:jira`, `read:issue-details:jira`, `read:board-scope:jira-software`, `read:board-scope.admin:jira-software`, `write:board-scope:jira-software`, `read:sprint:jira-software`, `write:sprint:jira-software`, `write:issue:jira-software` |
| [Service requests](https://developer.atlassian.com/cloud/jira/service-desk/scopes-for-oauth-2-3LO-and-forge-apps/) | `read:servicedesk-request`, `write:servicedesk-request` |
| Rotating refresh tokens | `offline_access` |

Jira permissions and product access still apply. Check token renewal and test creation, edits, attachments, threads, preferences, boards and service requests against the sandbox. Some Jira endpoints may be unavailable to OAuth apps even with the listed scopes. No consent for other products is requested.

## Check the permission boundary

In the sandbox, save a private view, then open **Share**. Check the owner, saved query and access list. Choose a person, space or group and confirm **Share read-only**. Jiro adds a [Jira filter permission](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-filter-sharing/) and reads it back. This works with either Cloud login method, subject to Jira permissions. Test that the recipient can open the filter and sees only their permitted issues. Check that unrelated grants stay intact. Remove access in Jira.

For shared sidebar placement, use two accounts signed in with Atlassian. As the owner of a shared view choose an icon under **Share** and select **Show in sidebars**. The second account should see it under **Views** after Sync if it has access. Verify that private filters cannot be added, another user cannot change the icon, stale edits fail and losing Jira access removes the entry on Sync. Previously cached offline data can remain in the browser until sign-out.

`views.sqlite` stores only the Jira cloud ID, filter ID, icon name and a revision. The catalog checks [Jira filter visibility](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-filters/) in the current user's session. Choosing **Remove from sidebars** leaves the original Jira filter and personal stars intact.

`grants.sqlite` holds encrypted OAuth grants. The httpOnly session cookie carries an opaque handle. Sign-out deletes the matching grant. Sessions expire after 30 days, unfinished logins after ten minutes. Expired records are purged during subsequent logins. Revoke the app in Atlassian to withdraw provider access. Do not back up or restore grants. Losing the database or rotating the sealing secret requires a fresh login.

## Back up and restore sidebar entries

Configure restricted, encrypted off-host backups before relying on shared sidebar entries. Run the following in the application container with a new, unused output path. SQLite takes a consistent snapshot while Jiro is running.

```sh
node --input-type=module <<'JS'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
const file = join(process.env.JIRO_DATA_DIR, 'views.sqlite')
const source = new DatabaseSync(file, { readOnly: true })
const target = file + '.' + Date.now() + '.snapshot'
source.prepare('VACUUM INTO ?').run(target)
source.close()
const copy = new DatabaseSync(target, { readOnly: true })
if (copy.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok') throw Error('Invalid snapshot')
console.log(target, copy.prepare('SELECT count(*) AS definitions FROM views').get())
copy.close()
JS
```

Transfer the verified snapshot to the backup store. Remove the staging copy after verification. Rehearse a restore on an isolated instance with an empty directory. Place the verified copy there as `views.sqlite` with the same restricted ownership. Start Jiro with the matching site and test access with two accounts. For recovery, stop the app, retain the previous directory securely for rollback and switch to the restored directory. Sign in again. Roll back the feature by removing the overlay and restarting, keeping the team database for recovery.

Run `bun run build` and `node tests/oauth.mjs` to exercise the built handler against a simulated provider, including a SQLite snapshot and readback.
