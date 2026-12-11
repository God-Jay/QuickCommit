package main

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"

	"github.com/creack/pty"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Events the Terminal tool window listens to. They go only to the window
// that started the session.
const (
	EventTerminalOutput = "terminal:output" // bytes the shell wrote
	EventTerminalExit   = "terminal:exit"   // the shell ended
)

// TerminalOutput is a batch of what a terminal session printed.
type TerminalOutput struct {
	ID   string `json:"id"`
	Data string `json:"data"` // base64: a batch can end inside a UTF-8 sequence
}

// TerminalExit says a session's shell ended.
type TerminalExit struct {
	ID   string `json:"id"`
	Code int    `json:"code"`
}

func init() {
	application.RegisterEvent[TerminalOutput](EventTerminalOutput)
	application.RegisterEvent[TerminalExit](EventTerminalExit)
}

const (
	// Output is batched for up to termBatchDelay or termBatchMax bytes, so a
	// busy command sends a few events per frame rather than one per read.
	termBatchDelay = 4 * time.Millisecond
	termBatchMax   = 128 << 10
	// Reading pauses while this much sent output is not yet acknowledged
	// (Ack), so `yes` can't flood the webview.
	termMaxUnacked = 1 << 20
)

// TerminalService runs the shells of the Terminal tool window, each in a
// pseudo-terminal.
type TerminalService struct {
	core *Core

	mu       sync.Mutex
	sessions map[string]*termSession
}

func NewTerminalService(core *Core) *TerminalService {
	return &TerminalService{core: core, sessions: map[string]*termSession{}}
}

type termSession struct {
	id     string
	pty    *os.File
	cmd    *exec.Cmd
	window application.Window
	done   chan struct{} // closed once the shell has exited

	mu      sync.Mutex
	cond    *sync.Cond
	unacked int
	closed  bool
}

// Start runs the user's login shell in a new session with the id the UI chose,
// in the folder of path (see terminalDir; "" is the repository root), and
// returns that folder.
func (s *TerminalService) Start(ctx context.Context, id, root, path string, cols, rows int) (string, error) {
	if id == "" {
		return "", errors.New("missing session id")
	}
	r, err := s.core.Repo(ctx, root)
	if err != nil {
		return "", err
	}
	dir, err := terminalDir(r.Root, path)
	if err != nil {
		return "", err
	}
	window, _ := ctx.Value(application.WindowKey).(application.Window)
	if window == nil {
		return "", errors.New("no window to show the terminal in")
	}

	s.mu.Lock()
	_, taken := s.sessions[id]
	s.mu.Unlock()
	if taken {
		return "", fmt.Errorf("terminal session %q already exists", id)
	}

	shell := userShell()
	cmd := exec.Command(shell, "-l") // a login shell reads the profile, so PATH is the user's
	cmd.Dir = dir
	cmd.Env = terminalEnv()
	f, err := pty.StartWithSize(cmd, termSize(cols, rows))
	if err != nil {
		return "", fmt.Errorf("start %s: %w", shell, err)
	}
	ts := &termSession{id: id, pty: f, cmd: cmd, window: window, done: make(chan struct{})}
	ts.cond = sync.NewCond(&ts.mu)

	s.mu.Lock()
	if _, taken := s.sessions[id]; taken { // started meanwhile
		s.mu.Unlock()
		f.Close()
		cmd.Process.Kill()
		go cmd.Wait()
		return "", fmt.Errorf("terminal session %q already exists", id)
	}
	s.sessions[id] = ts
	s.mu.Unlock()
	go s.run(ts)
	return dir, nil
}

// Write sends keystrokes or pasted text to a session.
func (s *TerminalService) Write(id, data string) error {
	ts := s.session(id)
	if ts == nil {
		return fmt.Errorf("no terminal session %q", id)
	}
	_, err := ts.pty.Write([]byte(data))
	return err
}

// Resize tells the shell the terminal's new size in characters.
func (s *TerminalService) Resize(id string, cols, rows int) error {
	ts := s.session(id)
	if ts == nil {
		return nil // ended meanwhile
	}
	return pty.Setsize(ts.pty, termSize(cols, rows))
}

// Ack says the UI has drawn n more bytes of a session's output.
func (s *TerminalService) Ack(id string, n int) {
	if ts := s.session(id); ts != nil {
		ts.mu.Lock()
		ts.unacked = max(0, ts.unacked-n)
		ts.cond.Broadcast()
		ts.mu.Unlock()
	}
}

// Close ends a session: its shell gets a hangup, as when a terminal window closes.
func (s *TerminalService) Close(id string) {
	if ts := s.session(id); ts != nil {
		ts.close()
	}
}

// CloseAll ends every session, e.g. those a reloaded page left behind.
func (s *TerminalService) CloseAll() {
	s.mu.Lock()
	list := make([]*termSession, 0, len(s.sessions))
	for _, ts := range s.sessions {
		list = append(list, ts)
	}
	s.mu.Unlock()
	for _, ts := range list {
		ts.close()
	}
}

// ServiceShutdown ends the shells when the app quits.
func (s *TerminalService) ServiceShutdown() error {
	s.CloseAll()
	return nil
}

