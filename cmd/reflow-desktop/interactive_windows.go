//go:build desktop && windows

package main

import (
	"context"
	"log/slog"
	"os"
	"os/signal"
	"time"

	"github.com/wailsapp/wails/v3/pkg/w32"
)

func waitForInteractiveDesktop(ctx context.Context, logger *slog.Logger) error {
	ready := func() bool { _, _, ok := w32.GetCursorPos(); return ok }
	if ready() {
		return nil
	}
	logger.Info("waiting for an interactive Windows desktop; local service is available")
	ctx, stop := signal.NotifyContext(ctx, os.Interrupt)
	defer stop()
	return waitForDesktopAccess(ctx, ready, time.Second)
}

func waitForDesktopAccess(ctx context.Context, ready func() bool, interval time.Duration) error {
	timer := time.NewTicker(interval)
	defer timer.Stop()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-timer.C:
			if ready() {
				return nil
			}
		}
	}
}
