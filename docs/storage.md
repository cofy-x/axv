# Storage and browser recovery

Owns AXV store baselines, migration safety, host project root confinement, and browser recovery identity.

## AXV-owned store baselines

Every store uses an explicit format marker and seeds only on initial creation. Invalid, damaged, or unknown-version stores fail closed and are never silently reset.

| Store (under `AXV_HOME`) | Format | Scope |
| --- | --- | --- |
| `data/axv.sqlite` | SQLite **AXV8** (`0x41585638`) | Database ID, preferences, browser layouts, host projects, Codex runs/metadata, installed apps metadata/grants/KV/blobs |
| `data/github-review/reviews.sqlite` | SQLite **AXR3** (`0x41585233`) | GitHub Review config, PR queue, evidence, comparisons, local candidate drafts |
| `compute/compute.sqlite` | SQLite **AXC4** (`0x41584334`) | Host ID, VMs, volumes, images, operations, VM projects, persistent tasks |
| `preparation/preparation.sqlite` | SQLite **AXP1** (`0x41585031`) | Profile-scoped VM preparation plans and jobs |
| `notifications/state.json` | JSON v**1** | Notification store UUID, adapter credentials, producer checkpoints, bounded outbox |
| `cloudflare/publications.json` | JSON v**2** | Published VM service receipts, permanently reserved cookie sites, cloud ownership markers |

Cloudflare account tokens live in private `AXV_HOME/config.json` (`0600`). Keep `cloudflare/publications.json` across maintenance so reserved cookie-site history is preserved.

## Desktop database baseline

- **Experimental baseline policy:** AXV has no stable release line yet. Consolidate breaking schema changes into the clean baseline (`0001_initial.sql`), bump the format marker (`PRAGMA application_id`) when incompatible, and note breaking store changes in release notes.
- **No silent reset:** Startup rejects incompatible or damaged stores without deleting them. Explicit reset requires stopping affected services and Codex runs first; host projects, provider conversation history, and unrelated `tmux` sessions stay outside AXV store resets.
- **Database identity binding:** Desktop requests carry `X-AXV-Database-ID` captured at bootstrap. On `409 database_changed`, the browser halts desktop-store writes while preserving open windows and unsaved drafts rather than re-bootstrapping into a replacement store.

## Migration runner

Each SQLite owner embeds its own `NNNN_*.sql` migrations and invokes `platform/sqlitemigrate`, sharing only atomic transaction execution, `PRAGMA user_version`, and format-marker verification—never tables or identities. SQL files must not manage transactions or `user_version`.

## Installed application storage

- `internal/apps` attaches to shared `axv.sqlite` via `OpenShared` (standalone format **AXA1**) with an independent persistent `app_identity` store UUID (`X-AXV-Apps-Store`).
- Startup fingerprints SQLite's `app_*` DDL against an in-memory build of embedded migrations and validates stored manifests/grants before serving.
- Unpacked bundles and binary blobs live content-addressed under `AXV_HOME/data/apps/{bundles,blobs}/` with automatic GC of unreferenced digests. Uninstalling retains KV/blob data until an explicit generation-checked data purge.

## Project root access

Registered host projects persist a canonical path and Unix device/inode root identity independently of Codex recent folders. Replacing a directory at the same path requires explicit new registration (`409 project_changed`) rather than retargeting open windows. Reads (≤ 1 MiB UTF-8) and downloads (≤ 10 MiB) confine ancestor symlinks to the root and reject final symlinks and special files.

## Browser recovery

- Browser client ID (`nextstep-browser-id` in `localStorage`) initializes via Web Lock + IndexedDB witness; missing/conflicting established IDs prompt explicit recovery. Installed browser windows follow the same rules as tabs.
- `DesktopLayout` stores presentation and resource references only—never drafts, terminals, or process state. VM file drafts live in tab `sessionStorage` bound to `(host, project, VM, boot, guestInstance, sha256)`; installed apps persist directly to server KV/blob storage.
