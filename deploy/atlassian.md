# Optional Atlassian sign-in and team views

Use one Jira Cloud site per Jiro instance. Token sign-in remains available. Only OAuth sessions can list or publish team views. Existing installs require no changes.

## Prepare a test instance

1. Set up a separate HTTPS origin, a dedicated data directory and a sandbox site with synthetic issues. Restrict `JIRO_HOSTS` to that site's hostname. Use an existing stable, randomly generated `JIRO_SECRET` of at least 32 characters. Keep production credentials and data out of this deployment.
2. Register an internal [OAuth 2.0 authorization code app](https://developer.atlassian.com/cloud/jira/platform/oauth-2-3lo-apps/). Use the exact callback `https://<app-host>/api/oauth/callback`. Set `ORIGIN` to the same origin without a trailing slash. Atlassian defaults to owner-only access. Before testing with a second account, review the audience and enable sharing under **Distribution**. Restrict access to the test instance separately. Redact callback queries, authorization headers and cookies from access logs.
3. Enable the APIs below in Atlassian's developer console. Check each scope against the [requested list](../src/lib/server/oauth.ts). Confirm the console supports the granular user preference scopes before testing. Keep secrets in the deployment environment.
4. Set `JIRO_OAUTH_SITE` to the exact HTTPS site origin ending in `.atlassian.net`. Supply `JIRO_OAUTH_CLIENT_ID` and `JIRO_OAUTH_CLIENT_SECRET`. Set `JIRO_DATA_PATH` to an existing absolute path outside the checkout, writable only by the container's node user (UID 1000, directory mode 0700). Apply [the overlay](compose.oauth.yaml) after the [production file](../compose.production.yaml). Without Compose, set `JIRO_DATA_DIR` to the writable directory in the container. Use a single application process with a persistent local filesystem. Do not mount the directory in any web server.
5. Check that `GET /api/oauth` returns the intended site, then choose **Continue with Atlassian**. A null site disables the button. Confirm the login works in the installed app as well as a browser. The callback must return to the same browser profile. Access to an additional site in Atlassian must never change the selected site.

| Purpose | Requested access |
| --- | --- |
| Identity, issues, filters and files | `read:jira-user`, `read:jira-work`, `write:jira-work` |
| [Personal preferences](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-myself/) including multipart cleanup | `read:user-configuration:jira`, `write:user-configuration:jira`, `delete:user-configuration:jira` |
| [Boards and sprints](https://developer.atlassian.com/cloud/jira/software/scopes-for-oauth-2-3LO-and-forge-apps/) | `read:project:jira`, `read:issue-details:jira`, `read:board-scope:jira-software`, `read:board-scope.admin:jira-software`, `write:board-scope:jira-software`, `read:sprint:jira-software`, `write:sprint:jira-software`, `write:issue:jira-software` |
| [Service requests](https://developer.atlassian.com/cloud/jira/service-desk/scopes-for-oauth-2-3LO-and-forge-apps/) | `read:servicedesk-request`, `write:servicedesk-request` |
| Rotating refresh tokens | `offline_access` |

Jira permissions and product access still apply. Verify actual create, edit, attachment, thread, preference, board and service request operations in the sandbox before expanding access. Some Jira endpoints may be unavailable to OAuth apps. App scopes do not establish feature parity. No consent for other products is requested.

## Check the permission boundary

As the owner of an existing shared Jira filter, open the view's menu and select **Team view…**. Pick a symbol and add the view. A second authorized user should see it under **Views** after Sync, independently of favorites. Check that a private filter is refused, another user cannot edit the symbol, stale edits are rejected, and removing Jira access removes it from the team catalog on Sync. Jira controls which issues each user can query. As with other issues, previously cached offline data can remain in the browser until sign-out.

`views.sqlite` stores only the Jira cloud ID, filter ID, icon name and a revision. The catalog checks [Jira filter visibility](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-filters/) in the current user's session. Removing a team view leaves the original Jira filter and personal stars intact.

`grants.sqlite` holds encrypted OAuth grants. The httpOnly session cookie carries an opaque handle. Sign-out deletes the matching grant. Sessions expire after 30 days, unfinished logins after ten minutes. Expired records are purged during subsequent logins. Revoke the app in Atlassian to withdraw provider access. Do not back up or restore grants. Losing the database or rotating the sealing secret requires a fresh login.

## Back up and restore team definitions

Configure restricted, encrypted off-host backups before relying on team views. Run the following in the application container with a new, unused output path. SQLite takes a consistent snapshot while Jiro is running.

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
