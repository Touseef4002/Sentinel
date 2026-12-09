package main

import (
	"bytes"
	"context"
	"fmt"
	"github.com/nats-io/nats.go"
	"go.opentelemetry.io/collector/pdata/plog/plogotlp"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
	"os"
	"testing"
	"time"
)

// Run with storage paused so the exported batch remains inspectable.
func TestLiveGRPCQueue(t *testing.T) {
	key := os.Getenv("LIVE_DEMO_KEY")
	if key == "" {
		t.Skip("requires local Compose stack")
	}
	conn, e := grpc.NewClient("ingress:4317", grpc.WithTransportCredentials(insecure.NewCredentials()))
	if e != nil {
		t.Fatal(e)
	}
	defer conn.Close()
	client := plogotlp.NewGRPCClient(conn)
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	req := plogotlp.NewExportRequest()
	marker := fmt.Sprintf("live-%d", time.Now().UnixNano())
	e = req.UnmarshalJSON([]byte(fmt.Sprintf(`{"resourceLogs":[{"scopeLogs":[{"logRecords":[{"timeUnixNano":"%d","body":{"stringValue":"%s"},"attributes":[{"key":"authorization","value":{"stringValue":"queue-secret-marker"}}]}]}]}]}`, time.Now().UnixNano(), marker)))
	if e != nil {
		t.Fatal(e)
	}
	if _, e = client.Export(ctx, req); status.Code(e) != codes.Unauthenticated {
		t.Fatal("expected authentication failure")
	}
	if _, e = client.Export(metadata.AppendToOutgoingContext(ctx, "authorization", "Bearer "+key), req); e != nil {
		t.Fatal(e)
	}
	nc, e := nats.Connect("nats://nats:4222")
	if e != nil {
		t.Fatal(e)
	}
	defer nc.Close()
	js, e := nc.JetStream()
	if e != nil {
		t.Fatal(e)
	}
	info, e := js.StreamInfo("TELEMETRY")
	if e != nil {
		t.Fatal(e)
	}
	for seq := info.State.LastSeq; seq >= info.State.FirstSeq && seq > 0; seq-- {
		msg, e := js.GetMsg("TELEMETRY", seq)
		if e != nil || !bytes.Contains(msg.Data, []byte(marker)) {
			continue
		}
		if bytes.Contains(msg.Data, []byte("queue-secret-marker")) || !bytes.Contains(msg.Data, []byte("[REDACTED]")) {
			t.Fatal("queued message redaction failed")
		}
		return
	}
	t.Fatal("acknowledged log missing from queue")
}
