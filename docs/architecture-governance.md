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

## Dependencies inside the workstation

```mermaid
flowchart LR
    Composition[Dashboard app] --> Features[Feature views and commands]
    Features --> Shell[Nextstep public package]
    Features --> Domains[Browser domain clients and stores]
    Domains --> HTTP[Browser HTTP and polling primitives]
    CLI[Cache CLI] --> VMArtifacts[VM artifact catalog]
    CLI --> AgentArtifacts[Codex Linux archive]
    VMArtifacts --> Cache[Artifact cache and mirror policy]
    AgentArtifacts --> Cache
    Local[Local preview manager] --> Client[Verified compute host client]
    Published[Publication manager] --> Client
    HostTerm[Host terminal and Codex] --> Size[Terminal dimensions]
    GuestTerm[Guest terminal] --> Size
    Wire[WebSocket PTY frames] --> Size
```

The [service graph](architecture.md#ownership-and-dependencies) covers processes, sockets, storage and providers. The [state map](architecture.md#state-ownership) covers durable and ephemeral state. Go's compiled package graph distinguishes the host executable from the guest executable. Both can depend on guest protocol and image contracts. The terminal size policy and the cache mirror policy are available to their callers without a service dependency.

The remaining repository inputs have separate consumers. The sample service units and host configuration feed startup. The example extension and SDK feed the sandbox catalog. Guest image recipes feed image validation and release packaging. Project recipes run inside their own project environments. The release notice manifest records bundled third-party material. See [startup](startup.md), [extensions](api/extensions.md), [image recipes](../images/guest/README.md), [project recipes](usage.md#credentials-for-project-tasks) and [releasing](releasing.md).

## Decisions and verification

| Batch | Decision and alternative | Evidence |
| --- | --- | --- |
| Browser matrix | Both the dependency-free CI classifier and Playwright consume one typed project list. The matrix supplies both parts of each shard coordinate. This removes the CI project copy, the second copy of common high-density test matches and the regex that compared source text with workflow denominators. | All 2,166 listed tests in 57 files matched the baseline byte for byte. The isolated classifier produced four Chromium jobs for PR coverage and 24 for the full matrix. Classifier and architecture fixtures passed. |
| Workspace focus | Restore and live transitions share workspace membership, order repair and visible-focus selection in the layout model. The existing v2 format represents an explicit desktop selection with null. Switching and live reconciliation can recover focus independently. | Model fixtures cover explicit and missing focus, sticky and minimized windows and mounted window identity. Independent differential review compared 4,000 persisted layouts and 12,001 switches with the baseline. |
| Compute browser binding | Domain clients construct requests from captured host identity. A single encoder supplies host and optional generation headers, including generation zero. Cloudflare publishing uses the environment, project list and binding clients. Intercepting all fetches would obscure which operations require identity. | Wire-level tests exercise current inventories, omitted generation, generation zero, path escaping and deadline expiry. All 662 dashboard tests passed. |
| Polling (`01e753d`) | The imperative task directly owns its state machine. Store subscriptions and visibility hooks supply their distinct policies. The deleted class and forwarding methods had identical operations and options. | All three constructor exceptions migrated. Lifecycle tests exercise coalescing, reentrancy, aborts, timers and late completions. The module exposes a single construction path. |
| Icon activation (`e6ffdcd`) | The icon model projects data. Pointer, keyboard and menu events use one dispatcher with host callbacks, application launching and resource parameters. | Package tests cover unavailable applications, callback precedence, resource identity and multiple selection. |
| Preview forwarding (`0da7f0a`) | The compute client owns captured-socket connections, the private preview request, binding revalidation and shutdown. Each surface owns admission, response policy and its unavailable response. | Real-socket regressions cover the original host after gateway rebinding, replacement guests, escaped paths, cookies and unavailable services. |
| Terminal dimensions (`fe78e57`) | Host and guest managers and WebSocket framing share the dimension policy. The host terminal reads its optional project path and Codex reads its database identity at their respective HTTP adapters. | Size, malformed-query, guest, terminal, Codex and framing tests passed. The published desktop SQL baseline retains its CHECK constraints. |
| Codex session transport (`eef7b36`) | One target-bound client owns eight operations. Host database checks and guest host headers, tagging and read deadlines are selected at construction. VM inventory consumers share selection and independent per-guest failure handling. | Wire tests check encoded paths, exact run IDs, methods, bodies, aborted/stale selections and data shapes. |
| Deferred views (`bbc8988`) | Menu factories belong with feature commands, and both project launchers reuse the existing deferred view owner. Views can now load without importing their own registration. | A full source walk located four value cycles through deferred views. After migration the affected views retained their dynamic importers and the production build retained two startup chunks. |
| Binding identity (`458f102`) | Eight fields define exact VM project binding equality and the observation key. A file path, read generation and draft validation each add their own semantics. | Tests change each identity field and vary property order. Legacy draft recovery still accepts the data shapes covered by its tests. |
| Codex archives (`783b334`) | Runtime package metadata belongs to the agent installer. The cache CLI dispatches reviewed public IDs to the VM and Codex catalogs. Both catalogs apply the artifact cache mirror policy. | The Go dependency graph shows the Linux agent installer no longer pulls in the compute or guest packages. Catalog and CLI tests cover digests, architecture aliases and accepted cache IDs. |
| Import constraints (`67bfc1f`) | The architecture checker reads TypeScript syntax and resolves aliases, re-exports and literal lazy imports. It checks type dependencies at layer boundaries and checks value dependencies for file-level cycles. | Fixtures cover aliases, a lazy cycle, package CSS exports, comments, string literals and type-only references. |
| Compiled boundaries (`009c9f5`) | Go's transitive import lists for the actual server, guest and two artifact packages enforce which implementation trees each may use. This also checks the effects of moving code inside a dependency. | Vitest checks the four compiled entry points. The same assertions passed under production tags for Linux and macOS arm64. |
| SQLite transactions (`53cbfa8`) | The migration runner, desktop, extension, review, compute and preparation stores share the default transaction lifecycle. Each store owns its SQL and any surrounding lease. | Tests cover success, callback errors, panic recovery and commit failure. Read-only snapshots and flows that can succeed without committing keep their explicit transactions. |
| Artifact verification (`dd6a61b`) | Build receipts, installers, release packaging and VM verification share an asynchronous file digest. Reading and measuring the same open file preserves bounded memory use. Callers choose cancellation, symlink handling and empty-file policy. | Tests compare streamed and standard digests, aborts and symlink handling. The dashboard build receipt still records bytes and SHA-256 for each asset. |
| Continuation requests (`bcdb448`) | Per-view request state owns request identity and reconciliation. The desktop owns confirmation and messages. Manager, terminal and Welcome use the same continuation action. | Tests cover pre-launch rejection, uncertain outcomes, reuse of the original request and refusal to confirm a response for a different conversation. |
| Extension identity (`796d444`) | Both store formats seed and validate their UUID through the same package within their own migration transaction. | New and existing databases, malformed identities and a custom desktop catalog are covered. The published migration SQL and application IDs are preserved. |
| Browser terminals (`c563809`) | The terminal subsystem owns initial size, host input normalization, resize framing and shared socket types. Each adapter still owns authentication, reconnect and teardown. | Terminal, Codex, guest and emulator fixtures check floor, clamp and nonfinite inputs against each caller's existing contract. |
| Compact geometry (`05d9fd1`) | Desktop resize behavior and overlay placement consult the same mobile width policy. The short-window and coarse-pointer policies have their own uses. | Geometry and viewport tests cover the 600-pixel boundary and compact layout behavior. |
| Window command menus (`bb8fa76`) | Codex, Machines and Terminal use the registry's menu adapter for availability and dispatch. Features own item labels, order, IDs and action-specific error reporting. | Command and menu fixtures cover captured machine identity, live window handlers, terminal item shape and Codex error dialogs. All 677 dashboard tests passed. |
| Profile configuration (`8c0fdb7`) | Profile reads and updates use the same bounded file loader. Compute and Remote preserve their second read. Each public reader still interprets missing, malformed and oversized inputs according to its contract. | Fixtures cover exactly 1 MiB and one byte over in five paths. A FIFO test replaces the file between Remote's reads. Read-only close errors now reach callers. |
| Autostart discovery (`46766db`) | Daemon and Doctor share service location, per-profile naming and Linux linger inspection. The native systemd supervisor uses the same user directory. Daemon and Doctor keep their different probe timing. | For a new home under a symlink, unit identity is resolved after creating the profile. Enable, status and disable now agree. The lifecycle test failed on the previous order and passed eight times after the fix. Existing unit names for materialized profiles are preserved. |
| Browser coverage and fixtures (`fa6fc95`, `d10f5f6`) | Removed the coverage pattern for a deleted suite and six unused copies of GitHub Review locators. Each explicit browser test pattern must match a current spec. | The new check failed on the stale pattern. Full Playwright discovery remained byte-identical to the starting revision. |
| Generic desktop IDs (`f944aac`) | The checker parses app ID declarations, comparisons and the first argument of four desktop application methods. Features can add new IDs without adding them to this position-based rule. The shell may still offer generic icon names. | Regression fixtures exercise current product names, an unknown future application name, JSX, icon names and comments. |
| Release versions (`03896c1`) | Native packaging and provenance verification use one strict release-version grammar. The packager checks version alignment against its checkout. Provenance verifies the selected source and published targets. Development build descriptions use a different format. | Differential checks matched the old syntax decisions and diagnostics on 12,647 inputs. The six release suites passed 84 tests. |
| Release inputs (`a89bfde`) | Both regular-file readers open with nonblocking flags before inspecting the descriptor. The dashboard measurement manifest and CI classifier include the shared file policy. | A regression test passes an idle FIFO to both readers. Each rejects it without a writer. |
| Architecture coverage (`352a044`) | Vite root-relative imports participate in the browser dependency graph. The script size check includes TypeScript. | Fixtures exercise cross-feature CSS imports, a TypeScript cycle through a root-relative import, and an oversized TypeScript script. |
| Profile round trips (`8aea2b2`) | Preparation reads the raw compute section through the bounded profile reader and keeps its existing fingerprint. Five profile updates check the encoded size before atomically replacing the file. | Each writer preserves unknown fields and can reopen its own 1 MiB output. An update one byte over the limit preserves the original bytes. |

## Optimization queue

| Candidate | Evidence and disposition |
| --- | --- |
| Extension schema | AXV7 and AXE2 are independently published migration histories. Both initial catalogs define the extension tables. On shared open, the extension store compares the SQLite catalog with a pristine standalone catalog. Keep the frozen migrations and this compatibility check. See [extension storage](storage.md#installed-application-storage). |
| Authorization and observation | Local listeners, guest requests and published previews have distinct principals and lifetimes. Transport access decisions belong to their adapters. The diagnostics package sanitizes shared role events. Profile logs own retention, and notification producers own their durable journals. See [shared infrastructure](architecture.md#shared-infrastructure). |
| Retry policy | Web Push accepts a date or a delay in seconds. Pocket Alert interprets positive seconds and applies its provider-specific fallback. Their adapters retain the response policies. Unknown Codex launch outcomes use a request ID for reconciliation. See [notifications](api/notifications.md) and [Codex](codex.md). |
| Historical autostart files | An earlier enable attempt for a new profile below a symlink could leave a service file under the lexical path hash. Future enables use the canonical profile hash. Automatic discovery and deletion of existing orphan files would need a separate recovery policy. |
| Product decisions | Additional VM providers, automatic supervision, recovery after VM replacement and cross-device reconnection need product decisions. Their scope and ownership are recorded in the [product backlog](product.md#decisions-still-open). |

## Integration verification (PR #191 baseline)

The snapshot below records the Linux verification pass for the PR #191 architecture governance migration (from `84820f20`) against the pinned Node and Go toolchains, rather than live repository counts. The four [repository checks](../AGENTS.md#verify-and-finish) passed, removing a net 231 lines from implementation and check scripts when test files, E2E fixtures and documentation are counted separately.

| Gate | Result |
| --- | --- |
| Static checks | Formatting, documentation links, both TypeScript configurations, ESLint and Go vet passed. The architecture checker reported zero violations. |
| Vitest | 1,068 passed across 142 files. Two macOS-only cases and the opt-in production install case were skipped on the default run. The separate production install run passed all 13 cases in its file. |
| Go | The complete repository test runner passed, including both standalone VM probe suites. Focused Linux race runs passed for profile, extension and desktop storage, transactions, user services, daemon and Doctor. |
| Dependency audits | The locked JavaScript dependency audit reported no blocking advisories. The pinned Go vulnerability scanner reported no vulnerabilities for the production build tags. |
| Production | The dashboard build, embedded Linux build, production smoke and isolated production install passed. The production application cross-compiled for macOS arm64. Native macOS, live provider accounts and hardware-backed VM acceptance were outside this run. |
| Browser coverage | Playwright discovered 2,166 cases in 57 files before and after migration. The final production build passed all 24 CI shards. Discovery includes project-specific skips for device, browser and test fixture capability. |

| Playwright project    | Passed | Skipped | Failed |
| --------------------- | -----: | ------: | -----: |
| Chromium              |    396 |       5 |      0 |
| Firefox               |    393 |       8 |      0 |
| WebKit                |    387 |      14 |      0 |
| Chromium high density |    317 |       0 |      0 |
| Chromium touch        |    314 |       9 |      0 |
| WebKit touch          |    313 |      10 |      0 |
| Total                 |  2,120 |      46 |      0 |

The identified migrations are complete. The queue above retains the compatibility contracts and product decisions that govern future work.
