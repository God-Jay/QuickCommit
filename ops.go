package main

import (
	"context"
	"sync"
	"sync/atomic"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
)

// Long-running operations (fetch, push, pull, clone, rebase …) report
// progress through these events so the UI can show a strip with a Cancel
// button while the binding call is still running.
const (
	EventOpStart    = "op:start"
	EventOpProgress = "op:progress"
	EventOpDone     = "op:done"
)

// OpEvent describes a running or finished operation.
type OpEvent struct {
	ID    int64  `json:"id"`
	Root  string `json:"root"` // "" for operations not tied to a project (clone)
	Title string `json:"title"`
	Line  string `json:"line,omitempty"`  // latest progress line
	Error string `json:"error,omitempty"` // set on op:done when it failed
}

func init() {
	application.RegisterEvent[OpEvent](EventOpStart)
	application.RegisterEvent[OpEvent](EventOpProgress)
	application.RegisterEvent[OpEvent](EventOpDone)
}

type ops struct {
	next    atomic.Int64
	mu      sync.Mutex
	cancels map[int64]context.CancelFunc
}

var runningOps = &ops{cancels: map[int64]context.CancelFunc{}}

// RunOp runs fn as a cancellable operation and reports its progress. Use it
// for anything that can take more than a second; progress lines are
// throttled to ~10 per second.
//
//	err := RunOp(ctx, root, "Fetching", func(ctx context.Context, progress func(string)) error {
//		_, err := repo.GitProgress(ctx, nil, progress, "fetch", "--all", "--progress")
//		return err
//	})
func RunOp(ctx context.Context, root, title string, fn func(ctx context.Context, progress func(string)) error) error {
	id := runningOps.next.Add(1)
	ctx, cancel := context.WithCancel(ctx)
	runningOps.mu.Lock()
	runningOps.cancels[id] = cancel
	runningOps.mu.Unlock()
	defer func() {
		cancel()
		runningOps.mu.Lock()
		delete(runningOps.cancels, id)
		runningOps.mu.Unlock()
	}()

	emit(EventOpStart, OpEvent{ID: id, Root: root, Title: title})
	var mu sync.Mutex
	var last time.Time
	progress := func(line string) {
		mu.Lock()
		defer mu.Unlock()
		if time.Since(last) < 100*time.Millisecond {
			return
		}
		last = time.Now()
		emit(EventOpProgress, OpEvent{ID: id, Root: root, Title: title, Line: line})
	}
	err := fn(ctx, progress)
	done := OpEvent{ID: id, Root: root, Title: title}
	if err != nil {
		done.Error = err.Error()
		if ctx.Err() == context.Canceled {
			done.Error = "cancelled"
		}
	}
	emit(EventOpDone, done)
	return err
}

// OpService lets the frontend cancel a running operation.
type OpService struct{}

// Cancel stops the operation with this id, if it is still running.
func (OpService) Cancel(id int64) {
	runningOps.mu.Lock()
	cancel := runningOps.cancels[id]
	runningOps.mu.Unlock()
	if cancel != nil {
		cancel()
	}
}
