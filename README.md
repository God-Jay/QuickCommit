# QuickCommit

A modal commit dialog for git: pick files in a tree, read the diff, write a
message, commit. Built with Wails v3 (Go) + React + Monaco.

## Use

```bash
quickcommit [path]          # open the app; add and open the repository at path
quickcommit commit [path]   # only the commit window (for an IDE external tool), prints the result
```

The app runs once: launching it again hands the arguments to the running copy.
Closing the main window keeps it in the menu bar; quit from the menu bar icon.

- **Projects tab**: a card per repository with branch, ahead/behind, changes
  and the last commit, updated live as files change.
- **Project tabs**: IDE-style tool windows. Commit (⌘0) on the left, Git log
  (⌘9) at the bottom, the branch widget at the top. ⌘K opens the commit window.
- **Menu bar icon**: every project's branch and changes; click one to open it.

| Key | Action |
|---|---|
| `⌘K` | Open the commit window for the current project |
| `⌘0` / `⌘9` | Toggle the Commit / Git tool window |
| `⌘Enter` | Commit |
| `Esc` | Close the commit window (the message draft is kept) |
| `↑ ↓ ← →` / `Space` | Move in the tree / expand-collapse / toggle checkbox |
| `F7` / `⇧F7` | Next / previous change in the diff |
| `⌘R` / `F5` | Refresh |

### Open the commit window from GoLand / IntelliJ

Settings → Tools → External Tools → `+`:

- Program: the full path to `bin/quickcommit`
- Arguments: `commit $ProjectFileDir$`

Then bind it under Settings → Keymap → External Tools.

## How the commit works

The commit never uses your own index (`git add` state):

1. A temporary index is created from HEAD (copying the real index first, so
   stat data survives and git doesn't re-hash the tree).
2. The checked files are added to it with `git add -A` (renames add both paths).
3. `git commit -F -` runs with `GIT_INDEX_FILE` pointing at it, so hooks and
   signing behave as in a terminal.
4. The real index is reset to the new HEAD for the committed paths only.

For a partial commit (some hunks or lines of a file), step 2 instead builds a
patch from the selection and runs `git apply --cached --unidiff-zero` into the
temporary index, after checking the file's diff hasn't changed since it was
shown.

## Develop

```bash
wails3 dev                       # hot reload
wails3 build                     # bin/quickcommit
go test ./internal/...           # git layer tests (real git, temp repos)
```

Testing the UI in a browser: `wails3 task build:server`, then
`QUICKCOMMIT_CONFIG_DIR=/tmp/qc WAILS_SERVER_PORT=8765 bin/quickcommit-server`
and open http://localhost:8765 (`?view=tray` and `?view=commit&root=…` show the
other windows). `QUICKCOMMIT_CONFIG_DIR` keeps test runs out of your real
project list.

## Layout

```
main.go                  CLI, app, single instance, commit-only mode
core.go                  shared state: project list, open repos, watcher, events
projectservice.go        project list and card summaries (frontend API)
gitservice.go            git operations on a project (frontend API)
windowservice.go         main window, commit window, menu bar panel
internal/git/            git CLI wrapper: status+branch, diff, commit, log, branches
internal/project/        persisted project list and open tabs
internal/watch/          debounced file watching (FSEvents on macOS)
frontend/src/
  main.tsx               picks the view from the window URL
  views/                 MainApp (tabs), Home (cards), ProjectView, TrayPanel, CommitDialog
  components/            CommitWorkspace, ChangesTree, DiffView, LogView, BranchStatus
  tree.ts, monaco.ts     change tree model; trimmed Monaco build
```

The plan and priorities are in [docs/goland-git-features.md](docs/goland-git-features.md).

## Features

Everything in [docs/goland-git-features.md](docs/goland-git-features.md) M0–M5:
hunk/line commits, rollback, changelists, shelf; the Git log with graph,
filters, details and history operations (cherry-pick, revert, reset,
interactive rebase…); branch popup with smart checkout; fetch / pull / push /
Update Project with credential prompts; merge, rebase, remotes, clone, tags;
project file tree with a read-only viewer, change markers, Go to File and Find
in Files; file history and annotate; three-way conflict resolution and
continue / abort banners; stash, patches, worktrees, the ⌃V operations popup,
the Git console, settings, auto-fetch and before-commit checks.