func (s *TerminalService) session(id string) *termSession {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[id]
}

// run forwards a session's output until the shell ends, then reports the exit.
func (s *TerminalService) run(ts *termSession) {
	chunks := make(chan []byte, 64)
	go func() {
		defer close(chunks)
		buf := make([]byte, 32<<10)
		for {
			n, err := ts.pty.Read(buf)
			if n > 0 {
				chunks <- append([]byte(nil), buf[:n]...)
			}
			if err != nil {
				return // EOF, or EIO once the shell and its children are gone
			}
		}
	}()
	forwarded := make(chan struct{})
	go func() {
		defer close(forwarded)
		for c := range chunks {
			batch := c
			timer := time.NewTimer(termBatchDelay)
		collect:
			for len(batch) < termBatchMax {
				select {
				case more, ok := <-chunks:
					if !ok {
						break collect
					}
					batch = append(batch, more...)
				case <-timer.C:
					break collect
				}
			}
			timer.Stop()
			if !ts.waitForRoom(len(batch)) {
				continue // closed: drain without sending
			}
			ts.window.EmitEvent(EventTerminalOutput, TerminalOutput{ID: ts.id, Data: base64.StdEncoding.EncodeToString(batch)})
		}
	}()

	err := ts.cmd.Wait()
	close(ts.done)
	// A background job can keep the terminal open after the shell exits;
	// give the last output a moment, then stop reading.
	select {
	case <-forwarded:
	case <-time.After(300 * time.Millisecond):
	}
	ts.close()
	<-forwarded

	code := 0
	if err != nil {
		code = -1
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			code = exit.ExitCode()
		}
	}
	s.mu.Lock()
	delete(s.sessions, ts.id)
	s.mu.Unlock()
	ts.window.EmitEvent(EventTerminalExit, TerminalExit{ID: ts.id, Code: code})
}

// waitForRoom blocks while too much output is unacknowledged, then counts n
// more bytes as sent. It reports false once the session is closed.
func (ts *termSession) waitForRoom(n int) bool {
	ts.mu.Lock()
	defer ts.mu.Unlock()
	for ts.unacked > termMaxUnacked && !ts.closed {
		ts.cond.Wait()
	}
	if ts.closed {
		return false
	}
	ts.unacked += n
	return true
}

func (ts *termSession) close() {
	ts.mu.Lock()
	already := ts.closed
	ts.closed = true
	ts.cond.Broadcast()
	ts.mu.Unlock()
	if already {
		return
	}
	// Closing the controlling side hangs up the shell (SIGHUP); its reader
	// then ends. Kill it if it ignores the hangup.
	ts.pty.Close()
	go func() {
		select {
		case <-ts.done:
		case <-time.After(2 * time.Second):
			ts.cmd.Process.Kill()
		}
	}()
}

func termSize(cols, rows int) *pty.Winsize {
	return &pty.Winsize{Cols: uint16(min(max(cols, 2), 1000)), Rows: uint16(min(max(rows, 1), 1000))}
}

// userShell is the user's login shell.
func userShell() string {
	if sh := os.Getenv("SHELL"); sh != "" && filepath.IsAbs(sh) {
		return sh
	}
	if runtime.GOOS == "darwin" {
		return "/bin/zsh"
	}
	if _, err := os.Stat("/bin/bash"); err == nil {
		return "/bin/bash"
	}
	return "/bin/sh"
}

// terminalEnv is the app's environment with terminal settings for the shell.
// Apps started from Finder get no LANG, which leaves the shell in the C locale.
func terminalEnv() []string {
	drop := map[string]bool{"TERM": true, "COLORTERM": true, "TERM_PROGRAM": true, "TERM_PROGRAM_VERSION": true, "TERM_SESSION_ID": true}
	env := make([]string, 0, len(os.Environ())+4)
	hasLang := false
	for _, kv := range os.Environ() {
		k, _, _ := strings.Cut(kv, "=")
		if drop[k] {
			continue
		}
		if k == "LANG" || k == "LC_ALL" || k == "LC_CTYPE" {
			hasLang = true
		}
		env = append(env, kv)
	}
	env = append(env, "TERM=xterm-256color", "COLORTERM=truecolor", "TERM_PROGRAM=QuickCommit")
	if !hasLang {
		env = append(env, "LANG=en_US.UTF-8")
	}
	return env
}

// terminalDir is the folder under root to open a terminal in for path: path
// itself when it is a folder, else the folder that holds it. A deleted file
// opens the nearest folder above it that is still on disk.
func terminalDir(root, path string) (string, error) {
	root = filepath.Clean(root) // the walk up below stops at root
	full := root
	if path != "" {
		if !filepath.IsLocal(filepath.FromSlash(path)) {
			return "", fmt.Errorf("path outside the repository: %q", path)
		}
		full = filepath.Join(root, filepath.FromSlash(path))
	}
	for {
		info, err := os.Stat(full)
		if err == nil && info.IsDir() {
			return full, nil
		}
		if full == root {
			return "", fmt.Errorf("%s is not on disk", root)
		}
		full = filepath.Dir(full)
	}
}
