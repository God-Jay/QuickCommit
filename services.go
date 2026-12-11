package main

import "github.com/wailsapp/wails/v3/pkg/application"

// featureServices lists the services each feature area adds. Keep one line
// per service inside its own section so parallel work merges cleanly.
func featureServices(core *Core) []application.Service {
	_ = core
	return []application.Service{
		// --- Local changes: partial commit, rollback, changelists, shelve (M1) ---
		application.NewService(&ChangesService{core: core}),

		// --- Log and history operations (M2.1, M2.2) ---
		application.NewService(NewLogService(core)),

		// --- Branches, remotes, fetch/pull/push (M2.3–M2.5) ---
		application.NewService(&BranchService{core: core}),
		application.NewService(&RemoteService{core: core}),

		// --- File history, annotate, project files (M3.1, M3.2, M4) ---
		application.NewService(&FilesService{core: core}),
		application.NewService(&HistoryService{core: core}),

		// --- Conflicts, stash, patches, command log, worktrees, settings (M3.3, M5) ---
		application.NewService(&ConflictService{core: core}),
		application.NewService(&ToolsService{core: core}),
		application.NewService(NewTerminalService(core)),
	}
}
