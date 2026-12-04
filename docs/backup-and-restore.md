# Backup, restore and deletion replay (REC-01)

Production runs on the WorkEasy360 platform ([aws-deployment.md](aws-deployment.md)); backups and restores use the platform's scripts on the host `shared-1`, run through AWS Systems Manager. Target from the product manifest: recovery point 24 hours, recovery time 4 hours, and no deleted response coming back after a restore.

## What is backed up

| What | How | Recovery point |
|---|---|---|
| Database `workeasy_forms` | `backup-project.sh` (`pg_dump -Fc`, row counts, checksums) to the platform's encrypted backup bucket in Mumbai: daily (systemd timer `we360-backup`, kept 14 days) and before every deploy | 24 hours, or the last deploy |
| Deletion ledger | Every deleted form and response, written by the worker every minute as JSON lines to the ledger bucket `workeasy-forms-993191529937-ledger` | 1 minute |
| Uploaded files, exports | S3 buckets `workeasy-forms-993191529937-files`, `-exports`, `-quarantine` (ap-southeast-1), versioned | Not restored with the database; files stay in place |

Backups land under `s3://<platform backup bucket>/<kind>/form-builder/<UTC time>/`. The host can write and read them but cannot delete them (bucket policy and Object Lock).

## Why a deletion ledger

Deleted responses are purged, but a restore brings back the database as it was at the recovery point. Anything deleted after that point would reappear, along with its answers. The ledger is written every minute outside the database, so it is always newer than any restorable point. Replaying it before the restored data serves traffic deletes those rows again (keeping their original deletion times), and the worker then purges their content as for any deletion.

Replay is idempotent and ignores entries whose tenant does not match the row, so the whole ledger can be replayed every time.

The app's role can write to the ledger bucket but not read it: download it with credentials of your own that may read it.

## Restore drill (quarterly, and after any backup change)

On `shared-1` (Session Manager):

```sh
sudo /srv/workeasy360/platform/scripts/restore-project.sh --project form-builder --latest --mode isolated --report /tmp/form-builder-drill.json
```

It restores the newest backup into a throwaway, network-isolated container and checks checksums, `pg_restore`, row counts and sequences. Production is not touched. Record the report below.

### Drill record

| Date | Where | Elapsed | Recovery point | Ledger | Result |
|---|---|---|---|---|---|
| 2026-10-17 | Local rehearsal of the former self-hosted stack (WAL archiving) | 9 s | WAL replayed to the last archived change | A form deleted after the last archived WAL segment was deleted again by replay; a second drill with that deletion inside the WAL replayed nothing | Passed |

## Real restore

1. **Pick the backup:** list `s3://<platform backup bucket>/daily/form-builder/` (and `predeploy/`), and prove it first with an isolated drill (`--from <prefix> --mode isolated`).
2. **Restore:** `restore-project.sh --project form-builder --from <prefix> --mode live --confirm-live form-builder`. It stops this product's application containers only, keeps a copy of the current data volume, restores, restarts and health-checks the product.
3. **Replay the ledger** before people use the restored data. With the ledger files downloaded to `ledger/` on the host:
   ```sh
   P=/srv/workeasy360/projects/form-builder
   IMAGE=$(sed -n 's/^app=//p' $P/current/images.env)
   cat ledger/*/*/*/*.jsonl | sort -u | docker run --rm -i --network we-form-builder-internal \
     --env-file $P/secrets/app.env "$IMAGE" \
     sh -c 'cd /app/packages/database && exec ./node_modules/.bin/tsx src/cli.ts ledger-replay'
   ```
4. **Purge:** keep the worker running until the console's background jobs are idle; the replayed deletions are then purged, including their files.
5. **Take a fresh backup:** `backup-project.sh --project form-builder --kind manual`.

Never restore another product's data with these commands: `--project` limits every step to this one.
