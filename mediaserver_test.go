package main

import (
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"quickcommit/internal/project"
	"quickcommit/internal/settings"
)

func TestServeMedia(t *testing.T) {
	os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	if err := os.WriteFile(filepath.Join(dir, "clip.mp4"), []byte("0123456789"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "logo.svg"), []byte("<svg/>"), 0o644); err != nil {
		t.Fatal(err)
	}
	store, err := project.Open(filepath.Join(t.TempDir(), "projects.json"))
	if err != nil {
		t.Fatal(err)
	}
	prefs, err := settings.Open(filepath.Join(t.TempDir(), "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	core := NewCore(store, prefs)
	defer core.Stop()
	core.Allow(dir)
	assets := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("asset")) })
	h := mediaMiddleware(core)(assets)

	get := func(root, path string, header map[string]string) *httptest.ResponseRecorder {
		q := url.Values{"root": {root}, "rev": {"WORKTREE"}, "path": {path}}
		req := httptest.NewRequest(http.MethodGet, MediaPath+"?"+q.Encode(), nil)
		for k, v := range header {
			req.Header.Set(k, v)
		}
		w := httptest.NewRecorder()
		h.ServeHTTP(w, req)
		return w
	}

	if w := get(dir, "clip.mp4", nil); w.Code != 200 || w.Body.String() != "0123456789" || w.Header().Get("Content-Type") != "video/mp4" {
		t.Errorf("whole file: %d %q %q", w.Code, w.Body.String(), w.Header().Get("Content-Type"))
	}
	if w := get(dir, "clip.mp4", map[string]string{"Range": "bytes=2-4"}); w.Code != http.StatusPartialContent || w.Body.String() != "234" {
		t.Errorf("range: %d %q", w.Code, w.Body.String())
	}
	if w := get(dir, "logo.svg", nil); w.Code != 200 || w.Header().Get("Content-Security-Policy") == "" {
		t.Errorf("svg: %d, CSP %q", w.Code, w.Header().Get("Content-Security-Policy"))
	}
	if w := get(dir, "missing.png", nil); w.Code != http.StatusNotFound {
		t.Errorf("missing: %d", w.Code)
	}
	if w := get(t.TempDir(), "clip.mp4", nil); w.Code != http.StatusForbidden {
		t.Errorf("project not open: %d", w.Code)
	}
	// Everything else is the app.
	req := httptest.NewRequest(http.MethodGet, "/index.html", nil)
	w := httptest.NewRecorder()
	h.ServeHTTP(w, req)
	if w.Body.String() != "asset" {
		t.Errorf("assets: %q", w.Body.String())
	}
}
