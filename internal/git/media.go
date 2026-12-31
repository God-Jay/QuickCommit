package git

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// MaxBlobMediaBytes is the largest file read from a revision for the media
// viewer: it is held in memory, unlike a file on disk.
const MaxBlobMediaBytes = 200 << 20

var mediaTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
	".svg":  "image/svg+xml",
	".pdf":  "application/pdf",
	".mp3":  "audio/mpeg",
	".wav":  "audio/wav",
	".ogg":  "audio/ogg",
	".oga":  "audio/ogg",
	".m4a":  "audio/mp4",
	".aac":  "audio/aac",
	".flac": "audio/flac",
	".mp4":  "video/mp4",
	".m4v":  "video/mp4",
	".mov":  "video/quicktime",
	".webm": "video/webm",
	".ogv":  "video/ogg",
}

// MediaType is the MIME type of a file the media viewer shows, by extension,
// or "" for other files.
func MediaType(p string) string {
	return mediaTypes[strings.ToLower(path.Ext(p))]
}

// ErrMediaNotFound is returned by MediaAt for a file that doesn't exist.
var ErrMediaNotFound = errors.New("no such file")

// Media is an image, PDF, audio or video file of the repository.
type Media struct {
	io.ReadSeeker
	Type    string
	ModTime time.Time
	close   func() error
}

func (m *Media) Close() error {
	if m.close == nil {
		return nil
	}
	return m.close()
}

// MediaAt opens a media file as it is at rev (or Worktree). Only media file
// types are opened, and only inside the repository: a symlink on disk may
// point elsewhere in it but not outside.
func (r *Repo) MediaAt(ctx context.Context, rev, p string) (*Media, error) {
	if !filepath.IsLocal(filepath.FromSlash(p)) {
		return nil, fmt.Errorf("path outside the repository: %q", p)
	}
	typ := MediaType(p)
	if typ == "" {
		return nil, fmt.Errorf("not a media file: %q", p)
	}
	if rev == Worktree {
		return r.worktreeMedia(p, typ)
	}
	if rev == "" || rev[0] == '-' {
		return nil, fmt.Errorf("bad revision %q", rev)
	}
	obj := rev + ":" + p
	out, err := r.Git(ctx, "cat-file", "-s", obj)
	if err != nil {
		return nil, ErrMediaNotFound
	}
	size, err := strconv.ParseInt(strings.TrimSpace(string(out)), 10, 64)
	if err != nil {
		return nil, err
	}
	if size > MaxBlobMediaBytes {
		return nil, fmt.Errorf("%s is too large to show from a revision", p)
	}
	b, err := r.Git(ctx, "cat-file", "blob", obj)
	if err != nil {
		return nil, ErrMediaNotFound
	}
	return &Media{ReadSeeker: bytes.NewReader(b), Type: typ}, nil
}

func (r *Repo) worktreeMedia(p, typ string) (*Media, error) {
	full := filepath.Join(r.Root, filepath.FromSlash(p))
	real, err := filepath.EvalSymlinks(full)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, ErrMediaNotFound
	}
	if err != nil {
		return nil, err
	}
	root, err := filepath.EvalSymlinks(r.Root)
	if err != nil {
		return nil, err
	}
	if rel, err := filepath.Rel(root, real); err != nil || !filepath.IsLocal(rel) {
		return nil, fmt.Errorf("%s points outside the repository", p)
	}
	f, err := os.Open(real)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("%s is not a regular file", p)
	}
	return &Media{ReadSeeker: f, Type: typ, ModTime: info.ModTime(), close: f.Close}, nil
}
