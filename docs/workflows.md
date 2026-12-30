# AXV Workflows

A project workflow is an ordered set of instructions, checks and approval points. Authorize a bounded run on a registered **host** directory and AXV can repeat it while the browser is closed. Each iteration keeps its own objective, evidence, workflow version and continuation prompt. Workflows run on the local desktop service on Linux or macOS. A VM project cannot be redirected to the host.

## Run a project cycle

The default **Cycle** view follows one project. Enter an absolute host directory or choose a folder and select **Open**. With existing projects, select one at the top or choose **Register a project…**. Use the gear to change the goal, model, reasoning effort and iteration limit. The six steps stay in the same order.

```mermaid
flowchart LR
    A[Implement] --> B[Verify & review] --> C[Refine rules]
    C -->|Recheck| D[Local commit or checkpoint] --> E[Next topic] --> F[Write prompt]
    F -. Fresh context .-> A
```

Use **Project goal** to steer both the first selection and later topics. Describe the expected deliverable per iteration, priorities, exclusions and acceptance criteria. For example, “Add one original playable scene per iteration. Choose the setting after reviewing existing scenes. Preserve saved recordings and verify each new scene on desktop and mobile.” Check that any custom node prompts still fit when changing direction.

The first round starts with topic selection. **Why this topic** shows the rationale and proposed checks that go to implementation and non-blind reviewers. **Actual prompt** shows the recorded input for a running agent stage. An implementation agent makes the change. Independent contexts inspect the actual output, review compatibility and identify reusable lessons. When a P0 or P1 finding justifies an improvement, the implementation agent consolidates it with the project's existing practices. AXV checks the integrated result again.

While a stage runs, **Cycle** shows its elapsed time and the most recent observed activity over a live event stream (falling back to polling when unavailable). Command, edit and tool counts refer to completed agent events. An edit can affect several files. Host checks can show when they last produced output. Silent work may show only a timer. AXV keeps these observations in memory for the active attempt and discards them when the process exits. It does not record a second event log or infer a completion percentage. Historical iterations load on demand when selected.

A failed check can send the agent back for **Rework**. Cycle shows elapsed time and the shared repair count for this run. The active step turns amber and shows the requested action. Expand the reason to see the source and remaining actions. The finding stays available while checks run again and clears when the same check passes. **Retry** repeats a stage and uses that stage's separate retry budget.

After the checkpoint, the same implementation agent selects the next topic and writes a stand-alone prompt. **Handoff** shows the completed work, local commit when present, next topic and rationale. Select a completed iteration to revisit its handoff. Use **View next prompt** to read the proposed instructions and **View full handoff** for the accompanying evidence. If the original prompt cannot be separated from the accepted handoff, AXV shows the full handoff. The next round starts directly at implementation in a fresh thread using the accepted prompt. No new selection is necessary. The agent can finish early when there is no useful work left. The last authorized round can prepare a prompt without launching another round.

During checks and in **Handoff**, select the thumbnail to enlarge an eligible image from the recorded files. The browser loads one local PNG, JPEG or still WebP with a matching size and SHA-256 digest. It requires Web Crypto and limits images to 4 MiB, 8192 pixels per side and 16 megapixels. A changed or missing image leaves the text available. A preview demonstrates the recorded output. Review evidence separately to establish whether it passed.

Select any node to open the step editor. Choose a substep for a separate responsibility such as independent review. Edit the text directly or use **Suggest with AI** and review the proposal before applying it. Saving edits creates a version for future runs. **Back to cycle** returns to the diagram. **Run details** opens evidence and controls. **Advanced** opens custom workflows, templates, versions and execution settings.

**Model** and **Reasoning** apply to AI design, node suggestions and agent stages, including resumed threads. The choices come from the local Codex catalog. A missing catalog still permits the CLI default or a saved selection. The authorization dialog and run record show what AXV requests. Model availability depends on the signed-in account. The CLI default uses the isolated workflow configuration and can differ from your interactive Codex preferences.

## Start with one iteration

