package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/nats-io/nats.go"
)

// Simulate a permanent ClickHouse rejection without touching real telemetry.
type rejectInsert struct{}

func (rejectInsert) RoundTrip(req *http.Request) (*http.Response, error) {
	code := 200
	if strings.HasPrefix(req.URL.Query().Get("query"), "INSERT") {
		code = 400
	}
	return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(""))}, nil
}

func TestDeadLetterRedaction(t *testing.T) {
	if os.Getenv("ISOLATED_NATS") != "1" {
		t.Skip("requires a disposable local JetStream server")
	}
	nc, err := nats.Connect("nats://127.0.0.1:4222")
	if err != nil {
		t.Fatal(err)
	}
	defer nc.Close()
	js, err := nc.JetStream()
	if err != nil {
		t.Fatal(err)
	}
	if streams, err := js.AccountInfo(); err != nil || streams.Streams != 0 {
		t.Fatal("expected an empty disposable JetStream server")
	}
	if err := stream(js, "TELEMETRY", subject); err != nil {
		t.Fatal(err)
	}
	if err := stream(js, "DEAD", "telemetry.dead"); err != nil {
		t.Fatal(err)
	}
	t.Setenv("REDACT_KEYS", "private.test")
	marker := fmt.Sprintf("sensitive-%d", time.Now().UnixNano())
	raw := fmt.Sprintf(`{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"timeUnixNano":"%d","body":{"stringValue":"delivery-probe"},"attributes":[{"key":"private.test","value":{"stringValue":"%s"}}]}]}]}]}`, time.Now().UnixNano(), marker)
	rows, err := normalize("isolated", "logs", []byte(raw))
	if err != nil {
		t.Fatal(err)
	}
	if err := publish(context.Background(), js, rows); err != nil {
		t.Fatal(err)
	}
	inspect := func(name string) {
		t.Helper()
		msg, err := js.GetMsg(name, 1)
		if err != nil {
			t.Fatal(err)
		}
		if bytes.Contains(msg.Data, []byte(marker)) || !bytes.Contains(msg.Data, []byte("[REDACTED]")) || !bytes.Contains(msg.Data, []byte("delivery-probe")) {
			t.Fatalf("bad redaction on %s", name)
		}
	}
	inspect("TELEMETRY")
	var diagnostics bytes.Buffer
	previous := log.Writer()
	log.SetOutput(&diagnostics)
	defer func() {
		log.SetOutput(previous)
		if strings.Contains(diagnostics.String(), marker) {
			t.Error("sensitive attribute in worker diagnostics")
		}
	}()
	original := chClient
	chClient = &http.Client{Transport: rejectInsert{}}
	done := make(chan error, 1)
	go func() { done <- worker(js) }()
	defer func() { nc.Close(); <-done; chClient = original }()
	deadline := time.Now().Add(25 * time.Second)
	for time.Now().Before(deadline) {
		if _, err := js.GetMsg("DEAD", 1); err == nil {
			inspect("DEAD")
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	inspect("DEAD")
}
