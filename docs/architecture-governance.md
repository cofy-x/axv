# Architecture governance

The starting revision is `84820f20`. The [component graph and state ownership map](architecture.md) locate the service boundaries. The [API implementation map](api/README.md#find-the-implementation) locates the transport adapters. This file tracks decisions, evidence and outstanding work for the refactoring branch.

## Audit inventory

| Area | Owner and dependency direction | What to verify when changing it |
| --- | --- | --- |
| UI and design | Dashboard composition registers features. Features consume Nextstep's public package, controls, geometry and tokens. | Workspace focus, mounted-window identity, pointer and keyboard behavior must agree with the saved layout and the [desktop contract](desktop.md). |
| Domain and API | The desktop service composes managers. The private compute host owns VM operations, the guest owns execution, and the browser observes receipts through domain clients. | Preserve target identity, HTTP headers, escaped IDs, cancellation and acceptance semantics. Host, VM and guest lifetimes are separate in the [ownership graph](architecture.md). |
| State and observation | Desktop layout belongs to Nextstep. The dashboard saves it against a captured client/database. Feature stores own subscriptions and mutation outcomes. Shared polling owns serial reads and stale-read suppression. | Test restore, stale identities, overlapping refreshes and last-successful values. See [shared infrastructure](architecture.md#shared-infrastructure). |
| Persistence and caching | Desktop, extension, compute, preparation and review stores own their data. The migration runner owns atomic application of their SQL. Artifact downloads use a separate content cache. | Keep existing application IDs, schema fingerprints, seeded identities and recovery behavior. See [storage](storage.md). |
| Configuration and errors | CLI parsing feeds profile/configuration and launch snapshots. Go domain errors are translated at each transport boundary. The browser HTTP client interprets the public error envelope. | Distinguish expired authorization, stale bindings and uncertain operation outcomes. Follow [startup](startup.md) and [API contracts](api/README.md). |
| Logs and authentication | Platform diagnostics emits sanitized events. Profile logs own rotation. HTTP access checks consume authority from local, Tailscale or Cloudflare transports. | Keep producer data, sink ownership, listener authority and connection leases scoped to their existing owners. See [shared infrastructure](architecture.md#shared-infrastructure). |
| Directory and utility boundaries | Go internal packages and leaf platform packages support service composition. Browser features import shared domains and infrastructure. | Type checking and architecture fixtures cover dependency direction, peer feature imports, shared-domain cycles and the generic shell. See [architecture checks](../scripts/ci/check-architecture.test.mjs). |
| Verification and release | Make and package scripts invoke the build, isolated Go/Vitest/Playwright runners, smoke and release checks. CI selects jobs and shards. | Preserve executable receipts, test isolation, coverage by browser/device and dependency-free CI change classification. See [development](development.md) and [releasing](releasing.md). |

## Decisions and verification

| Batch | Decision and alternative | Evidence |
| --- | --- | --- |
| Browser matrix | Both the dependency-free CI classifier and Playwright consume one typed project list. The matrix supplies both parts of each shard coordinate. This removes the CI project copy, the second copy of common high-density test matches and the regex that compared source text with workflow denominators. | All 2,166 listed tests in 57 files matched the baseline byte for byte. The isolated classifier produced four Chromium jobs for PR coverage and 24 for the full matrix. Classifier and architecture fixtures passed. |
| Workspace focus | Restore and live transitions share workspace membership, order repair and visible-focus selection in the layout model. The existing v2 format represents an explicit desktop selection with null. Switching and live reconciliation can recover focus independently. | Model fixtures cover explicit and missing focus, sticky and minimized windows and mounted window identity. Independent differential review compared 4,000 persisted layouts and 12,001 switches with the baseline. |
| Compute browser binding | Domain clients construct requests from captured host identity. A single encoder supplies host and optional generation headers, including generation zero. Cloudflare publishing uses the environment, project list and binding clients. Intercepting all fetches would obscure which operations require identity. | Wire-level tests exercise current inventories, omitted generation, generation zero, path escaping and deadline expiry. All 662 dashboard tests passed. |

## Optimization queue

| Candidate | Evidence and disposition |
| --- | --- |
| Compute preview forwarding | The local preview and Cloudflare publishing proxies each form the private host request. Review both normal and upgrade requests, local credentials and per-adapter response policy before consolidating. |
| Host and VM Codex sessions | The domain clients spell the same session/run operation paths. Compare tagging, timeouts, exact-run lookups and host/guest capabilities before choosing the interface. |
| Shell activation | Mouse, keyboard and menu paths dispatch desktop icons. Trace app shortcuts, resources, unavailable apps and host callbacks. Compare the shell's viewport decision with its geometry owner. |
| Extension schema | Desktop and standalone stores both create extension tables and a private identity. Reconcile DDL ownership only with an independent check against each historical catalog and seed behavior. |
| Transactions | Repeated single-writer transaction callbacks exist across stores. Inspect locking order, read-only transactions, error precedence and rollback before deciding whether to share the executor. |
| Product decisions | Future VM providers, supervision, cross-device recovery and installed-browser acceptance remain with their [product owner](product.md#decisions-still-open). |