1. Open a disposable project copy in **Workflows** or **Project Files → Host**. Keep unrelated files, credentials and AXV data outside the project. Check the directory, current changes and verification command before giving anyone write access. Git is optional.
2. Sign in to the official Codex CLI on the host. Agent stages require `codex exec` with structured output, named permission profiles and a working OS sandbox. On macOS, the agent sandbox permits read access to `/Library/Developer/CommandLineTools` and `/opt/homebrew` when installed so standard CLI toolchains work inside the sandbox. The CLI must be on the desktop service's path. Model inference can send project material to the provider. Local desktop access and disabled tool networking do not provide offline inference.
3. In **Welcome → Workflows**, select the host project and enter a long-term objective. You can also open **Project Workflows** from Project Files. For a first trial, try this goal.

   > Inspect this project and choose one small improvement that a user can verify. Preserve existing interfaces and examples. Cite the relevant project conventions and suggest an independent local check. Implement the change, check the actual output, review it from a fresh context and identify any reusable engineering lesson. Leave a handoff explaining what changed, what remains uncertain and the next useful step. Stop if there is no justified change. Do not publish or commit.

4. Set **Iteration limit** to one. Choose **Design with AI** for project-specific instructions or keep the built-in prompts. **Save & preview** saves the configuration and opens the diagram. Review each step. Saving grants no execution authority.
5. To run automated checks, choose **Advanced → Edit → Limits → Run a trusted check twice** and save a new version. Use a command that leaves the project unchanged. For builds that write files, run the check on a fresh copy outside the project. Without a trusted command, verification and review use read-only inspection. For an inspection-only trial use **Advanced → New workflow** and the **Quality audit** template.
6. Choose **Start run**, verify the path, version, writers, command arguments, approvals and limits, then **Authorize and start**. To authorize every invocation of the displayed check in this cycle, select **Auto-approve checks for this run** before starting. At a host check approval, use **Review check** to inspect the exact arguments, directory and criteria. Choose **Run once** to approve a single check. Reopen **Runs** to inspect progress. Finish the trial by comparing **Evidence**, the actual project files and **Handoff**. Increase iteration limits only after checking the outcome and the continuation instructions.

## Authorize a cycle budget

**Start run** lets you set the iteration count, total elapsed time and shared repairs for this run. New project cycles suggest two iterations, four hours and eight repairs. The saved version supplies defaults for subsequent launches. You can change the defaults in **Advanced → Edit → Limits**. Editing the launch values leaves the saved version untouched. A repair of an earlier run can only cover its remaining topics.

- **Max iterations** counts the current topic. A cycle can end early after completing its task list or when no useful work remains.
- **Total time** includes approvals, pauses and downtime. Agent writers receive the remaining allowance. At the next-topic step the agent can defer work and still write a complete prompt. AXV also keeps the handoff and finishes if less time remains than a single pass through the previous topic. It measures the first successful attempt at each stage except initial selection. This is an estimate. A longer new task can still reach the deadline mid-stage.
- **Shared repairs** can go to any iteration. For example, five repairs on one topic and two on the next use seven of eight. A rejected check reserves one repair when AXV routes back to the writer. The writer can change strategy or request input if no safe fix is feasible. All required checks still run after the last allowed fix within the remaining time. Choose **None** to stop at the first rejected check.

**No progress** means the same check has failed through repeated repairs. AXV compares measured project digests, case IDs reported by independent reviewers, or host exit codes and output digests. Unchanged files or the same unresolved cases signal repetition. With changed files, resolving a case counts as progress. After two ineffective repairs the writer must change approach. Another repeat requires owner guidance in **Review run** before the next repair. The current grant stays in force. Case names and command output can vary, so detection is heuristic. The overall limits always apply.

## Local commits

**Commit verified changes locally** is optional and off by default. Enable it only for a dedicated checkout that AXV can manage for the whole run. Start from a clean local branch with an existing commit and configured Git identity. Linked worktrees, submodules, hidden index entries, partial clones and unfinished Git operations are unsupported. Without this option the checkpoint records evidence and leaves edits in the working tree. Git is optional for these runs.

