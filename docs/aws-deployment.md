# Deploying on AWS: the WorkEasy360 platform (OPS-03)

Production runs on the WorkEasy360 platform: the shared host `shared-1` in Mumbai (`ap-south-1`), which runs every WorkEasy360 product, each as its own Docker Compose project. This app is the product **`form-builder`** (Compose project `we-form-builder`). The host, its roles and the product manifest belong to the infrastructure repository, [WorkEasy360/workeasy360-infrastructure](https://github.com/WorkEasy360/workeasy360-infrastructure) (Terraform).

```
Browsers ── Cloudflare ── Cloudflare Tunnel ──> gateway (Caddy) on shared-1
                                                 forms.workeasy360.com
                                                 ├─ /f/*, /public/*, /_respondent/* ─> respondent :3001 ─┐
                                                 └─ everything else                 ─> console :3000    ┴─> api :4000 ─> postgres (own container)
                                                 forms-admin.workeasy360.com (former) ─> console: 308 to forms.workeasy360.com
                                                                                                         worker ─> shared ClamAV, SMTP, webhooks
Browsers ── presigned HTTPS ──> S3, ap-southeast-1: uploads, files, exports, deletion ledger

GitHub push to main → CI passes → "Deploy" workflow (.github/workflows/deploy.yml):
  build (OIDC role we360-form-builder-ci-push) → ECR workeasy360/form-builder/app:<sha>-amd64
  deploy (environment "production", OIDC role we360-form-builder-deploy)
    → Systems Manager document WE360-Deploy-form-builder on the host tagged we360:host=shared-1
    → deploy-project.sh → check https://forms-admin.workeasy360.com/healthz and https://forms.workeasy360.com/healthz
```

**One hostname.** People create forms in the console at `https://forms.workeasy360.com` and fill them in at `https://forms.workeasy360.com/f/<form>`. The gateway routes by path; the respondent app serves its own assets under `/_respondent/` (`assetPrefix`) so the console keeps `/_next/`. The two apps still use separate session cookies (`__Host-we_session`, `__Host-we_respondent`). Sharing one origin was the owner's decision on 2026-12-04, against docs/06's separate-origins recommendation: form pages, which show author content and may be embedded anywhere, now share an origin with the signed-in console. `CONSOLE_LEGACY_HOSTS=forms-admin.workeasy360.com` makes the console redirect the former address (path and query kept, `/healthz` excepted), so links already sent keep working.

The host has no open ports and no SSH: traffic arrives through the tunnel, administration goes through AWS Systems Manager. GitHub holds no AWS keys and no app settings.

## What a deploy does

The workflow runs the platform's `deploy-project.sh` with the image **by digest** (`…/workeasy360/form-builder/app@sha256:…`). On the host it:

1. Checks the manifest and that the image belongs to this product's ECR repository; pulls it.
2. Renders a release under `/srv/workeasy360/projects/form-builder/releases/<UTC>-<sha12>/` and the settings files `secrets/app.env` and `secrets/db.env` from Parameter Store.
3. Backs up the database to S3, then runs the `migrate` service (`db deploy`).
4. Recreates `api`, `worker`, `console` and `respondent`, and health-checks every routed hostname through the gateway.
5. If a check fails, restores the previous release. Exit codes: 2 migration failed (nothing changed), 3 rolled back, 4 rollback failed.

The job prints the host's output. Every release is logged in `/var/log/we360/deployments.jsonl`.

Migrations are forward-only and must keep the previous release working (expand, then contract in a later release), because a rollback restores the previous images but not the database.

## Settings

All settings live in Parameter Store under `/we360/prod/form-builder/app/` (app) and `/we360/prod/form-builder/db/` (the database container). Every deploy and rollback rewrites the files on the host from there, so **edits made on the host are lost**. To change a setting: change the parameter, then redeploy (Actions → Deploy → Run workflow on `main`). Every parameter under the path is used. `CONSOLE_PUBLIC_URL`, `RESPONDENT_PUBLIC_URL`, `CONSOLE_DOMAIN` and `FORMS_DOMAIN` must match the hostnames above.

The API and worker reach S3 through the runtime role `we360-prod-form-builder-runtime`: read/write on the quarantine, files and exports buckets, write-only on the ledger bucket.

## Rollback

A failed deploy rolls back by itself. To go back by hand, an operator with Systems Manager access first runs, on `shared-1`:

```sh
sudo /srv/workeasy360/platform/scripts/rollback-project.sh --project form-builder --list   # check first
```

then the document `WE360-Rollback-form-builder`. It returns to the newest release before the current one, which may itself be a failed release, so check the list first. Redeploying an older commit with the workflow is the other way back.

## Checking it

On the host (Session Manager):

```sh
sudo /srv/workeasy360/platform/scripts/verify-deployment.sh --project form-builder --public
cat /srv/workeasy360/projects/form-builder/current/images.env      # the running digest
grep '"form-builder"' /var/log/we360/deployments.jsonl | tail
docker logs --since 1h we-form-builder-api-1
```

## Data and backups

| Data | Where | Protection |
|---|---|---|
| Database `workeasy_forms` | PostgreSQL 18 container in `we-form-builder` | Platform backups to S3 (daily, 14 days) and one before every deploy |
| Files, exports, quarantine | S3 buckets `workeasy-forms-993191529937-*` in ap-southeast-1 | S3 versioning |
| Deletion ledger | S3 bucket `workeasy-forms-993191529937-ledger` | Versioned; the app can write but not read it |

Restoring uses the platform's `backup-project.sh` and `restore-project.sh` (infrastructure team). After restoring an older database, replay the deletion ledger so nothing deleted after the restore point comes back (`ledger-replay`, see [backup-and-restore.md](backup-and-restore.md)).

## One-time GitHub setup (repository admin)

- **Settings → Environments → `production`**: deployment branches **`main` only**. The deploy role trusts only tokens for this environment.
- The repository uses immutable OIDC subjects (`repo:WorkEasy360@330422517/workeasy-ai-form-builder@1419428174:…`); the roles `we360-form-builder-ci-push` and `we360-form-builder-deploy` must trust that form (set in the infrastructure repository).
- No secrets or variables are needed.
