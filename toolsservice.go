package main

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/checks"
	"quickcommit/internal/git"
)

// Events of the tools area.
const (
	EventConsole         = "console:commands" // batches of git commands that just ran
	EventAutoFetchFailed = "autofetch:failed" // the first failure of an auto-fetch streak
)

// AutoFetchFailure names the project whose background fetch failed.
type AutoFetchFailure struct {
	Root  string `json:"root"`
	Name  string `json:"name"`
	Error string `json:"error"`
}

func init() {
	application.RegisterEvent[[]git.CommandRecord](EventConsole)
	application.RegisterEvent[AutoFetchFailure](EventAutoFetchFailed)
}

// ToolsService covers stash, patches, worktrees, the git console, the
// before-commit checks and auto-fetch (M5).
type ToolsService struct {
	core *Core

	mu      sync.Mutex
	pending []git.CommandRecord
	stop    context.CancelFunc
}

// ServiceStartup streams the command log to the UI and starts auto-fetch.
func (s *ToolsService) ServiceStartup(ctx context.Context, _ application.ServiceOptions) error {
	ctx, s.stop = context.WithCancel(ctx)
	git.OnCommand(func(rec git.CommandRecord) {
		s.mu.Lock()
		s.pending = append(s.pending, rec)
		s.mu.Unlock()
	})
	go s.flushCommands(ctx)
	if !s.core.commitOnly {
		go (&autoFetcher{core: s.core}).run(ctx)
	}
	return nil
}

// ServiceShutdown stops the background work.
func (s *ToolsService) ServiceShutdown() error {
	if s.stop != nil {
		s.stop()
	}
	git.OnCommand(nil)
	return nil
}

// flushCommands sends the commands collected in the last 300 ms as one event.
func (s *ToolsService) flushCommands(ctx context.Context) {
	t := time.NewTicker(300 * time.Millisecond)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		s.mu.Lock()
		batch := s.pending
		s.pending = nil
		s.mu.Unlock()
		if len(batch) > 0 {
			emit(EventConsole, batch)
		}
	}
}

func inRoot(dir, root string) bool {
	return dir == root || strings.HasPrefix(dir, root+string(filepath.Separator))
}

// Commands returns the recent git commands run in this project, oldest first.
func (s *ToolsService) Commands(root string) []git.CommandRecord {
	out := []git.CommandRecord{}
	for _, rec := range git.RecentCommands() {
		if inRoot(rec.Dir, root) {
			out = append(out, rec)
		}
	}
	return out
}

// TestGit runs `<path> --version` ("" = git from PATH) and returns what it printed.
func (s *ToolsService) TestGit(ctx context.Context, path string) (string, error) {
	exe := strings.TrimSpace(path)
	if exe == "" {
		exe = "git"
	}
	ctx, cancel := context.WithTimeout(ctx, 10*time.Second)
	defer cancel()
	out, err := exec.CommandContext(ctx, exe, "--version").CombinedOutput()
	if err != nil {
		msg := strings.TrimSpace(string(out))
		if msg == "" {
			msg = err.Error()
		}
		return "", errors.New(msg)
	}
	v := strings.TrimSpace(string(out))
	if !strings.HasPrefix(v, "git version") {
		return "", fmt.Errorf("%s does not look like git: %q", exe, v)
	}
	return v, nil
}

// ---- stash ----

func (s *ToolsService) repo(ctx context.Context, root string) (*git.Repo, error) {
	return s.core.Repo(ctx, root)
}

func changed(r *git.Repo) { emit(EventRepoChanged, RepoEvent{Root: r.Root}) }

// Stashes lists the stash entries, newest first.
func (s *ToolsService) Stashes(ctx context.Context, root string) ([]git.Stash, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.Stashes(ctx)
}

// StashFiles lists the files a stash holds.
func (s *ToolsService) StashFiles(ctx context.Context, root, hash string) ([]git.StashFile, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.StashFiles(ctx, hash)
}

// StashCreate stashes the local changes; false means there was nothing to stash.
func (s *ToolsService) StashCreate(ctx context.Context, root string, opts git.StashOptions) (bool, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return false, err
	}
	defer changed(r)
	return r.StashPush(ctx, opts)
}

// StashApply applies (or pops) a stash, by its commit hash.
func (s *ToolsService) StashApply(ctx context.Context, root, hash string, pop, index bool) (*git.StashResult, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	defer changed(r)
	return r.StashApply(ctx, hash, pop, index)
}

// StashBranch applies a stash on a new branch made at its base commit.
func (s *ToolsService) StashBranch(ctx context.Context, root, hash, branch string) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	defer changed(r)
	return r.StashBranch(ctx, hash, branch)
}

// StashDrop deletes a stash.
func (s *ToolsService) StashDrop(ctx context.Context, root, hash string) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	defer changed(r)
	return r.StashDrop(ctx, hash)
}

// StashClear deletes every stash.
func (s *ToolsService) StashClear(ctx context.Context, root string) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	defer changed(r)
	return r.StashClear(ctx)
}

// ---- patches ----

// CreatePatch returns the patch text for local changes or commits.
func (s *ToolsService) CreatePatch(ctx context.Context, root string, opts git.PatchOptions) (string, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return "", err
	}
	return r.CreatePatch(ctx, opts)
}

