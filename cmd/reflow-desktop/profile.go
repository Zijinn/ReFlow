//go:build desktop && !readerpreview

package main

import "github.com/Zijinn/ReFlow/internal/config"

const desktopName = "ReFlow"
const desktopBundleID = "app.reflow.reader"

func desktopConfig() (config.Config, error) { return config.Load() }
