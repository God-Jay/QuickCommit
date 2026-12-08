package main

import (
	"context"
	"strings"
	"time"
)

// autoFetcher fetches every project in the background every
// settings.AutoFetchMinutes. It is quiet on success; the first failure of
// a streak is reported with EventAutoFetchFailed.
type autoFetcher struct {
	core    *Core
	failing map[string]bool
}

// autoFetchCheck is how often the interval setting is looked at, so a
// change in the settings takes effect without a restart.
const autoFetchCheck = 20 * time.Second

func (a *autoFetcher) run(ctx context.Context) {
	a.failing = map[string]bool{}
	last := time.Now()
	t := time.NewTicker(autoFetchCheck)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
		minutes := a.core.settings.Get().AutoFetchMinutes
		if minutes <= 0 {
			// Off: start counting when it's switched on.
			last = time.Now()
			continue
		}
		if time.Since(last) < time.Duration(minutes)*time.Minute {
			continue
		}
		a.fetchAll(ctx)
		last = time.Now()
	}
}

func (a *autoFetcher) fetchAll(ctx context.Context) {
	for _, p := range a.core.store.List() {
		if ctx.Err() != nil {
			return
		}
		err := a.fetch(ctx, p.Root)
		if err == nil {
			delete(a.failing, p.Root)
			continue
		}
		if ctx.Err() != nil {
			return
		}
		if !a.failing[p.Root] {
			a.failing[p.Root] = true
			emit(EventAutoFetchFailed, AutoFetchFailure{Root: p.Root, Name: p.Name, Error: err.Error()})
		}
	}
}

func (a *autoFetcher) fetch(ctx context.Context, root string) error {
	r, err := a.core.Repo(ctx, root)
	if err != nil {
		return err
	}
	// Nothing to fetch from: not an error.
	if out, err := r.Git(ctx, "remote"); err != nil || strings.TrimSpace(string(out)) == "" {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, 5*time.Minute)
	defer cancel()
	return RunOp(ctx, r.Root, "Auto-fetch", func(ctx context.Context, progress func(string)) error {
		_, err := r.GitProgress(ctx, nil, progress, "fetch", "--all", "--progress")
		return err
	})
}