// SavePatch asks where to save the patch and writes it. It returns the file
// written, or "" when the user cancels.
func (s *ToolsService) SavePatch(ctx context.Context, root string, opts git.PatchOptions) (string, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return "", err
	}
	patch, err := r.CreatePatch(ctx, opts)
	if err != nil {
		return "", err
	}
	name := filepath.Base(r.Root) + ".patch"
	if len(opts.Commits) == 1 && len(opts.Commits[0]) >= 7 {
		name = opts.Commits[0][:7] + ".patch"
	}
	path, err := application.Get().Dialog.SaveFile().
		SetFilename(name).
		SetDirectory(r.Root).
		CanCreateDirectories(true).
		SetMessage("Save the patch").
		SetButtonText("Save").
		PromptForSingleSelection()
	if err != nil || path == "" {
		return "", err
	}
	if err := os.WriteFile(path, []byte(patch), 0o644); err != nil {
		return "", err
	}
	return path, nil
}

// CopyPatch puts the patch on the clipboard.
func (s *ToolsService) CopyPatch(ctx context.Context, root string, opts git.PatchOptions) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	patch, err := r.CreatePatch(ctx, opts)
	if err != nil {
		return err
	}
	if !application.Get().Clipboard.SetText(patch) {
		return errors.New("could not copy to the clipboard")
	}
	return nil
}

// ChoosePatchFile asks for a patch file; "" when cancelled.
func (s *ToolsService) ChoosePatchFile(ctx context.Context, root string) (string, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return "", err
	}
	return application.Get().Dialog.OpenFile().
		CanChooseFiles(true).
		CanChooseDirectories(false).
		SetDirectory(r.Root).
		SetTitle("Apply Patch").
		SetButtonText("Choose").
		AddFilter("Patches", "*.patch;*.diff").
		AddFilter("All files", "*").
		PromptForSingleSelection()
}

// PatchSource is where Apply Patch reads from: a file or the clipboard.
type PatchSource struct {
	Path      string `json:"path"`
	Clipboard bool   `json:"clipboard"`
	ThreeWay  bool   `json:"threeWay"`
}

func readPatch(src PatchSource) ([]byte, error) {
	if src.Clipboard {
		text, ok := application.Get().Clipboard.Text()
		if !ok || strings.TrimSpace(text) == "" {
			return nil, errors.New("the clipboard has no text")
		}
		return []byte(text), nil
	}
	if src.Path == "" {
		return nil, errors.New("choose a patch file")
	}
	return os.ReadFile(src.Path)
}

// CheckPatch reports whether the patch would apply (`git apply --check`).
func (s *ToolsService) CheckPatch(ctx context.Context, root string, src PatchSource) (*git.ApplyResult, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	patch, err := readPatch(src)
	if err != nil {
		return nil, err
	}
	return r.ApplyPatch(ctx, patch, src.ThreeWay, true)
}

// ApplyPatch applies the patch to the working tree.
func (s *ToolsService) ApplyPatch(ctx context.Context, root string, src PatchSource) (*git.ApplyResult, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	patch, err := readPatch(src)
	if err != nil {
		return nil, err
	}
	defer changed(r)
	return r.ApplyPatch(ctx, patch, src.ThreeWay, false)
}

// ---- worktrees ----

// Worktrees lists the repository's working trees.
func (s *ToolsService) Worktrees(ctx context.Context, root string) ([]git.WorktreeInfo, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	return r.Worktrees(ctx)
}

// AddWorktree creates a working tree.
func (s *ToolsService) AddWorktree(ctx context.Context, root string, opts git.AddWorktreeOptions) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	defer changed(r)
	return RunOp(ctx, r.Root, "Adding worktree", func(ctx context.Context, _ func(string)) error {
		return r.AddWorktree(ctx, opts)
	})
}

// RemoveWorktree deletes a linked working tree (force: even with changes).
func (s *ToolsService) RemoveWorktree(ctx context.Context, root, path string, force bool) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	defer changed(r)
	return r.RemoveWorktree(ctx, path, force)
}

// PruneWorktrees forgets worktrees whose folders are gone.
func (s *ToolsService) PruneWorktrees(ctx context.Context, root string) error {
	r, err := s.repo(ctx, root)
	if err != nil {
		return err
	}
	return r.PruneWorktrees(ctx)
}

// ChooseFolder asks for a folder (for a new worktree); "" when cancelled.
func (s *ToolsService) ChooseFolder(ctx context.Context, root string) (string, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return "", err
	}
	return application.Get().Dialog.OpenFile().
		CanChooseFiles(false).
		CanChooseDirectories(true).
		CanCreateDirectories(true).
		SetDirectory(filepath.Dir(r.Root)).
		SetTitle("Worktree folder").
		SetButtonText("Choose").
		PromptForSingleSelection()
}

// ---- before-commit checks ----

// ChecksEnabled reports whether any before-commit check is switched on.
func (s *ToolsService) ChecksEnabled() bool {
	return checks.Enabled(s.core.settings.Get().Checks)
}

// CheckTools returns where each check's tool is installed ("" = not found),
// keyed gofmt, goimports, golangci-lint and go.
func (s *ToolsService) CheckTools() map[string]string {
	out := map[string]string{}
	for _, name := range []string{"gofmt", "goimports", "golangci-lint", "go"} {
		out[name] = checks.FindTool(name)
	}
	return out
}

// RunChecks runs the enabled before-commit checks on the files to commit.
func (s *ToolsService) RunChecks(ctx context.Context, root string, paths []string) (*checks.Result, error) {
	r, err := s.repo(ctx, root)
	if err != nil {
		return nil, err
	}
	opts := s.core.settings.Get().Checks
	var res *checks.Result
	err = RunOp(ctx, r.Root, "Before-commit checks", func(ctx context.Context, progress func(string)) error {
		var err error
		res, err = checks.Run(ctx, r.Root, paths, opts, progress)
		return err
	})
	return res, err
}
