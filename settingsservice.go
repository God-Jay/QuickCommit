package main

import (
	"github.com/wailsapp/wails/v3/pkg/application"

	"quickcommit/internal/git"
	"quickcommit/internal/settings"
)

// EventSettingsChanged is sent after the settings are saved.
const EventSettingsChanged = "settings:changed"

func init() {
	application.RegisterEvent[settings.Settings](EventSettingsChanged)
}

// SettingsService reads and saves the user's preferences.
type SettingsService struct{ core *Core }

func (s *SettingsService) Get() settings.Settings { return s.core.settings.Get() }

// Set saves the settings and applies the ones that take effect immediately.
func (s *SettingsService) Set(v settings.Settings) error {
	if err := s.core.settings.Set(v); err != nil {
		return err
	}
	git.SetExecutable(v.GitPath)
	emit(EventSettingsChanged, s.core.settings.Get())
	return nil
}
