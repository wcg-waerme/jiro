# Offline recovery for a reporting installation

Run the tool from a matching source checkout with Node 24, outside the application process. It never contacts Jira, starts a worker or installs restored data. Rehearse with synthetic data using `node tests/privacy-recovery.mjs`.

## Check shared defaults before enabling minimization

Point `JIRO_DATA_DIR` at a protected source directory. No secret is needed for this read-only check.

```sh
node src/lib/server/privacy-checkpoint.ts check-views
```

The check counts all rows, hidden rows, incompatible defaults, incompatible hidden defaults and invalid records. Exit 2 requires review. A named facet can block an entire catalog with 422. Resolve it with the owner, including hidden layouts. Keep the original conditions until a replacement is approved. Exit 1 means the check failed, including a missing store. Check first-use history separately because databases are created lazily.

## Capture and reconcile

Use the approved encrypted off-host store, protected staging directories and separate key custody. Exclude the live data directory, especially `grants.sqlite` and every SQLite journal, WAL and SHM file. Back up only the two encrypted artifacts below. They still contain personal data. Set a **rolling 30-day** expiry in the protected backup store. Retire a base and all dependent reconciliations together. Start a fresh generation before the base expires and verify the replacement. Do not extend an old generation by copying its files. Apply erasure and correction decisions to any restored copy.

Schedule a restore **every quarter** into an isolated empty directory. Verify the newest independently recorded digest, row counts, exclusions, erasures, migration locks, overdue reviews, schedules, pending alert delivery and health before granting access. Record the date, revision, result and owner in restricted operations records. Escalate a failed rehearsal and repeat after correction. The tool does not schedule jobs, manage remote retention or modify running services.

1. Inject the original `JIRO_SECRET`, `JIRO_OAUTH_SITE` and `JIRO_OAUTH_CLIENT_ID` through the operator's secret mechanism. Supply no client secret, provider credential or command-line secret. Prepare absolute paths for new files outside the data directory.
2. Quiesce all writers, including the reporting process. Verify the source is complete for this client, including old and inactive subjects. Use `capture` for the base checkpoint. All three stores and the reporting schema must exist. The approved local inventory mode can prepare the register before outbound reporting. A backup of views and upgrade markers alone cannot restore it. If a lazy store is absent, establish first-use history independently. Never replace a missing store with an empty one by assumption. Resolve unknown ages, unfinished logins, uncertain submissions, missing coverage or incompatible layouts before retrying.
3. At the recovery cutoff, quiesce again. Use `reconcile` with that exact base and a complete, independently verified current inventory. The source may be the intact installation or an isolated reconstruction from trusted records. Verify later additions, corrections, closures, schedules, rate limits, view changes and sign-in choices. If the inventory is incomplete, keep access closed.

```sh
node src/lib/server/privacy-checkpoint.ts capture "$BASE"
node src/lib/server/privacy-checkpoint.ts reconcile "$BASE" "$DELTA"
```

Both commands read the source databases without modifying them. The tool checks integrity and detects concurrent writes during the reads. The export verifies the existing inventory binding even for an empty register. It keeps only account IDs, oldest retrieval and inactivity, review markers, report schedules and pauses, bounded alert states with pending delivery IDs, allowed view fields and permanent migration digests. It omits mailbox, routing secrets, OAuth credentials and session handles. Session contents are checked for coverage and excluded. The encrypted reconciliation references unchanged rows in the base and includes changed rows. Omitted subjects and layouts disappear. A cooldown can outlast an erased identity. A permanent OAuth-only marker in either inventory survives.

Record the reconciliation's SHA-256 digest and verified cutoff in an independent restricted record. Transfer both sealed files off-host and check both digests. Renew the reconciliation when changes occur after the cutoff. A digest authenticates the selected file against the operator's record. It cannot detect missing source records or unrecorded later changes. If a failure leaves such a gap, establish a complete current inventory before staging. Never use a digest recomputed from an unverified archive as evidence of freshness.

## Restore into isolation

Keep the service and token sign-in closed. Supply the original binding and `JIRO_RECOVERY_DIGEST` from the independent record. Use a new directory under a private parent on protected storage. The source databases are unnecessary for this step.

```sh
node src/lib/server/privacy-checkpoint.ts stage "$BASE" "$DELTA" "$NEW_DIRECTORY"
```

Staging rejects an existing target, changed binding, missing digest, substituted base or altered reconciliation. A successful exit prints counts only. The new `grants.sqlite` contains the reconciled register, schedules, review markers and latest alert states without sessions. Reconnect only the intended alert relay. A failed delivery will resume with its original key. Previously active subjects enter review tracking from the cutoff. The app creates an empty grants table at first use. Check ownership, file modes, counts, pending reports and a previously switched account before approving a directory switch. After any interruption treat partial output as unusable. Require a new sign-in and [separate release approval](privacy.md). Never recover by replacing a newer installation with the base checkpoint alone.
