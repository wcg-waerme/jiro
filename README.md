# Jiro

This is a fork of [freethinkel/jiro](https://github.com/freethinkel/jiro), adapted for our internal workflows. We want one place to follow a goal into a project, work through its Jira issues and read the related documentation without losing the thread. [Linear](https://linear.app/) inspires the keyboard navigation, direct editing and consistent interactions across views.

## What works today

Jiro is a local-first Jira client for the web. It connects to Jira Cloud with an email address and API token, or Jira Server / Data Center with a personal access token. You can install it as a web app. On touch screens with enough room, the current list stays beside the open issue. Narrower screens give the issue the full width.

## Where this fork is headed

- Connect Atlassian Goals and Atlassian Projects to the work in Jira. Bring Confluence pages into that context, then explore Assets where an object helps explain the work.
- Keep Atlassian as the source of truth for content, identities and permissions. Evaluate OAuth and the scopes available to each product before extending sign-in.
- Give teams common views while keeping personal preferences private. If Jiro needs to store shared view definitions, each person should see results under their own permissions. Durable storage needs backups and a tested restore path.

These are design goals. The other product integrations, OAuth sign-in and shared server-side views are still planned.

## How it works

- **State.** The app's logic is in nanostores (each feature's `model/` under `src/lib/modules/`) with no Svelte in it, and components read the stores as `$issues`, `$me` and so on.
- **Local-first.** Issues and view results live in SQLite in the browser (OPFS). A page renders from it at once, and Jira syncs in the background: when the app loads, when you open a view or an issue, when you return to the tab, and every minute.
- **Delta sync.** A view's sync first asks Jira only for keys and `updated` times, then fetches in full just the issues that changed. A quiet sync is one small request.
- **Optimistic writes.** A status change, comment, title or property edit shows at once. If Jira refuses it, the change is rolled back and a toast explains why. A status Jira won't set until its transition's screen is filled (Done wants a resolution) asks for those fields in a small form and makes the move again.
- **Offline.** The service worker caches the app shell, so the app opens with no network and shows the cache. A change made with no Jira to reach is queued in that database (the header shows how many are unsent) and sent in order when Jira answers again; one Jira then refuses is dropped with a message. Jira saying "not now" counts as no answer (its rate limit, after which nothing is asked of it until the time it names; a 503 or 504), and a lost session keeps the queue for the next sign-in.
- **Releases.** One row of the sidebar opens the page of the versions of the projects your issues are in: the ones to come by date (red once it has passed), then the last five out, each with how much of it is done. A release opens as a view of the issues it is the fix version of, everyone's.
- **Backend.** One SvelteKit endpoint, `/api/jira/*`, forwards to `<site>/rest/*` with the session's credentials. Browsers can't call Jira directly because Jira doesn't allow CORS. The credentials are kept in an httpOnly, same-site cookie (sealed when `JIRO_SECRET` is set), and pass through the server on every request. The server calls any https host outside its own network (loopback, private and link-local addresses are refused, redirects checked hop by hop), so the proxy can't be pointed at the network it runs in; `JIRO_HOSTS=*.atlassian.net,jira.acme.com` narrows it to a list, which then may name a host inside it; a file it passes on that could run as a page (HTML, SVG) is sandboxed. With `JIRO_READONLY=1` (in `.env`, for developing against a real Jira) it refuses everything but reads and searches.
- **Rank.** On a board whose JQL is `ORDER BY Rank` (Jira's boards are), a card dragged above or below another of its column stays there and Jira ranks it; offline, the move waits in the queue. With a mouse only, and with no ⌘Z: drag it back.
- **Start date and Reviewer.** Found by Jira's English names for them. Where the site calls them otherwise, ⌘K → "Start date field…" or "Reviewer field…" names the field (kept in this browser, per site); the cached issues are then fetched again.
- **Fields.** An opened issue loads all its fields. Which show is decided per project and issue type, with no list of names: only fields on Jira's edit screen (`editmeta`), and of those the ones the last 60 days' issues fill (a 200-issue sample, kept as counts, re-learned hourly). A value every issue shares hides under More; an empty field most issues at the same stage fill shows empty. A field's value is its editor, picked by its schema: choices, people, labels, a date, a number or text. See `src/lib/shared/jira/fields.ts`.
- **Files.** Paste, drop or pick files in a Jira Cloud description or comment. Uploads attach to the issue immediately. When Jira returns a media ID, the editor also shows the file inline. Removing it from the text leaves the attachment on the issue.
- **Drafts.** The browser keeps unsent comments by site, user and issue. Signing out clears that account's drafts. Drafts from older versions without an identifiable owner remain in local storage and are never assigned automatically.
- **Comment retries.** Each new Jira Cloud comment carries a random submission ID as a comment property. After a lost response Jiro checks for that ID before resending. If confirmation is unavailable, the comment stays queued.
- **Planning.** Switch a Scrum board to List for the backlog and upcoming sprints. To move issues without dragging, use the issue menu or the marked issues toolbar. Completing a sprint requires the visible open issues to match a fresh Jira query.

## Keys

⌘K palette (issues from the cache, then Jira's text search; views; actions) · J/K or ↓/↑ move · X toggles the mark on the current row · ⇧-click marks a range · ⌘/Ctrl-click toggles one item · Enter opens · Space quick look · Esc back · S status · A assignee · P priority · L labels · C new issue · ⌘. copy link · O open in Jira · G L / G B (or 1 / 2) list or board · / search. In the palette: Copy diagnostics and Report a problem (the build, the kind of Jira, the last errors; nothing of Jira's data)

## Develop

```sh
bun install
bun run dev      # http://localhost:5173
bun test         # the logic, with a fake fetch: sync, writes and their rollback, the offline queue, fields, ADF
bun run test:e2e # the app in Chromium (Playwright) against a fake Jira, tests/e2e/jira.ts; it never reaches a real one
bun run check    # types
bun run build
```

The first e2e run needs the browser: `bunx playwright install chromium`. It starts its own dev server on port 5198; Vite allows one dev server per project, so with yours already running point the run at it: `E2E_PORT=5173 bun run test:e2e`.

## Deploy

The fork's [release workflow](.github/workflows/release.yml) checks a push to `main` by building the [production image](deploy/Dockerfile) and smoke-testing it. A successful run advances `production` to the checked revision. The deployment service must track that branch and roll out the new image. Check the revision served by the running app separately.

[Production Compose](compose.production.yaml) expects `ORIGIN`, `JIRO_HOSTS`, a stable `JIRO_SECRET` and an existing external `GATEWAY_NETWORK`. Supply these through the deployment environment. The Jira site must be reachable from the application server.

## Known limits

- A view loads up to 5,000 issues initially. Scrolling to the end of a long list loads more.
- On Server/DC, descriptions and comments render a common subset of wiki markup (`src/lib/shared/jira/wiki.ts`); panels, colours, images and macros show as text.
- Creating an issue and uploading a file require a connection to Jira. Attach files once the issue exists.
- Some rich content, including smart cards and formatted image captions, is preserved for editing in Jira.
- The new issue form sets the create screen's required fields only when they are choices, dates, numbers or text.
- On Server/DC the description is read-only wiki markup, and pasted files are not attached.
