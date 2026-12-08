// Package askpass lets git (and ssh) ask the user for a username, password
// or passphrase through the app's own UI.
//
// For one git run the app starts a Session: a unix socket in a private
// temporary directory plus a random token. The git process gets
// GIT_ASKPASS / SSH_ASKPASS pointing at a tiny script that runs
// `quickcommit askpass <prompt>`; that helper (Main) connects to the socket
// named in its environment, sends the token and the prompt, and prints the
// answer for git to read. The socket path and token exist only in that git
// process's environment, so nothing else can ask (or answer) through it.
//
// Answers travel only over the socket and the helper's stdout, never in
// command-line arguments or stderr, so they never reach the git command log.
package askpass

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Environment variables the helper reads.
const (
	EnvSocket = "QUICKCOMMIT_ASKPASS_SOCKET"
	EnvToken  = "QUICKCOMMIT_ASKPASS_TOKEN"
)

// Subcommand is the first argument that makes the binary act as the helper.
const Subcommand = "askpass"

type request struct {
	Token  string `json:"token"`
	Prompt string `json:"prompt"`
}

type response struct {
	OK     bool   `json:"ok"`
	Answer string `json:"answer,omitempty"`
}

// Handler answers one prompt. ok=false means the user cancelled. It must
// return when ctx is done.
type Handler func(ctx context.Context, prompt string) (answer string, ok bool)

// Session serves prompts for one git run. Close it when the run ends.
type Session struct {
	dir     string
	sock    string
	token   string
	script  string
	ln      net.Listener
	handler Handler
	ctx     context.Context
	cancel  context.CancelFunc

	ask   sync.Mutex // one prompt at a time
	once  sync.Once
	mu    sync.Mutex
	conns map[net.Conn]struct{}
	wg    sync.WaitGroup
}

// Start listens for prompts. exe is the app binary (os.Executable()); the
// helper script runs it as `exe askpass <prompt>`. The session ends when
// ctx is done or Close is called.
func Start(ctx context.Context, exe string, h Handler) (*Session, error) {
	dir, err := os.MkdirTemp("", "qc-askpass-")
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(dir, 0o700); err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	tok := make([]byte, 32)
	if _, err := rand.Read(tok); err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	s := &Session{dir: dir, sock: filepath.Join(dir, "s"), token: hex.EncodeToString(tok), handler: h, conns: map[net.Conn]struct{}{}}
	if exe != "" {
		if s.script, err = writeScript(dir, exe); err != nil {
			os.RemoveAll(dir)
			return nil, err
		}
	}
	s.ln, err = net.Listen("unix", s.sock)
	if err != nil {
		os.RemoveAll(dir)
		return nil, err
	}
	s.ctx, s.cancel = context.WithCancel(ctx)
	s.wg.Add(1)
	go s.serve()
	go func() {
		<-s.ctx.Done()
		s.shutdown()
	}()
	return s, nil
}

// writeScript writes the program git and ssh run: they call it with the
// prompt as the only argument and can't pass our subcommand themselves.
func writeScript(dir, exe string) (string, error) {
	if runtime.GOOS == "windows" {
		p := filepath.Join(dir, "askpass.cmd")
		return p, os.WriteFile(p, []byte("@\""+exe+"\" "+Subcommand+" %*\r\n"), 0o700)
	}
	p := filepath.Join(dir, "askpass.sh")
	quoted := "'" + strings.ReplaceAll(exe, "'", `'\''`) + "'"
	return p, os.WriteFile(p, []byte("#!/bin/sh\nexec "+quoted+" "+Subcommand+" \"$@\"\n"), 0o700)
}

// Env is the environment to add to the git command.
func (s *Session) Env() []string {
	env := []string{EnvSocket + "=" + s.sock, EnvToken + "=" + s.token}
	if s.script != "" {
		env = append(env,
			"GIT_ASKPASS="+s.script,
			"SSH_ASKPASS="+s.script,
			"SSH_ASKPASS_REQUIRE=force",
			"GIT_TERMINAL_PROMPT=0",
		)
	}
	return env
}

