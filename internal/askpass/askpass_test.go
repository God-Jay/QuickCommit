package askpass

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"quickcommit/internal/git"
)

// The test binary doubles as the helper: the session's script runs it as
// `<test binary> askpass <prompt>`.
func TestMain(m *testing.M) {
	if len(os.Args) > 1 && os.Args[1] == Subcommand {
		os.Exit(Main(os.Args[2:], os.Stdout, os.Stderr))
	}
	os.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	os.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	os.Exit(m.Run())
}

func envValue(env []string, key string) string {
	for _, kv := range env {
		if v, ok := strings.CutPrefix(kv, key+"="); ok {
			return v
		}
	}
	return ""
}

func TestProtocol(t *testing.T) {
	var mu sync.Mutex
	var prompts []string
	s, err := Start(context.Background(), "", func(ctx context.Context, prompt string) (string, bool) {
		mu.Lock()
		prompts = append(prompts, prompt)
		mu.Unlock()
		if strings.HasPrefix(prompt, "Cancel") {
			return "", false
		}
		return "answer to " + prompt, true
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	sock, token := envValue(s.Env(), EnvSocket), envValue(s.Env(), EnvToken)
	if sock == "" || len(token) != 64 {
		t.Fatalf("env = %v", s.Env())
	}

	got, err := Ask(sock, token, "Username: ")
	if err != nil || got != "answer to Username: " {
		t.Fatalf("Ask = %q, %v", got, err)
	}
	if _, err := Ask(sock, token, "Cancel me"); !errors.Is(err, ErrCancelled) {
		t.Fatalf("cancel: err = %v", err)
	}
	// A wrong token never reaches the handler.
	if _, err := Ask(sock, strings.Repeat("0", 64), "Password: "); !errors.Is(err, ErrCancelled) {
		t.Fatalf("wrong token: err = %v", err)
	}
	mu.Lock()
	n := len(prompts)
	mu.Unlock()
	if n != 2 {
		t.Fatalf("handler saw %v", prompts)
	}
}

func TestCloseCancelsPendingPromptAndRemovesSocket(t *testing.T) {
	started := make(chan struct{})
	s, err := Start(context.Background(), "", func(ctx context.Context, prompt string) (string, bool) {
		close(started)
		<-ctx.Done()
		return "", false
	})
	if err != nil {
		t.Fatal(err)
	}
	sock, token := envValue(s.Env(), EnvSocket), envValue(s.Env(), EnvToken)
	done := make(chan error, 1)
	go func() {
		_, err := Ask(sock, token, "Password: ")
		done <- err
	}()
	<-started
	s.Close()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("pending prompt got an answer after Close")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("pending prompt not released by Close")
	}
	if _, err := os.Stat(sock); !os.IsNotExist(err) {
		t.Fatalf("socket still there: %v", err)
	}
	if _, err := Ask(sock, token, "x"); err == nil {
		t.Fatal("closed session still answers")
	}
}

func TestMainWithoutSession(t *testing.T) {
	t.Setenv(EnvSocket, "")
	var out, errOut bytes.Buffer
	if code := Main([]string{"Password: "}, &out, &errOut); code != 1 || out.Len() != 0 {
		t.Fatalf("code %d, out %q", code, out.String())
	}
}

func TestIsSecret(t *testing.T) {
	for prompt, want := range map[string]bool{
		"Username for 'https://example.com': ":                                  false,
		"Password for 'https://me@example.com': ":                               true,
		"Enter passphrase for key '/Users/me/.ssh/id_ed25519': ":                true,
		"Are you sure you want to continue connecting (yes/no)? ":               false,
		"Are you sure you want to continue connecting (yes/no/[fingerprint])? ": false,
	} {
		if IsSecret(prompt) != want {
			t.Errorf("IsSecret(%q) = %v", prompt, !want)
		}
	}
}

// TestGitUsesHelper runs real git: `git credential fill` asks for a username
// and password through GIT_ASKPASS, which must reach our handler, and the
// password must not appear in the git command log.
func TestGitUsesHelper(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("helper script is a shell script")
	}
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	const secret = "s3cr3t-Pa55"
	var prompts []string
	s, err := Start(context.Background(), exe, func(ctx context.Context, prompt string) (string, bool) {
		prompts = append(prompts, prompt)
		if IsSecret(prompt) {
			return secret, true
		}
		return "alice", true
	})
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()

	dir := t.TempDir()
	if out, err := exec.Command("git", "init", "-q", dir).CombinedOutput(); err != nil {
		t.Fatalf("git init: %v %s", err, out)
	}
	r, err := git.Open(context.Background(), dir)
	if err != nil {
		t.Fatal(err)
	}
	out, err := r.GitWith(context.Background(), s.Env(), []byte("protocol=https\nhost=example.com\n\n"), "credential", "fill")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(out), "username=alice\n") || !strings.Contains(string(out), "password="+secret+"\n") {
		t.Fatalf("credential fill output %q", out)
	}
	if len(prompts) != 2 || !strings.HasPrefix(prompts[0], "Username") || !strings.HasPrefix(prompts[1], "Password") {
		t.Fatalf("prompts = %q", prompts)
	}
	for _, rec := range git.RecentCommands() {
		if strings.Contains(strings.Join(rec.Args, " ")+rec.Stderr, secret) {
			t.Fatalf("secret leaked into the command log: %+v", rec)
		}
	}

	// Cancelling makes git fail instead of hanging.
	s2, err := Start(context.Background(), exe, func(ctx context.Context, prompt string) (string, bool) { return "", false })
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	if _, err := r.GitWith(context.Background(), s2.Env(), []byte("protocol=https\nhost=example.com\n\n"), "credential", "fill"); err == nil {
		t.Fatal("credential fill succeeded after cancel")
	}
}