With authorization, the agent proposes a subject. AXV inspects changed paths and regular files, stages the eligible changes in a private index, compares the verified files and expected branch again and records a local commit. The changed file limit is 16 MiB each. No changes means no new commit. AXV skips hooks and signing and never pushes. Use explicit trusted checks for required validation. Keep unrelated work and secrets outside the project. Screening can miss sensitive content and changes made by another process during a writing stage. Avoid concurrent editing.

If a commit is interrupted, inspect the recorded attempt, current branch, log, index and working tree. Git and the workflow database cannot share an atomic transaction. Restore the verified baseline before retrying. If a commit has already landed, preserve it, cancel the uncertain run and review the project before authorizing new work. Cancellation does not undo a commit.

## Design and edit

In a fixed cycle AI can propose only a name and the prompts for the prescribed stages. The owner's goal, structure and permissions remain authoritative. **Advanced → New workflow** offers a configurable sequence. **Design with AI** uses a fresh read-only analysis of the selected project, including relevant documentation, agent instructions, public interfaces, automation, tests, local history and recent workflow evidence where available. The designer proposes an ordered development or audit cycle with specific prompts, criteria, file and tool requirements, rework routes, limits and approvals. The server checks the closed response schema and workflow rules. A rejected draft gets one corrective generation attempt. After another rejection, narrow the goal or edit a template manually. Analysis never starts a run or installs executable checks.

**Create manually** starts with production, verification and handoff. Add, remove or move stages in **Nodes**. Each stage has its own responsibility, context, prompt, criteria, required files and tools, timeout, retry count and optional approval. Use project-relative regular file paths, one per line. Inputs must exist when the stage begins. Required outputs must exist when it succeeds. A tool declaration checks the host executable path. It cannot grant a sandbox capability or install a dependency.

| Responsibility | Execution and transition |
| --- | --- |
| Select objective | Goes first. Choose one useful unit with a rationale or stop with an explanation. Use one predefined task to fix the topic or enter an ordered task per iteration. |
| Produce work | Can edit the project. Start fresh or continue an explicitly selected, successful earlier production thread in this iteration. |
| Trusted command | Run an owner-supplied executable with literal arguments. Require a successful exit. |
| Verify outputs | Check deliverables and evidence against the criteria in a new read-only context. |
| Independent review | Examine the project in a separate context or use a blind review of selected materials. |
| Engineering retrospective | Record engineering priorities and optionally propose a workflow prompt change. |
| Improve engineering | Apply only eligible findings from a previous retrospective. Skip if there are none. Follow it with a new check. |
| Prepare handoff | Goes last. Summarize the outcome, constraints, unresolved risks and next action. AXV adds the measured baseline. |

**Preview prompt** shows how the current draft would start, before live results exist. AXV combines fixed boundaries with the project objective, scope, selected task, owner clarification, stage instructions, criteria, required capabilities and measured state. It adds bounded, recent evidence with attempt references and the last accepted handoff where relevant. Project files and previous results supply evidence and cannot grant permissions. Each attempt preserves the effective prompt under **Evidence → Actual prompt**.

To change one prompt, choose **Improve with AI**, enter a specific request such as “Use the last review failure to add a concrete compatibility check,” then **Suggest changes**. Compare the proposed name, prompt, file requirements and criteria before **Apply to this node**. Other stages and execution permissions stay fixed. **Versions** compares settings, stage order and prompts. **Restore** opens the earlier definition for review and saving as a new version. Restoring a definition leaves project files and past executions intact.

## Reuse a method

The built-in templates cover the project cycle, continuous development, documentation and a read-only quality audit. Choose **Use template** to edit the stages yourself or **Adapt with AI** to ask Codex to inspect the target project and design prompts and checks for it.

**Duplicate** creates another editable draft for the same project. For a different project use **More → Save as template** or **Export workflow**. In the new project choose the saved method or **Import a portable workflow** with the exported JSON. Portability preserves stage structure, contexts, approval points and rework relationships. AXV replaces project-specific text, labels, paths, identifiers and settings with generic defaults. It turns native commands into gated verification reminders. Replace blind material placeholders, add target-specific checks and review the new limits. No project data, execution history, credentials or run authorization should travel with a method.

