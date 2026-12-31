package main

import (
	"context"
	"embed"
	"fmt"
	"log"
	"os"
	"path/filepath"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"quickcommit/internal/askpass"
	"quickcommit/internal/git"
	"quickcommit/internal/project"
	"quickcommit/internal/settings"
)

//go:embed all:frontend/dist
var assets embed.FS

//go:embed assets/tray-template.png
var trayIcon []byte

const usage = `Usage:
  quickcommit [path]          open the app; add and open the repository at path
  quickcommit commit [path]   only show the commit window for the repository at path (default .)
`

func main() {
	// git and ssh run `quickcommit askpass <prompt>` to ask for credentials.
	if len(os.Args) > 1 && os.Args[1] == askpass.Subcommand {
		os.Exit(askpass.Main(os.Args[2:], os.Stdout, os.Stderr))
	}
	args := os.Args[1:]
	if len(args) > 0 && (args[0] == "-h" || args[0] == "--help") {
		fmt.Print(usage)
		return
	}
	if len(args) > 0 && args[0] == "commit" {
		dir := "."
		if len(args) > 1 {
			dir = args[1]
		}
		runCommitOnly(dir)
		return
	}
	openPath := ""
	if len(args) > 0 && args[0] != "" && args[0][0] != '-' {
		openPath = args[0]
	}
	runMain(openPath)
}

func openStore() *project.Store {
	path, err := project.DefaultPath()
	if err != nil {
		log.Fatal(err)
	}
	store, err := project.Open(path)
	if err != nil {
		log.Fatalf("reading %s: %v", path, err)
	}
	return store
}

func openSettings() *settings.Store {
	path, err := project.DefaultPath()
	if err != nil {
		log.Fatal(err)
	}
	st, err := settings.Open(filepath.Join(filepath.Dir(path), "settings.json"))
	if err != nil {
		log.Fatalf("reading settings: %v", err)
	}
	return st
}

// runMain is the full app: home screen, project tabs and the menu bar panel.
func runMain(openPath string) {
	core := NewCore(openStore(), openSettings())
	ctx := context.Background()
	if openPath != "" {
		if abs, err := filepath.Abs(openPath); err == nil {
			openPath = abs
		}
		if root, err := core.AddProject(ctx, openPath); err == nil {
			core.OpenTab(root)
		} else {
			core.OpenFailed(openPath, err)
		}
	}

	app := application.New(application.Options{
		Name:        "QuickCommit",
		Description: "A Git client with a JetBrains-style workflow",
		Services: append([]application.Service{
			application.NewService(&ProjectService{core: core}),
			application.NewService(&GitService{core: core}),
			application.NewService(&WindowService{core: core}),
			application.NewService(&OpService{}),
			application.NewService(&SettingsService{core: core}),
		}, featureServices(core)...),
		Assets: application.AssetOptions{Handler: application.AssetFileServerFS(assets), Middleware: mediaMiddleware(core)},
		Mac:    application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: false},
		// Only the menu bar's Quit ends the app (quit.go).
		ShouldQuit: shouldQuit,
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID: "dev.local.quickcommit",
			OnSecondInstanceLaunch: func(data application.SecondInstanceData) {
				handleSecondInstance(core, data)
			},
		},
	})

	dockFollowsWindows = true
	newMainWindow(app)
	newTray(app, trayIcon)

	// Clicking the Dock icon brings the main window back after it was closed.
	app.Event.OnApplicationEvent(events.Mac.ApplicationShouldHandleReopen, func(*application.ApplicationEvent) {
		showMain()
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

// handleSecondInstance runs in the first instance when the command is run
// again: `quickcommit path` opens that project, `quickcommit commit path`
// opens its commit window.
func handleSecondInstance(core *Core, data application.SecondInstanceData) {
	args := data.Args
	if len(args) > 0 {
		args = args[1:] // drop the program name
	}
	abs := func(p string) string {
		if filepath.IsAbs(p) {
			return p
		}
		return filepath.Join(data.WorkingDir, p)
	}
	ctx := context.Background()
	switch {
	case len(args) > 0 && args[0] == "commit":
		dir := data.WorkingDir
		if len(args) > 1 {
			dir = abs(args[1])
		}
		r, err := git.Open(ctx, dir)
		if err != nil {
			log.Print(err)
			return
		}
		core.Allow(r.Root)
		application.InvokeAsync(func() { openCommitDialog(r.Root) })
	case len(args) > 0 && args[0] != "" && args[0][0] != '-':
		path := abs(args[0])
		root, err := core.AddProject(ctx, path)
		if err != nil {
			application.InvokeAsync(showMain)
			core.OpenFailed(path, err)
			return
		}
		ws := &WindowService{core: core}
		application.InvokeAsync(func() { ws.ShowProject(root) })
	default:
		application.InvokeAsync(showMain)
	}
}

// runCommitOnly is the classic modal commit dialog on its own, for an IDE's
// external-tool hook: it prints the commit summary and exits when closed.
func runCommitOnly(dir string) {
	r, err := git.Open(context.Background(), dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	core := NewCore(openStore(), openSettings())
	core.commitOnly = true
	core.Allow(r.Root)

	app := application.New(application.Options{
		Name:        "QuickCommit",
		Description: "Commit dialog",
		Services: append([]application.Service{
			application.NewService(&ProjectService{core: core}),
			application.NewService(&GitService{core: core, printCommits: true}),
			application.NewService(&WindowService{core: core}),
			application.NewService(&OpService{}),
			application.NewService(&SettingsService{core: core}),
		}, featureServices(core)...),
		Assets: application.AssetOptions{Handler: application.AssetFileServerFS(assets), Middleware: mediaMiddleware(core)},
		Mac:    application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: true},
	})
	openCommitDialog(r.Root)
	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
