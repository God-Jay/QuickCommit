package main

import (
	"embed"
	"log"
	"os"

	"github.com/wailsapp/wails/v3/pkg/application"
)

//go:embed all:frontend/dist
var assets embed.FS

// Usage: quickcommit [path]
//
// The repository is the one containing path, else $QUICKCOMMIT_REPO, else the
// current directory. If none of them is a repository, the window offers a
// folder picker.
func main() {
	startDir := "."
	if len(os.Args) > 1 && os.Args[1] != "" && os.Args[1][0] != '-' {
		startDir = os.Args[1]
	} else if env := os.Getenv("QUICKCOMMIT_REPO"); env != "" {
		startDir = env
	}

	app := application.New(application.Options{
		Name:        "QuickCommit",
		Description: "A modal commit dialog for git",
		Services: []application.Service{
			application.NewService(NewGitService(startDir)),
		},
		Assets: application.AssetOptions{
			Handler: application.AssetFileServerFS(assets),
		},
		Mac: application.MacOptions{
			ApplicationShouldTerminateAfterLastWindowClosed: true,
		},
	})

	app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:            "Commit Changes",
		Width:            1200,
		Height:           780,
		MinWidth:         760,
		MinHeight:        480,
		BackgroundColour: application.NewRGB(30, 31, 34),
		URL:              "/",
	})

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}
