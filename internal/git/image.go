package git

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path"
	"path/filepath"
	"strings"
)

// MaxImageBytes is the largest image the Markdown preview will show.
const MaxImageBytes = 10 << 20

var imageTypes = map[string]string{
	".png":  "image/png",
	".jpg":  "image/jpeg",
	".jpeg": "image/jpeg",
	".gif":  "image/gif",
	".webp": "image/webp",
	".avif": "image/avif",
	".bmp":  "image/bmp",
	".ico":  "image/x-icon",
	".svg":  "image/svg+xml",
}

// ImageAt reads an image of the repository as it is at rev (or Worktree) and
// returns it as a data: URL, for the Markdown preview. Only image file types
// are read; symlinks on disk are not followed.
func (r *Repo) ImageAt(ctx context.Context, rev, p string) (string, error) {
	if !filepath.IsLocal(filepath.FromSlash(p)) {
		return "", fmt.Errorf("path outside the repository: %q", p)
	}
	mime, ok := imageTypes[strings.ToLower(path.Ext(p))]
	if !ok {
		return "", fmt.Errorf("not an image: %q", p)
	}
	var b []byte
	if rev == Worktree {
		full := filepath.Join(r.Root, filepath.FromSlash(p))
		info, err := os.Lstat(full)
		if errors.Is(err, fs.ErrNotExist) {
			return "", fmt.Errorf("%s does not exist", p)
		}
		if err != nil {
			return "", err
		}
		if !info.Mode().IsRegular() {
			return "", fmt.Errorf("%s is not a regular file", p)
		}
		if info.Size() > MaxImageBytes {
			return "", fmt.Errorf("%s is too large", p)
		}
		if b, err = os.ReadFile(full); err != nil {
			return "", err
		}
	} else {
		if rev == "" || rev[0] == '-' {
			return "", fmt.Errorf("bad revision %q", rev)
		}
		out, err := r.Git(ctx, "cat-file", "blob", rev+":"+p)
		if err != nil {
			return "", fmt.Errorf("%s does not exist at %s", p, rev)
		}
		b = out
	}
	if len(b) > MaxImageBytes {
		return "", fmt.Errorf("%s is too large", p)
	}
	return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(b), nil
}
