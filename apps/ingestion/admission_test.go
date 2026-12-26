package main

import (
	"context"
	"testing"
	"time"
)

func TestBoundedAdmission(t *testing.T) {
	g := gateway{slots: make(chan struct{}, 1), waiting: make(chan struct{}, 1)}
	ctx := context.Background()
	if !g.acquire(ctx) {
		t.Fatal("empty slot rejected")
	}
	canceled, cancel := context.WithCancel(ctx)
	cancel()
	if g.acquire(canceled) || len(g.waiting) != 0 {
		t.Fatal("canceled waiter retained")
	}
	g.waiting <- struct{}{}
	if g.acquire(ctx) {
		t.Fatal("full queue admitted another export")
	}
	<-g.waiting
	go func() { time.Sleep(10 * time.Millisecond); <-g.slots }()
	if !g.acquire(ctx) || len(g.waiting) != 0 || len(g.slots) != 1 {
		t.Fatal("failed to reuse freed slot")
	}
}
