//go:build desktop && windows

package main

import (
	"context"
	"errors"
	"testing"
	"time"
)

func TestDesktopStartsOnceInputReturns(t *testing.T) {
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	checks := 0
	if err := waitForDesktopAccess(ctx, func() bool { checks++; return checks == 2 }, time.Millisecond); err != nil || checks != 2 {
		t.Fatalf("checks=%d err=%v", checks, err)
	}
	cancel()
	if err := waitForDesktopAccess(ctx, func() bool { return false }, time.Hour); !errors.Is(err, context.Canceled) {
		t.Fatalf("cancel: %v", err)
	}
}
