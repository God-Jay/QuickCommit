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
	if err := st.Set(s); err != nil {
		t.Fatal(err)
	}
	st, _ = Open(path)
	if got := st.Get(); got.UpdateMethod != "rebase" || got.AutoFetchMinutes != 15 {
		t.Fatalf("reloaded = %+v", got)
	}
}

func TestThemeIsLightDarkOrSystem(t *testing.T) {
	st, err := Open(filepath.Join(t.TempDir(), "settings.json"))
	if err != nil {
		t.Fatal(err)
	}
	for in, want := range map[string]string{"dark": "dark", "light": "light", "": "", "purple": ""} {
		s := st.Get()
		s.Theme = in
		if err := st.Set(s); err != nil {
			t.Fatal(err)
		}
		if got := st.Get().Theme; got != want {
			t.Errorf("Theme %q saved as %q, want %q", in, got, want)
		}
	}
}
