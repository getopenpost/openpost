package main

import (
	"context"
	"log"

	"github.com/openpost/backend/internal/database"
	"github.com/openpost/backend/internal/pgnotify"
	"github.com/uptrace/bun"
)

// startNotificationListener gives web and worker processes one LISTEN
// connection that wakes inbox long-polls, idle queue lanes and relay waiters.
// Without it every waiter still converges through its safety re-check.
func startNotificationListener(databaseURL, role string, db *bun.DB) (stop func()) {
	pool, err := database.OpenPool(context.Background(), databaseURL, role)
	if err != nil {
		log.Printf("PostgreSQL notifications are unavailable; waiters fall back to safety polls: %v", err)
		return func() {}
	}
	listener := pgnotify.New(pool)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() {
		defer close(done)
		listener.Run(ctx)
	}()
	pgnotify.Attach(db, listener)
	return func() {
		pgnotify.Detach(db)
		cancel()
		<-done
		pool.Close()
	}
}
