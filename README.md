<div align="center">

<img src="build/appicon.png" width="112" alt="QuickCommit icon">

# QuickCommit

**JetBrains-style Git without the IDE.**
Review what your AI coding agent changed, commit only the hunks you want, roll back or shelve the rest.

![Go](https://img.shields.io/badge/Go-00ADD8?logo=go&logoColor=white)
![Wails v3](https://img.shields.io/badge/Wails-v3-DF0000)
![React](https://img.shields.io/badge/React-18-61DAFB?logo=react&logoColor=black)
![Monaco](https://img.shields.io/badge/Monaco-editor-1E1E1E?logo=visualstudiocode&logoColor=white)
![macOS](https://img.shields.io/badge/macOS-menu%20bar%20app-000000?logo=apple&logoColor=white)

English · [简体中文](README.zh-CN.md)

</div>

![Commit tool window: one hunk of session.go left out of the commit, README.md and logo.png unchecked, Git log below](docs/screenshots/commit.png)

<sub>**Commit without staging.** Check files, hunks or single lines and press `⌘Enter`. Here one hunk of `session.go` stays out of the commit.</sub>

**Review what your agent just changed.** Filter the change list to the last 15
minutes, the last hour or today, so you review one agent run at a time.

![Time filter over the change tree, with a side-by-side diff](docs/screenshots/review.png)

**A commit window for any editor.** `quickcommit commit <path>` opens only this
window. Bind it to a key in JetBrains IDEs, VS Code, Cursor, Zed or the terminal.

![Standalone commit window](docs/screenshots/commit-window.png)

**Every repository in the menu bar.** Branch, ahead/behind, changes and
conflicts for all your projects, one click away.

![Menu bar panel listing six projects](docs/screenshots/menu-bar.png)

**JetBrains IDE Git, without the IDE.** Log with branch graph, branches,
cherry-pick, interactive rebase, three-way merge, shelve and more.

![Git log with branch graph and commit details](docs/screenshots/log.png)

## Why

Many developers now let Claude Code, Cursor, Codex, Copilot, Aider or Kiro write
most of the code, and open GoLand or IntelliJ only for its Git tools: the commit
dialog with checkboxes, the diff, changelists, shelve, the log and the merge tool.

QuickCommit is those Git tools as a small native desktop app. It starts fast,
lives in the macOS menu bar, watches all your repositories, and uses the same
interaction model as JetBrains IDEs. Most other Git clients use the stage /
unstage model instead.

**You check files, hunks or single lines and commit them. There is no staging area to manage.**

## Highlights

- **Commit without staging.** Tick files, hunks or individual lines in a tree
  and press `⌘Enter`. Your own `git add` index is never touched
  ([how it works](#how-the-commit-works)).
- **Built for reviewing AI-written code.** The change list and diff update live
  while an agent edits files. A time filter shows only files changed in the last
  15 minutes, the last hour, today, or since a time you pick, so you can review
  one agent run at a time.
- **Changelists and Shelve.** Group unrelated edits, commit one group, and park
  the rest as a patch that you can restore later, fully or in part. Shelve works
  on hunks and lines too: set aside one change in a file and keep the rest.
- **Menu bar overview.** One click shows every project's branch, ahead/behind
  and changed files. Hover a project to see its files and commit or fetch from
  there, even over full-screen apps.
- **A modal commit window for any editor.** `quickcommit commit <path>` opens just
  the commit dialog. Bind it to a key in GoLand, IntelliJ IDEA, VS Code, Zed or
  your terminal.
- **The full JetBrains IDE Git toolset:** log with branch graph, branch popup with Smart
  Checkout, interactive rebase, cherry-pick, reset, revert, three-way conflict
  resolution, annotate (blame), file history, stash, patches, worktrees and the
  `⌃V` operations popup.
- **Plain `git` underneath.** Every operation runs the git CLI, so hooks, GPG/SSH
  signing, credential helpers, ssh-agent and your `.gitconfig` behave exactly as
  in a terminal. The Git console shows every command it ran.
- **Local and private.** No account, no telemetry, no network access except the
  git commands you trigger (and auto-fetch, if you turn it on). App data stays
  in your config directory or `.git/quickcommit/`, never in the working tree.

## Who it's for

- You use an AI coding agent and want to **review its changes and commit them in
  small, clean pieces** before pushing.
- You like the **JetBrains commit dialog, changelists and shelve** but don't want
  to start a whole IDE just to commit.
- You work in **VS Code, Cursor, Zed, Neovim or the terminal** and miss a good
  partial-commit UI.
- You juggle **many repositories** and want their status at a glance in the menu bar.

## Compared with other tools

| | QuickCommit | JetBrains IDE Git | Staging-based clients (SourceGit, Fork, GitKraken…) |
|---|---|---|---|
| Commit model | Checkboxes on files, hunks, lines | Checkboxes on files, hunks, lines | Stage / unstage, then commit |
| Changelists and Shelve | ✅ | ✅ | Usually not |
| Needs an IDE project open | No | Yes | No |
| Live view of files an agent is editing, with time filter | ✅ | Live list, no time filter | Varies |
| All repositories in the menu bar | ✅ | No | Varies |
| Commit dialog callable from any editor | ✅ `quickcommit commit` | No | No |
| Uses the git CLI (hooks, signing, config) | ✅ | ✅ | Varies |

## Features

**Local changes and commit**
- Change tree grouped by directory or flat, with JetBrains-style file type icons
- Commit files, hunks or single lines; amend; per-repository message drafts
- Commit and Push (`⌥⌘K`); your git hooks run as usual, and a failing hook's output shows in the commit window
- Rollback files, hunks or lines (`⌥⌘Z`); Add, Add to `.gitignore`, Show Diff, Compare with Clipboard
- Changelists (`F6` to move); Shelve whole files, or only the checked hunks and lines (Shelve Checked Changes… in the commit button menu, Shelve Selected Changes… in the diff); Unshelve, fully or in part, merging with what changed since
- Side-by-side or unified diff, word-level highlight, syntax highlight, ignore whitespace, `F7`/`⇧F7` navigation; in a diff window `←`/`→` steps through the changed files
- Images, PDFs, audio and video open in the viewer and compare side by side in every diff (images show size and dimensions and can be zoomed)
- A commit's changes from the Log open in their own window, where you last closed one (on any display), and can be moved back into the main window

**Log and branches**
- Git log with a branch graph like JetBrains IDEs'; filter by branch, author, date, path and text; resizable columns
- Commit details with the changed-file tree and diff; compare two commits
- Cherry-pick, revert, reset (soft / mixed / hard / keep), interactive rebase (pick / reword / edit / squash / fixup / drop), edit message, squash commits, drop
- Branch popup: checkout, Smart Checkout, new branch, rename, delete, merge, rebase, compare, favourites
- Fetch, Pull, Push window (`⇧⌘K`, `--force-with-lease`), Update Project (`⌘T`), in-app credential prompts
- Remotes, clone, tags; New Tag lists existing tags and offers the next patch, minor and major version

**History, conflicts and files**
- File history, history for a selection (`git log -L`), annotate / blame
- Three-way merge tool for conflicts; Continue / Abort / Skip banners for merge, rebase and cherry-pick
- Project file tree and read-only Monaco viewer with change markers
- Markdown files show a rendered preview alone or beside the text, scrolled together, with relative images loaded from the repository; SVG gets Text / Split / Preview the same way
- JSON is highlighted and foldable in the viewer, diffs and merge tool
- Go to File (`⇧⌘O`), Recent Files (`⌘E`), Find in Files (`⇧⌘F`, uses ripgrep when available)

**Tools**
- Stash, create / apply patch, worktrees, Git console, settings, auto-fetch
- Terminal tool window (`⌥F12`) with your shell, one per tab; Open in Terminal on files and folders

## Install

Tagged versions are published on [GitHub Releases](https://github.com/God-Jay/QuickCommit/releases)
for macOS 13 or later: `macos-universal` (Apple Silicon and Intel) and
`macos-arm64` (Apple Silicon only, smaller). The app is ad-hoc signed, not
notarized. If macOS says it is damaged or can't be opened, move it to
`/Applications` and run:

```bash
xattr -dr com.apple.quarantine /Applications/quickcommit.app
```

The command-line entry is `/Applications/quickcommit.app/Contents/MacOS/quickcommit`.

Or build from source (macOS is the main target; Windows and Linux builds come
from Wails but are less tested):

```bash
# Go 1.27+, Node.js with npm, and the Wails v3 CLI
go install github.com/wailsapp/wails/v3/cmd/wails3@latest

git clone <this repository> quickcommit && cd quickcommit
wails3 build                     # produces bin/quickcommit
```

## Use

```bash
quickcommit [path]          # open the app; add and open the repository at path
quickcommit commit [path]   # only the commit window (for an IDE external tool), prints the result
```

The app runs once: launching it again hands the arguments to the running copy.
`quickcommit commit` is the exception. It runs as its own process so it can wait
for the window to close and print the result.
Closing the main window keeps it in the menu bar; quit from the menu bar icon.

- **Projects tab**: a card per repository with branch, ahead/behind, changes
  and the last commit, updated live as files change. Drag cards to reorder them;
  the menu bar panel lists projects in the same order. The Menu bar
  switch on a card leaves that project out of the panel. Adding a folder that is
  not a repository yet offers to initialize one there.
- **Project tabs**: IDE-style tool windows. Commit (`⌘0`) and Project (`⌘1`) on
  the left; Git log (`⌘9`), History, Stash, Console and Terminal (`⌥F12`) at the
  bottom; the branch widget at the top. `⌘K` opens the commit window.
- **Menu bar icon**: every project's branch and changes; click one to open it.

| Key | Action |
|---|---|
| `⌘K` | Open the commit window for the current project |
| `⌘Enter` | Commit |
| `⌥⌘K` | Commit and Push |
| `⇧⌘K` | Push |
| `⌘T` | Update Project |
| `⌥⌘Z` | Rollback |
| `F6` | Move to another changelist |
| `⌘D` | Show diff |
| `⌘0` / `⌘9` / `⌘1` | Toggle the Commit / Git / Project tool window |
| `⌥F12` | Toggle the Terminal |
| `⇧⌘O` / `⌘E` / `⇧⌘F` | Go to File / Recent Files / Find in Files |
| `⌃V` | VCS operations popup |
| `Esc` | Close the commit window (the message draft is kept) |
| `↑ ↓ ← →` / `Space` | Move in the tree / expand-collapse / toggle checkbox |
| `F7` / `⇧F7` | Next / previous change in the diff |
| `⌘R` / `F5` | Refresh |

On Windows and Linux, `⌘` is `Ctrl`.

### Open the commit window from your editor

**GoLand / IntelliJ IDEA / other JetBrains IDEs**: Settings → Tools → External Tools → `+`:
- Program: `/Applications/quickcommit.app/Contents/MacOS/quickcommit` (or the full path to `bin/quickcommit` if you built it)
- Arguments: `commit $ProjectFileDir$`

Then bind it under Settings → Keymap → External Tools.

**VS Code / Cursor**: add a task to `.vscode/tasks.json` and bind
`workbench.action.tasks.runTask` to a key:

```json
{
  "version": "2.0.0",
  "tasks": [
    {
      "label": "QuickCommit",
      "type": "process",
      "command": "/full/path/to/bin/quickcommit",
      "args": ["commit", "${workspaceFolder}"],
      "presentation": { "reveal": "never" }
    }
  ]
}
```

**Terminal / AI agent sessions**: run `quickcommit commit .` after the agent
finishes. It prints the result when the window closes.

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

## FAQ

**Will it mess with what I already staged with `git add`?**
No. Commits go through a temporary index, and afterwards only the committed paths
are reset in your real index.

**Do pre-commit hooks, commit signing and credential helpers work?**
Yes. QuickCommit runs the `git` binary with your config.
The pre-commit hook sees exactly what is being committed, a partial selection
included, so put linters and formatters for any language there (directly or via
pre-commit, husky + lint-staged or lefthook). QuickCommit has no checks of its own. Credential prompts that
git would ask in a terminal appear as dialogs (via `GIT_ASKPASS`).

**Does it edit my code?**
No. Diffs and the file viewer are read-only. Rollback, shelve and conflict
resolution are git operations and always ask before discarding anything.

**Where are changelists and shelves stored?**
In `.git/quickcommit/` and your user config directory. Nothing is written into the working tree.

**Does it work on Windows and Linux?**
It builds there through Wails v3, and shortcuts use `Ctrl`. Day-to-day use and
testing happen on macOS; the Windows credential prompt is untested.

## Known limitations

- Changelists work per file, by design. To set part of a file aside, shelve the hunks or lines instead.
- Only modified files can be shelved in part; new and deleted files are shelved whole.
- Renamed, binary and submodule files commit as whole files.
- The merge tool doesn't handle delete/modify or binary conflicts (use Accept Yours / Theirs).
- Interactive rebase doesn't cross merge commits.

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

### Layout

```
main.go                  CLI, app, single instance, commit-only mode
core.go                  shared state: project list, open repos, watcher, events
services.go              registers one service per feature area (*service.go)
windowservice.go         main window, commit window, menu bar panel
internal/git/            git CLI wrapper: status, diff, commit, log, branches, blame, merge…
internal/changes/        changelists and shelf
internal/askpass/        credential prompts for git
internal/settings/       global settings
internal/project/        persisted project list and open tabs
internal/watch/          debounced file watching (FSEvents on macOS)
frontend/src/
  main.tsx               picks the view from the window URL
  views/                 MainApp (tabs), Home (cards), ProjectView, TrayPanel, CommitDialog
  components/            commit workspace, diff, log, branches, remote, files, history, conflicts, tools
  tree.ts, monaco.ts     change tree model; trimmed Monaco build
```

The feature spec, the design decisions made against current JetBrains IDEs and
the to-do list (in Chinese) are in
[docs/goland-git-features.md](docs/goland-git-features.md).

## Contributing

Issues and pull requests are welcome. Each git feature comes with tests in
`internal/git/` that run against real temporary repositories; please add one
with your change. QuickCommit copies JetBrains' interaction model only, not its
icons, colours or product names.

If QuickCommit saves you from opening an IDE just to commit, a ⭐ helps other
people find it.

---

<sub>Keywords: git GUI, git client, partial commit, commit hunks, commit selected
lines, git add -p alternative, JetBrains commit dialog, GoLand / IntelliJ Git
without the IDE, changelists, shelve, git shelve, menu bar git, macOS git client,
review AI code changes, Claude Code, Cursor, Codex, Copilot, Aider, Kiro, Wails,
Go, React, Monaco.</sub>
