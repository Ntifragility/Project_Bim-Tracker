# AGENTS.md: instructions for AI agents working in this repo

Read `ARCHITECTURE.md` first. It defines the modules, allowed dependencies and migration phases. If a task conflicts with it, stop and write the conflict in `NOTES.md`; do not improvise.

## Working rules
1. **One task = one spec = one branch.** Branch from `main`. Names: `fix/<topic>`, `infra/<topic>`, `spec/<topic>`, `rust/<crate>-<feature>`, `viewer/<topic>`, `app/<topic>`. Branches are flat (git cannot nest them) and short-lived.
2. **Edit only the folders your spec lists as owned.** Anything else is another agent's work. Shared files (workspace configs, CI) are changed only in their own `infra/` branch.
3. `legacy/` was deleted at the 8.1 parity gate; do not recreate it.
4. **Never modify That Open libraries.** `viewer-core` wraps them; it does not patch them.
5. **Dependency direction is downward only** (see `ARCHITECTURE.md` section 2). Tray and conduit never import each other. Cores never touch the DOM, Three.js or `web-sys`. If you need a new dependency edge, stop and ask.
6. **Rust crates are pure:** no I/O, no globals, no time, no randomness, no panics for expected errors (return `Result`).
7. **Spec first, tests second, code third.** Acceptance criteria go to `spec/vectors/<module>/*.json` before the implementation.

## Definition of done (all must pass before you say "done")
- `cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`
- `wasm-pack build` for any binding you touched
- `npm test` and the build of any app you touched (`npm 
run build`, `npm run build:conduit` until renamed)
- the boundary check from CI
- your spec's acceptance vectors pass in Rust
- the spec file is updated if behaviour changed; open questions are listed in it

## Small / trivial edits (fast path)
For copy/label renames, minor CSS tweaks, or single-purpose small fixes:
- **Zero scope creep:** change ONLY what was explicitly asked. Never add extra buttons, features, refactors, or spec edits unless requested.
- **Minimal verification:** skip full builds, unrelated app builds, boundary scripts, and spec updates when behaviour did not change. Run only the single relevant test (if any) when needed.
- **No branch/PR overhead unless asked:** do not create a new branch, commit, push, or restart dev servers unless the user asks for it.

## Commits and pull requests
- Commit after each completed task in the checklist; small, one purpose each.
- Open a pull request per branch; list: spec implemented, folders touched, test commands run, any `[UNVERIFIED]` item you resolved or could not.

## PR & Merge Policy (full autonomy)

Agent MAY merge its own PR on any branch prefix when all safeguards below
pass. There is no owner-approval gate on merges; quality is enforced by the
identical gate set on every merge.

Permanently owner-only (agent: open the PR, report, stop — never merge):
history rewrite, secrets/licenses/public-hygiene decisions.

Safeguards (all required before an autonomous merge):
- All Definition-of-Done checks pass locally AND CI is green on the PR
  (`cargo fmt --check`, `cargo clippy -- -D warnings`, `cargo test`,
  `wasm-pack build` for any binding touched, `npm test` + build of any app
  touched, the boundary check from CI).
- Branch rebased cleanly on `origin/main` (`git pull --rebase`), no conflicts.
- No destructive commands in the branch (`rm -rf`, force-push, history
  rewrite, branch deletion) unless explicitly tasked.
- Single task/branch scope respected; owned folders only.

Merge procedure:
1. `gh pr create` with spec implemented, folders touched, test commands run,
   any `[UNVERIFIED]` item resolved or not.
2. Wait for CI green; fix and push if red (max 2 attempts, else write the
   blocker in `NOTES.md` and stop).
3. `gh pr merge --squash` (keeps `main` linear; per-task commits stay in the PR).
4. Report: PR number, merge SHA, and the `git revert <SHA>` one-liner
   (= owner revert window).
5. `git pull --rebase origin main` after the merge; delete the worktree branch.

## Running unattended
- Work through `docs/specs/<module>/<feature>.md` and its checklist in order; tick items as they pass.
- If blocked for more than two attempts, stop, write the blocker and what you tried in `NOTES.md`, and end your turn.
- Do not run destructive commands (`rm -rf`, force-push, history rewrite, deleting branches) without an explicit instruction in the task.
- Use your own git worktree when other agents run in parallel: `git worktree add ../wt-<name> -b <branch>`.

## Parallel work
- Claims live in `docs/claims/<task-id>.json` (one file per task; see
  `docs/claims/README.md`). Claim ONE task by committing your claim file
  **directly to `main`** (`git checkout main && git pull --rebase origin
  main`, write the file, `git push origin main`) before starting. Never
  edit `docs/TASKS.md` to claim; a periodic `infra/claims-sync` task rolls
  claims into the board. Never start a task claimed by another agent
  (same file with `"status": "in progress"`).
- Blockers live in `docs/blockers/<branch-with-dashes>.md` (one file per
  branch; see `docs/blockers/README.md`). Never append to `NOTES.md`
  from a lane branch; a periodic `infra/blockers-rollup` task rolls them
  up. If blocked for more than two attempts, write the blocker file and
  end your turn.
- Never edit another agent's claim/blocker file or owned folders.
- Each agent works in its own git worktree and branch.
- Before opening/merging a PR: `git pull --rebase origin main`, then rerun all checks from the definition of done.
- Only one agent at a time works on `infra/*` branches (root configs, CI, workspace manifests).
- `Cargo.lock`: never commit changes unless you add/remove a dependency
  (`git checkout -- Cargo.lock` before every commit otherwise).
- Units: all quantities are metres internally; imperial values (10 ft sticks, NEC inches) are constants converted at the edges.

## Ownership by branch prefix
| Prefix | May edit |
|---|---|
| `rust/geom-*` | `crates/geom-core/`, its vectors and specs |
| `rust/ifc-*` | `crates/ifc-io/`, its vectors and specs |
| `rust/conduit-*` | `crates/conduit-core/`, `bindings/conduit-wasm/`, `spec/vectors/conduit/`, `docs/specs/conduit/` |
| `rust/tray-tagging` | `crates/tray-tagging/`, `spec/vectors/tray/tagging.json`, `spec/vectors/tray/validator.json`, `docs/specs/tray/tagging.md` |
| `rust/tray-routing` | `crates/tray-routing/`, `spec/vectors/tray/routing.json`, `spec/vectors/tray/ifc-io.json`, `docs/specs/tray/routing.md` |
| `rust/tray-*` (other) | `bindings/tray-wasm/`, `docs/specs/tray/` (shared tray files only; never the other lane's vector files) |
| `viewer/*` | `packages/viewer-core/`, `docs/specs/viewer/` |
| `app/*` | the named app under `apps/`, `packages/excel-io/` when its spec says so; `app/safe-ifc-editor` additionally owns `src/ifc/ifc-safe-editor.*` and its UI modules (never `src/main.js`) |
| `infra/*` | root configs, `.github/`, workspace manifests |
| `fix/*` | only the files named in the task |
| `spec/*` | `docs/specs/**`, `spec/vectors/**`, `docs/claims/`, `docs/blockers/` templates; `spec/parity-harness` additionally owns `scripts/parity-*` |
