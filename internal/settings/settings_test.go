package settings

import (
	"path/filepath"
	"testing"
)

func TestSettings(t *testing.T) {
	path := filepath.Join(t.TempDir(), "settings.json")
	st, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if s := st.Get(); s.UpdateMethod != "merge" || !s.IsProtected("main") {
		t.Fatalf("defaults = %+v", s)
	}
	s := st.Get()
	s.UpdateMethod = "rebase"
	s.AutoFetchMinutes = 15
	s.Checks.Gofmt = true
	if err := st.Set(s); err != nil {
		t.Fatal(err)
	}
	st, _ = Open(path)
	if got := st.Get(); got.UpdateMethod != "rebase" || got.AutoFetchMinutes != 15 || !got.Checks.Gofmt {
		t.Fatalf("reloaded = %+v", got)
	}
}