## Verification and authority

For a project cycle with a gated trusted check, **Auto-approve checks for this run** in the start dialog approves the displayed command for all authorized iterations, retries and rework. The choice starts unchecked. It is recorded with the run, survives closing the window or resuming the run, and expires with it. Subsequent runs start with the saved workflow's normal approval policy. Other approval points, requests for input and recovery still require attention.

Use this option only when you trust the check even after an agent changes project code. A check that builds or runs that code can execute new content on every pass. Prefer an externally managed, isolated check on a disposable snapshot with only the required tools and dependencies.

**Agent stages** run as structured background Codex invocations. Only production and authorized engineering stages request workspace writes. Verification and independent review receive criteria and measured evidence without the writer's conclusions or previous chat. Blind review uses a new read-only directory containing only the selected files, up to 16 MiB total. It receives a neutral question and excludes the original project, objectives, expected answers, instructions and handoff. Pick neutral filenames and review file contents for clues. Project instruction files, final symlinks and hard-linked files are unsuitable as blind material.

**Trusted command** runs on the host with the owner's OS permissions, including file access outside the project and potential network access. Only add a command you trust, including every script and dependency it invokes. A writer can change a project-local test. For stronger acceptance keep independent assertions outside the writable directory. Use foreground, non-mutating commands. Avoid services, background workers and any command that commits, publishes or communicates externally. Omit native commands if the checks must stay inside the agent sandbox.

For a project with a self-contained Python check, enter one argument per line in **Executable and arguments**.

```text
python3
-B
test_duration.py
```

AXV supplies the project working directory and invokes this argument list directly. Shell expansion, redirection and prompt interpolation are absent. The check records exit status and a hash of combined output. When a check fails, AXV keeps a scrubbed, bounded tail in memory for the active desktop session so you can inspect it from **Evidence → Executed command → View last output** without writing raw command logs to SQLite. An agent's claim cannot override a failed check. A verifying stage or trusted command is required after the last writer. Review alone cannot satisfy that requirement.

**Rework after failure** sends a failed command, verification or review back to an earlier writer in the same phase. Subsequent checks run again. Findings include severity, evidence, uncertainty, proposed action and affected output. In a budgeted cycle these rejections spend only shared repairs. Execution errors, such as missing receipts, use separate stage retries and total and consecutive failure limits. A completed check clears the consecutive execution error count. Custom methods and existing runs started without a shared budget keep per-iteration rework and combined failure limits.

## Two kinds of improvement

- **Project engineering** belongs in the project. Retrospectives distinguish P0 correctness or reliability problems, P1 reusable improvements, P2 optional exploration and deferred ideas without enough evidence. No change is a valid outcome. Cycles start with P0 and P1 enabled and an independent final check. For a custom method, choose categories in **Limits**, add **Improve engineering** after the retrospective and add a later verification stage. Keep durable knowledge in useful tests, scripts, documentation or conventions that survive without AXV.
- **Workflow improvements** belong in AXV. A retrospective can propose one replacement prompt with its reason and supporting evidence. Review it in **Progress** at an iteration boundary. Accepting it creates a version. The opt-in automatic policy is limited to selection, retrospective and handoff prompts. It cannot alter trusted checks, budgets, project access, stage order or approval gates. The current iteration retains its recorded version. An intervening edit prevents a stale proposal from replacing the new definition.

## Monitor, intervene and recover

The service permits one active run per registered directory identity and rejects overlapping ancestor and descendant roots. Different projects can progress independently. Avoid overlapping directories, interactive editing and other processes that modify the same files. AXV checks for active interactive Codex sessions and compares project state between stages. It cannot prevent arbitrary external changes.

