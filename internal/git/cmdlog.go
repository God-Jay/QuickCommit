package git

import (
	"os/exec"
	"slices"
	"sync"
	"time"
)

// CommandRecord is one git invocation, for the Git command log (M5).
type CommandRecord struct {
	Time       int64    `json:"time"` // start, Unix milliseconds
	Dir        string   `json:"dir"`
	Args       []string `json:"args"`
	DurationMs int64    `json:"durationMs"`
	ExitCode   int      `json:"exitCode"`
	Stderr     string   `json:"stderr"` // truncated
}

const (
	maxRecords   = 1000
	maxStderrLen = 4000
)

var (
	logMu    sync.Mutex
	records  []CommandRecord
	onRecord func(CommandRecord)
)

// OnCommand sets a callback run after every git command (e.g. to push it to
// the UI). It must not block.
func OnCommand(fn func(CommandRecord)) {
	logMu.Lock()
	onRecord = fn
	logMu.Unlock()
}

// RecentCommands returns the last commands run, oldest first.
func RecentCommands() []CommandRecord {
	logMu.Lock()
	defer logMu.Unlock()
	return slices.Clone(records)
}

func record(dir string, args []string, start time.Time, cmd *exec.Cmd, err error, stderr string) {
	code := 0
	if err != nil {
		code = -1
		if cmd.ProcessState != nil {
			code = cmd.ProcessState.ExitCode()
		}
	}
	if len(stderr) > maxStderrLen {
		stderr = stderr[:maxStderrLen] + "…"
	}
	rec := CommandRecord{
		Time:       start.UnixMilli(),
		Dir:        dir,
		Args:       slices.Clone(args),
		DurationMs: time.Since(start).Milliseconds(),
		ExitCode:   code,
		Stderr:     stderr,
	}
	logMu.Lock()
	records = append(records, rec)
	if len(records) > maxRecords {
		records = slices.Delete(records, 0, len(records)-maxRecords)
	}
	fn := onRecord
	logMu.Unlock()
	if fn != nil {
		fn(rec)
	}
}
