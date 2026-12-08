package watch

import (
	"time"

	"github.com/fsnotify/fsevents"
)

// start uses FSEvents: one recursive stream per repository, cheap even for
// huge trees (kqueue would need a file descriptor per file).
func start(r *repo, emit func(path string)) (func(), error) {
	paths := []string{r.realRoot}
	if _, inside := under(r.realRoot, r.realGitDir); !inside {
		paths = append(paths, r.realGitDir)
	}
	es := &fsevents.EventStream{
		Paths:   paths,
		Latency: 50 * time.Millisecond,
		Flags:   fsevents.FileEvents,
	}
	if err := es.Start(); err != nil {
		return nil, err
	}
	done := make(chan struct{})
	go func() {
		for {
			select {
			case <-done:
				return
			case batch, ok := <-es.Events:
				if !ok {
					return
				}
				for _, ev := range batch {
					// FSEvents paths come without the leading slash on some versions.
					p := ev.Path
					if len(p) > 0 && p[0] != '/' {
						p = "/" + p
					}
					emit(p)
				}
			}
		}
	}()
	return func() {
		close(done)
		es.Stop()
	}, nil
}
