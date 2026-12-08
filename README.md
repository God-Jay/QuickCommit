# QuickCommit

A modal commit dialog for git: pick files in a tree, read the diff, write a
message, commit. Built with Wails v3 (Go) + React + Monaco.

## Use

```bash
quickcommit [path]        # repo containing path, else $QUICKCOMMIT_REPO, else cwd
```

| Key | Action |
|---|---|
| `⌘Enter` | Commit (closes the window on success) |
| `Esc` | Cancel (the message draft is kept per repository) |
| `↑ ↓ ← →` / `Space` | Move in the tree / expand-collapse / toggle checkbox |
| `F7` / `⇧F7` | Next / previous change in the diff |
| `⌘R` / `F5` | Refresh (also happens whenever the window regains focus) |

After a commit, git's summary is printed to stdout, so the terminal that
launched the dialog shows what was committed.

### Open it from GoLand / IntelliJ

Settings → Tools → External Tools → `+`:

- Program: the full path to `bin/quickcommit` (or the `.app`'s inner binary)
- Arguments: `$ProjectFileDir$`
- Untick "Open console for tool output" if you don't want the console

Then bind it under Settings → Keymap → External Tools.

## How the commit works

The commit never uses your own index (`git add` state):

1. A temporary index is created from HEAD (copying the real index first, so
   stat data survives and git doesn't re-hash the tree).
2. The checked files are added to it with `git add -A` (renames add both paths).
3. `git commit -F -` runs with `GIT_INDEX_FILE` pointing at it, so hooks and
   signing behave as in a terminal.
4. The real index is reset to the new HEAD for the committed paths only.

Per-hunk partial commits (next milestone) slot into step 2: `git apply --cached`
the chosen hunks into the same temporary index.

## Develop

```bash
wails3 dev                       # hot reload
wails3 build                     # bin/quickcommit
go test ./internal/...           # git layer tests (real git, temp repos)
```

Testing the UI in a browser: `wails3 task build:server`, then
`QUICKCOMMIT_REPO=/some/repo WAILS_SERVER_PORT=8765 bin/quickcommit-server` and
open http://localhost:8765.

## Layout

```
main.go                  app + window; repo path from args/env/cwd
gitservice.go            methods the frontend calls (bindings are generated)
internal/git/            git CLI wrapper: status, diff content, commit
frontend/src/
  App.tsx                layout, state, shortcuts, commit flow
  tree.ts                change list → tree (directory / flat), check states
  components/ChangesTree virtualized tree with tri-state checkboxes
  components/DiffView    Monaco diff editor (side-by-side / unified)
  monaco.ts              trimmed Monaco build: no language services
```

## Not done yet (P1+)

- Per-hunk / per-line selection in the diff
- Commit and Push, push preview
- Message history, author override, sign-off
- Before-commit checks (gofmt, golangci-lint, tests)
- Rollback / add to .gitignore from the tree; multiple repositories
- File-system watching instead of refresh-on-focus
- Non-UTF-8 text files are shown as binary
