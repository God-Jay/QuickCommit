package main

import (
	"errors"
	"net/http"

	"github.com/wailsapp/wails/v3/pkg/application"
	"quickcommit/internal/git"
)

// MediaPath is where the webview loads images, PDFs, audio and video of an
// open project: /qc-media?root=…&rev=…&path=… (rev "WORKTREE" for the file on
// disk). Streamed with Range support, so long videos seek without loading whole.
const MediaPath = "/qc-media"

// mediaMiddleware serves MediaPath in front of the app's assets.
func mediaMiddleware(core *Core) application.Middleware {
	return func(next http.Handler) http.Handler {
		return http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
			if req.URL.Path != MediaPath {
				next.ServeHTTP(w, req)
				return
			}
			serveMedia(core, w, req)
		})
	}
}

func serveMedia(core *Core, w http.ResponseWriter, req *http.Request) {
	if req.Method != http.MethodGet && req.Method != http.MethodHead {
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}
	q := req.URL.Query()
	root, rev, path := q.Get("root"), q.Get("rev"), q.Get("path")
	if rev == "" {
		rev = git.Worktree
	}
	// Only the projects the user opened.
	r, err := core.Repo(req.Context(), root)
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	m, err := r.MediaAt(req.Context(), rev, path)
	if errors.Is(err, git.ErrMediaNotFound) {
		http.Error(w, err.Error(), http.StatusNotFound)
		return
	}
	if err != nil {
		http.Error(w, err.Error(), http.StatusForbidden)
		return
	}
	defer m.Close()
	h := w.Header()
	h.Set("Content-Type", m.Type)
	h.Set("X-Content-Type-Options", "nosniff")
	// Files at a revision never change; the one on disk is checked each time.
	h.Set("Cache-Control", "no-cache")
	if m.Type == "image/svg+xml" {
		// An SVG opened as a document must not run its scripts in the app.
		h.Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox")
	}
	http.ServeContent(w, req, "", m.ModTime, m)
}
