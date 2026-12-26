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
type rejectInsert struct{ accepted chan struct{} }

func (r rejectInsert) RoundTrip(req *http.Request) (*http.Response, error) {
	code := 200
	if strings.HasPrefix(req.URL.Query().Get("query"), "INSERT") {
		defer req.Body.Close()
		body, err := io.ReadAll(req.Body)
		if err != nil {
			return nil, err
		}
		if bytes.Contains(body, []byte("delivery-probe")) {
			code = 400
		} else if bytes.Contains(body, []byte("healthy-probe")) {
			select {
			case r.accepted <- struct{}{}:
			default:
			}
		}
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
	marker := os.Getenv("SENTINEL_TEST_MARKER")
	if marker == "" {
		marker = fmt.Sprintf("sensitive-%d", time.Now().UnixNano())
	}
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
	good, err := normalize("isolated", "logs", []byte(strings.Replace(raw, "delivery-probe", "healthy-probe", 1)))
	if err != nil {
		t.Fatal(err)
	}
	if err := publish(context.Background(), js, good); err != nil {
		t.Fatal(err)
	}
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
	accepted := make(chan struct{}, 1)
	chClient = &http.Client{Transport: rejectInsert{accepted}}
	done := make(chan error, 1)
	go func() { done <- worker(js) }()
	defer func() { nc.Close(); <-done; chClient = original }()
	deadline := time.Now().Add(25 * time.Second)
	for time.Now().Before(deadline) {
		dead, err := js.StreamInfo("DEAD")
		pending, perr := js.StreamInfo("TELEMETRY")
		if err == nil && perr == nil && pending.State.Msgs == 0 && dead.State.Msgs == 1 && len(accepted) == 1 {
			inspect("DEAD")
			return
		}
		time.Sleep(200 * time.Millisecond)
	}
	t.Fatal("expected only the rejected message in DEAD, with its healthy neighbor stored")
}
