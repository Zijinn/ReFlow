//go:build desktop && !windows

package main

import (
	"context"
	"log/slog"
)

func waitForInteractiveDesktop(context.Context, *slog.Logger) error { return nil }
