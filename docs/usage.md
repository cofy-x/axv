# Using AXV

User-visible workflows across the desktop, coding agents, VMs, apps, and notifications. See [Startup](startup.md) for installation and CLI commands, and [Remote access](remote-access.md) for Tailscale and Cloudflare setup.

## Desktop

Run `axv` to start or reopen the workstation; background services survive closing the terminal.

- **Workspaces & windows:** Switch across four workspaces (`Alt+1–4`), jump to open/minimized windows via **Window Overview**, or search sessions, VMs, projects, and apps with **Quick Switcher** (`Cmd/Ctrl+K`; `Cmd+K` / `Ctrl+Shift+K` inside terminals). Folding, minimizing, and switching workspaces preserve drafts and scroll positions without moving host or VM execution.
- **Shortcuts:** `Ctrl+F6` cycles windows, `Alt+1–4` switches workspaces, `F10` opens the Workspace menu, `Shift+F10` opens a Dock tile menu.
- In **Welcome**, launch a work app, open the notification **Inbox**, or filter recent work by **Alerts**, **Codex**, **VMs**, or **Projects**. Choose **All** to clear the filter. **Preferences** groups Wallpaper, Desktop grid and clock, Remote access, and Notifications.

### Installed window and updates

Follow [browser installation](startup.md#browser-installation) to open AXV as a standalone online window. Open desktops never auto-reload during an update: use **Retry** if a lazy view fails to load, or save/export drafts (`.draft.txt` in VM Project Files) before reloading. If authorization expires or the desktop database changes, restore access or open the new database separately without losing open drafts.

## Installed applications

Open **Application Manager** from **Workspace → Applications** or **Welcome → More** (see [Apps API](api/apps.md)).

- **Install & connect (local host only):** Install the bundled Checklist example or a `.zip` bundle via **Install app**, or register a local loopback server, VM project service, or HTTPS web app via **Connect service**. From a local terminal, use `axv app init`, `axv app install`, `axv app connect`, and `axv app dev` ([CLI reference](startup.md#application-command-line)).
- **Updates & data:** Upgrading, disabling, or uninstalling suspends the active frame without discarding unsaved drafts; **Reload** reconnects explicitly. **Uninstall** retains saved KV/blob data for export or reinstall; **Delete data** is a separate irreversible action.

## Workflows

Open **Welcome → Workflows** and select a host project or open an existing folder directly. Set a goal, optional model and reasoning effort, and an iteration limit. Use **Design with AI** for project-specific prompts. **Save & preview** saves the draft and opens the diagram. Click a node to edit its prompt or request a suggestion. Use **Advanced** for custom workflows and templates. Review each stage, command, limit and approval before saving. **Start run → Authorize and start** grants one bounded execution. Closing the window leaves it active. Open **Run details** to inspect evidence, pause or respond to an approval. **Handoff** shows the next topic and prompt before a fresh context takes over. See the [Workflows guide](workflows.md) for independent checks, handoffs, recovery and version rollback.

## GitHub Review

Open **GitHub Review** on the local desktop (requires host `git`, `gh`, and Codex CLI).

- **Setup & schedule:** Connect host GitHub and Codex logins in **Settings**, add watched `owner/repository` entries with optional review rules and VM test profiles, and enable background polling (continues while the browser is closed). Direct review requests are included unless watch-only mode is enabled. Use **Review a PR** to queue a specific PR immediately.
- **Budget & local drafts:** Daily Codex review limit defaults to 10 (counted when Codex starts; reopening reviews, refreshing checks, running VM tests, and editing drafts consume no quota). Candidate comment drafts stay strictly local—AXV never auto-posts to GitHub.
- **VM verification:** Pair findings with upstream GitHub Checks and dedicated VM quick tests ([review VM recipe](../recipes/github-review/README.md)), run two-leg **Compare revisions** assertions on the diff merge base and PR head, and optionally approve reproduced assertions as reusable repository scenarios.

## Remote desktop

- **Tailscale:** Open **Tailscale**, choose **Enable**, complete **Authorize** with the workstation owner's account (with MagicDNS + HTTPS certificates enabled), and open the `.ts.net` HTTPS URL from another owner device. **Disable** immediately disconnects remote browsers while local work, Codex runs, and VMs continue.
- **Cloudflare:** Configure desktop Access locally under **Cloudflare → Setup** (max 15-minute owner JWT lifetime; sign in again on expiry without losing drafts). Publish running VM project HTTP ports under **Publishing** (**Owner** or **Public** visibility on an exclusive cookie site). Retained publications stay closed after desktop restart until explicitly **Resumed**. See [Remote access](remote-access.md).

## Work notifications

Open **Notifications** from **Workspace → Applications**. Both Pocket Alert and browser Web Push are opt-in and disabled by default; closing the browser does not stop dispatch.

- **Pocket Alert (local config):** Set optional Application/Device IDs, write-only API token, reachable AXV return-link origin, and event types, then save and **Test**.
- **Return links:** Clicking a notification opens read-only inspection of the recorded Codex run, workflow event or VM task attempt after normal workstation authentication—never approving requests, cancelling tasks, or discarding dirty editors.

### Browser push notifications

In **Notifications → This browser** on a stable HTTPS origin (iPhone/iPad require an installed Home Screen app), review the push contact, choose event types, and click **Subscribe**. Browser permission, browser subscription, and server delivery are separate toggles (**Disable server delivery** vs **Unsubscribe this browser**). Alerts carry encrypted opaque IDs only, so push can arrive while Tailscale is disconnected while opening the linked work still requires authenticated access.

## Project Files

Browse registered **Host** directories (read-only + download up to 10 MiB) or **VM** projects on retained volumes (read/edit + Guest Terminal + Tasks + Previews + Backups + GitHub).

- **Host projects:** Register an absolute directory (tracked by filesystem identity; a replaced directory requires new registration).
- **VM projects & editing:** Open an existing retained-volume directory or use **Create Project / Clone Repository** to initialize via a persistent task. VM files start read-only; choose **Edit** and **Save** (`Ctrl/Cmd+S`) against the reviewed SHA-256 and VM binding. Clean files auto-update on external VM changes; dirty files warn on conflict and keep tab-local recovery drafts across reloads.
- Use **Files**, **Terminal**, and **Codex** to return to open windows for the same VM and starting directory. A shell keeps its working directory and input even if you run `cd`. For a separate session, choose **New Terminal** or **New Codex Session** from the Project Files menu.
- **Previews & Backups:** **Previews** exposes a running VM HTTP port on a fresh local-only `.localhost` origin (ephemeral across desktop restarts). **Backups** copies a stopped VM's retained volume offline, restores into a new volume, and binds a separate project ID after verifying root and Git/worktree metadata.
- **Tasks:** Submit persistent shell commands (`/bin/sh -lc`) with explicit CPU/memory/process/timeout/log limits. Accepted tasks outlive browser close and desktop restart; **Cancel** stops only the displayed attempt, **Retry** creates a new attempt after a final status (never while `unknown`), and **Recover Submission** checks the original receipt after a lost response.

### GitHub project review

In a VM project's **GitHub** tab (requires `project-github` capability), inspect read-only Git metadata, working-tree changes, unified diffs, branches, and worktrees, explicitly associate a GitHub repository, inspect exact-SHA PR checks on demand, and jump directly into **GitHub Review**.

Configure a dedicated guest `gh` profile in Guest Terminal (`~/.local/bin/gh`):

```sh
umask 077
mkdir -p "$HOME/.config/axv/github"
chmod 700 "$HOME/.config/axv/github"
GH_CONFIG_DIR="$HOME/.config/axv/github" "$HOME/.local/bin/gh" auth login --hostname github.com --git-protocol https --web --insecure-storage
chmod 600 "$HOME/.config/axv/github/hosts.yml"
```

### Credentials for project tasks

Project tasks persist submitted commands and logs without a secret-injection field:

- Never put tokens, passwords, or `export SECRET=...` in task commands; avoid `set -x` and env dumps.
- Store credentials on the **VM root disk** (`0700` dir, `0600` files, outside retained project volumes and Git repos) so secrets stay out of [project backups](startup.md#vm-project-backups), and invoke an absolute-path guest wrapper that reads them at runtime.
- All processes inside a VM share the guest `axv` trust domain—use separate VMs for distinct trust domains.
- Optional dev recipes: [Resend email](../recipes/resend/README.md), [Upstash Redis](../recipes/upstash/README.md).

### Private repository authentication

Cloning private repositories runs noninteractively as guest user `axv` independently of host Git credentials:

- **GitHub HTTPS:** Install official `gh` at `/home/axv/.local/bin/gh` (root disk, never on the project volume) and run `gh auth login --hostname github.com --git-protocol https --web && gh auth setup-git --hostname github.com` in Guest Terminal, keeping `/home/axv/.config/gh/hosts.yml` mode `0600`.
- **SSH:** Place a dedicated guest-owned key and verified `known_hosts` under `/home/axv/.ssh` (`0700`/`0600`, `IdentitiesOnly yes`, passphrase-free for noninteractive guest runs; host SSH-agent forwarding is disabled).
- On a failed clone, inspect the preserved partial directory, fix guest auth, and start a fresh clone in an unused path.

## Virtual Machines

Manage VMs on the deployment machine ([VM platform](vm-platform.md)).

- **Connect & prepare:** Use **VM Host** to prepare Lima on macOS or connect/upgrade `axv-host.service` on Linux ([Linux setup](startup.md#linux-privilege-boundary)). Disconnecting an external host detaches this desktop without stopping VMs.
- **Create & manage:** Choose **New VM** (**Development** retains project volumes on delete; **Task** expires by TTL with disposable storage by default), optional **After creation** handoff, and resource limits. Deleting a VM removes only its root disk; retained volumes survive under **Volumes**.
- **Images & Guest Terminal:** On Lima, install official AXV Guest releases under **Images → Add Image → Official AXV Guest**. **Open Terminal** resumes or starts a detachable Bash shell (closing detaches; **More → End Session** terminates its process group). Use [`axv vm ssh`](startup.md#ssh-file-transfer-and-forwarding) for OpenSSH/SFTP/port forwarding.

## Host terminal

**Terminal** opens an ephemeral host shell in home (or a Codex run's working directory). Closing, disconnecting, or stopping AXV ends the shell. **Paste** uses the browser clipboard when allowed or opens an editable fallback dialog bound to the current connection.

## Codex

Run persistent Codex sessions via `tmux` on the host or directly inside enhanced VMs ([Codex architecture](codex.md)).

- **Host sessions:** Sign in and trust projects in Host Terminal first; check **Sessions → Environment** for readiness. Start in the default workspace or pick a folder with **New in Folder**.
- **In-VM sessions:** Choose **New in VM** to launch Codex in full-auto sandbox mode inside a running VM (`codex` capability). VMs can install/sync the official Linux Codex CLI from the host cache and use either guest-local auth or the host's zero-credential LLM proxy (keeping API keys and host OAuth tokens off VM disks).
- **Lifecycle & activity:** Closing a window or restarting AXV **detaches** while `tmux` keeps the run alive. **End Session** terminates that exact run; **Continue** starts a new run from verified saved history. **Action needed** surfaces pending approvals/input and undismissed failed/interrupted alerts; normal completion requires no dismissal.
