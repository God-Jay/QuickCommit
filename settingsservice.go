package main

import (
	"context"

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

// ServiceStartup applies the saved appearance before the first window shows.
func (s *SettingsService) ServiceStartup(context.Context, application.ServiceOptions) error {
	applyTheme(s.core.settings.Get().Theme)
	return nil
}

func (s *SettingsService) Get() settings.Settings { return s.core.settings.Get() }

// SetTheme saves the appearance alone: "light", "dark", or "" to follow the system.
func (s *SettingsService) SetTheme(theme string) error {
	v := s.core.settings.Get()
	v.Theme = theme
	return s.Set(v)
}

// Set saves the settings and applies the ones that take effect immediately.
func (s *SettingsService) Set(v settings.Settings) error {
	before := s.core.settings.Get().Theme
	if err := s.core.settings.Set(v); err != nil {
		return err
	}
	git.SetExecutable(v.GitPath)
	if theme := s.core.settings.Get().Theme; theme != before {
		applyTheme(theme)
	}
	emit(EventSettingsChanged, s.core.settings.Get())
	return nil
}