// Close stops the session: pending prompts are cancelled and the socket is removed.
func (s *Session) Close() {
	s.cancel()
	s.shutdown()
}

func (s *Session) shutdown() {
	s.once.Do(func() {
		s.ln.Close()
		s.mu.Lock()
		for c := range s.conns {
			c.Close()
		}
		s.mu.Unlock()
		s.wg.Wait()
		os.RemoveAll(s.dir)
	})
}

func (s *Session) serve() {
	defer s.wg.Done()
	for {
		c, err := s.ln.Accept()
		if err != nil {
			return
		}
		s.mu.Lock()
		if s.ctx.Err() != nil {
			s.mu.Unlock()
			c.Close()
			return
		}
		s.conns[c] = struct{}{}
		s.wg.Add(1)
		s.mu.Unlock()
		go func() {
			defer s.wg.Done()
			s.handle(c)
			s.mu.Lock()
			delete(s.conns, c)
			s.mu.Unlock()
			c.Close()
		}()
	}
}

func (s *Session) handle(c net.Conn) {
	c.SetReadDeadline(time.Now().Add(10 * time.Second))
	line, err := bufio.NewReader(io.LimitReader(c, 64<<10)).ReadBytes('\n')
	if err != nil {
		return
	}
	c.SetReadDeadline(time.Time{})
	var req request
	if json.Unmarshal(line, &req) != nil || subtle.ConstantTimeCompare([]byte(req.Token), []byte(s.token)) != 1 {
		json.NewEncoder(c).Encode(response{OK: false})
		return
	}
	s.ask.Lock()
	answer, ok := "", false
	if s.ctx.Err() == nil {
		answer, ok = s.handler(s.ctx, req.Prompt)
	}
	s.ask.Unlock()
	json.NewEncoder(c).Encode(response{OK: ok, Answer: answer})
}

// ErrCancelled is returned by Ask when the user cancelled the prompt.
var ErrCancelled = errors.New("cancelled")

// Ask sends one prompt to the session at sock and returns the answer.
func Ask(sock, token, prompt string) (string, error) {
	c, err := net.DialTimeout("unix", sock, 5*time.Second)
	if err != nil {
		return "", err
	}
	defer c.Close()
	b, _ := json.Marshal(request{Token: token, Prompt: prompt})
	if _, err := c.Write(append(b, '\n')); err != nil {
		return "", err
	}
	line, err := bufio.NewReader(c).ReadBytes('\n')
	if err != nil {
		return "", err
	}
	var resp response
	if err := json.Unmarshal(line, &resp); err != nil {
		return "", err
	}
	if !resp.OK {
		return "", ErrCancelled
	}
	return resp.Answer, nil
}

// Main is the helper: `quickcommit askpass <prompt>`. It prints the answer
// to stdout and returns the exit code (1 when cancelled or on any error).
func Main(args []string, stdout, stderr io.Writer) int {
	sock, token := os.Getenv(EnvSocket), os.Getenv(EnvToken)
	if sock == "" || token == "" {
		fmt.Fprintln(stderr, "quickcommit askpass: not started by QuickCommit")
		return 1
	}
	prompt := strings.Join(args, " ")
	answer, err := Ask(sock, token, prompt)
	if err != nil {
		if !errors.Is(err, ErrCancelled) {
			fmt.Fprintln(stderr, "quickcommit askpass:", err)
		}
		return 1
	}
	fmt.Fprintln(stdout, answer)
	return 0
}

// IsSecret reports whether a prompt asks for something to mask on screen.
func IsSecret(prompt string) bool {
	p := strings.ToLower(prompt)
	for _, w := range []string{"password", "passphrase", "token", "pin", "secret"} {
		if strings.Contains(p, w) {
			return true
		}
	}
	return false
}
