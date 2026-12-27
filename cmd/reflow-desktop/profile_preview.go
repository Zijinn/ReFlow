//go:build desktop && readerpreview

package main

import (
	"os"
	"path/filepath"

	"github.com/Zijinn/ReFlow/internal/config"
)

const desktopName = "ReFlow 阅读试用"
const desktopBundleID = "app.reflow.reader.preview"

// Preview builds never inherit a production DB path, key, API, LAN listener,
// task list or web bundle from the terminal launching the app.
func desktopConfig() (config.Config, error) {
	base, err := os.UserConfigDir()
	if err != nil {
		return config.Config{}, err
	}
	dir := filepath.Join(base, "ReFlow Reader Preview")
	if err = os.MkdirAll(dir, 0700); err != nil {
		return config.Config{}, err
	}
	cfg := config.Config{DataDir: dir, DBPath: filepath.Join(dir, "reflow.db"),
		MasterKeyPath: filepath.Join(dir, "master.key"), WebDir: "web/dist", Address: "127.0.0.1:17386", LogLevel: "info",
		RSSHubBase: "https://rsshub.app", DidaProject: "ReFlow Preview", DidaCommand: "dida",
		DidaStatePath: filepath.Join(dir, "dida-sync.json"), RemindersList: "ReFlow Preview",
		RemindersStatePath: filepath.Join(dir, "reminders-sync.json")}
	return cfg, cfg.Validate()
}