| Situation | What to do |
| --- | --- |
| Running | **Pause** waits for a node boundary. **Resume** can include further guidance within the current authorization. |
| Approval or input | Inspect the proposed node or question, then approve or supply input. AXV does not answer provider approvals. |
| Blocked | Inspect the last failure, unavailable tool, missing input or conflicting session. Resolve the cause before **Retry**. |
| Recovery | Compare the last expected baseline, **Evidence** and **Project Files**. Resolve partial writes and check that the prior process has ended. **Accept and recover** can authorize a new invocation from the inspected state. Restore an already accepted baseline before continuing past it. |
| Stop after node | End the run at a node boundary. A partial iteration may have no verified handoff. |
| Stop after iteration | Complete the checks and handoff, then pause before another authorized iteration. The final permitted iteration completes the run. |
| Cancel run | Interrupt the owned foreground execution and end the run. Files already changed remain changed. |
| Failed, stopped, cancelled or completed | Inspect the history and authorize a new run if needed. The project has been released. |

If a fixed cycle exhausts its repair or failure budget on a completed negative check, **Continue repair** can authorize a new run. Inspect the failed check and findings first. The latest failed run, its version, registered directory, measured files, Git state and reported artifacts must still match. AXV screens outstanding local edits before allowing a commit-enabled repair. The original failure stays in history. The new run retains previous attempts, resumes the same topic at its assigned writer and repeats the downstream checks. It starts a fresh time and failure budget and counts the first repair against the new repair allowance. Only the remaining iterations are eligible. Earlier approval grants expire. Starting an unrelated run still requires a clean checkout for local commits.

Paused, waiting, blocked and recovering runs retain ownership. **Disable** prevents future starts. **Archive** hides a definition from the ordinary list and preserves its history. Neither action cancels existing work. If the browser loses a start response, inspect **Runs** before requesting another run. Reopening a window does not dispatch work.

New project cycles allow one hour for each implementation attempt, twenty minutes for refinement and ten minutes for each other built-in stage. Seven execution failures overall or two consecutive execution failures end the run. The budget cannot grant more host permissions, bypass checks or extend itself.

The desktop service enforces limits on elapsed wall time, iterations, failures, retry counts, rework cycles and each stage's duration. Waiting and downtime count toward elapsed time. Stage timeouts are capped by the remaining run budget. Provider-reported token counts can be unavailable or cumulative for a resumed thread. They are indicative of activity, unsuitable for billing. AXV cannot enforce cost or token budgets.

**Progress** shows the objective, rationale, active and upcoming stages, changes and failures. **Evidence** records each attempt, including failed and corrected results, provider identity, artifacts and measured state. **Open current file** opens the live project file, which may have changed since the recorded digest. **Record** shows execution configuration, identities, baseline and transitions. Attention indicators and optional [work notifications](usage.md#work-notifications) surface required decisions, failure, iteration progress and completion without sharing prompts or command output.

The fixed cycle gives the writer the current failed check and its findings during repair. After repeated failures it also lists up to six earlier affected outputs as regression targets. Previous diagnoses stay out of independent checks. After verification it carries forward the latest result references for each stage. The retrospective reassesses the two most recent completed iterations against current project files. Keep longer-lived guidance in the project's own tests and documentation. The next writer gets the full accepted handoff, including owner edits. Earlier attempts remain available in **Evidence**.

**Handoff** combines results, constraints, baseline measurements, verification references, relevant lessons and next steps. Copy or export it after checking paths and private details. Edit the latest saved handoff while paused or after completion. With remaining authorization AXV checks the baseline and artifact hashes before using the handoff in a fresh iteration. A missing project, changed identity, missing evidence or interrupted attempt requires inspection. See [storage and recovery](storage.md#workflow-records) and the [execution model](architecture.md#workflow-execution).

## Scope and tradeoffs

Ordered stages, explicit rework routes, version comparison and portable JSON keep the run history inspectable. The cycle diagram supports direct prompt editing. Parallel reviews, unrestricted graph editing, scheduling and VM execution would need additional ownership, recovery and target-specific isolation guarantees. They are deferred. Cost analytics need reliable provider usage data. A separate CLI, cross-project search, prompt marketplace and asset gallery are also deferred. The desktop already exposes project files, execution evidence, reusable methods and targeted prompt suggestions. See [independent acceptance](acceptance.md#live-workflow-acceptance) for repeatable software and documentation examples.
