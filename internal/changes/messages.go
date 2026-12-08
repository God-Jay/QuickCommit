package changes

import (
	"encoding/json"
	"path/filepath"
	"strings"
)

// maxMessages is how many messages used in the app are remembered.
const maxMessages = 50

func messagesFile(gitDir string) string { return filepath.Join(Dir(gitDir), "messages.json") }

func jsonUnmarshal(b []byte, v any) error { return json.Unmarshal(b, v) }

// Messages returns the commit messages used in the app, newest first.
func Messages(gitDir string) []string {
	var list []string
	if readJSON(messagesFile(gitDir), &list) != nil || list == nil {
		return []string{}
	}
	return list
}

// RememberMessage puts msg at the top of the message history.
func RememberMessage(gitDir, msg string) error {
	msg = strings.TrimSpace(msg)
	if msg == "" {
		return nil
	}
	mu := lockFor(gitDir)
	mu.Lock()
	defer mu.Unlock()
	list := []string{msg}
	for _, m := range Messages(gitDir) {
		if m != msg && len(list) < maxMessages {
			list = append(list, m)
		}
	}
	return writeJSON(messagesFile(gitDir), list)
}

// MergeMessages joins app history and git log messages, without duplicates.
func MergeMessages(lists ...[]string) []string {
	out := []string{}
	seen := map[string]bool{}
	for _, l := range lists {
		for _, m := range l {
			m = strings.TrimSpace(m)
			if m != "" && !seen[m] {
				seen[m] = true
				out = append(out, m)
			}
		}
	}
	return out
}
