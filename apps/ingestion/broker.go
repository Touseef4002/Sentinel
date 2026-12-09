package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/nats-io/nats.go"
)

const subject = "telemetry.batch"
const maxBatch = 768 * 1024

func stream(js nats.JetStreamContext, name, topic string) error {
	_, err := js.AddStream(&nats.StreamConfig{Name: name, Subjects: []string{topic}, Storage: nats.FileStorage, Retention: nats.WorkQueuePolicy, MaxBytes: 256 << 20, Discard: nats.DiscardNew})
	return err
}
func publish(ctx context.Context, js nats.JetStreamContext, rows []row) error {
	var batches [][]byte
	var batch bytes.Buffer
	for _, r := range rows {
		b, e := json.Marshal(r)
		if e != nil {
			return e
		}
		if len(b)+1 > maxBatch {
			return invalid
		}
		if batch.Len()+len(b)+1 > maxBatch {
			batches = append(batches, batch.Bytes())
			batch = bytes.Buffer{}
		}
		batch.Write(b)
		batch.WriteByte('\n')
	}
	if batch.Len() > 0 {
		batches = append(batches, batch.Bytes())
	}
	for _, b := range batches {
		if _, e := js.Publish(subject, b, nats.Context(ctx)); e != nil {
			return e
		}
	}
	return nil
}

var chClient = &http.Client{Timeout: 10 * time.Second}

func clickhouse(query string, body io.Reader) (int, error) {
	req, e := http.NewRequest("POST", "http://clickhouse:8123/?"+url.Values{"database": {"sentinel"}, "query": {query}, "wait_end_of_query": {"1"}}.Encode(), body)
	if e != nil {
		return 0, e
	}
	req.SetBasicAuth("sentinel", os.Getenv("CLICKHOUSE_PASSWORD"))
	resp, e := chClient.Do(req)
	if e != nil {
		return 0, e
	}
	defer resp.Body.Close()
	io.Copy(io.Discard, resp.Body)
	if resp.StatusCode != 200 {
		return resp.StatusCode, fmt.Errorf("ClickHouse HTTP %d", resp.StatusCode)
	}
	return 200, nil
}
func worker(js nats.JetStreamContext) error {
	for _, q := range []string{
		"CREATE TABLE IF NOT EXISTS telemetry_raw (project String, signal LowCardinality(String), id String, event_ns UInt64, received_ns UInt64, service LowCardinality(String), trace_id String, span_id String, payload String) ENGINE=ReplacingMergeTree(received_ns) PARTITION BY toYYYYMM(fromUnixTimestamp64Nano(toInt64(event_ns))) ORDER BY (project,signal,id) TTL toDateTime(fromUnixTimestamp64Nano(toInt64(event_ns))) + INTERVAL 7 DAY SETTINGS fsync_after_insert=1, fsync_part_directory=1",
		"CREATE VIEW IF NOT EXISTS telemetry AS SELECT * FROM telemetry_raw FINAL",
	} {
		if _, e := clickhouse(q, nil); e != nil {
			return e
		}
	}
	sub, e := js.PullSubscribe(subject, "CLICKHOUSE", nats.BindStream("TELEMETRY"), nats.ManualAck(), nats.AckWait(30*time.Second))
	if e != nil {
		return e
	}
	for {
		msgs, e := sub.Fetch(1, nats.MaxWait(time.Second))
		if errors.Is(e, nats.ErrTimeout) {
			continue
		}
		if e != nil {
			return e
		}
		m := msgs[0]
		code, e := clickhouse("INSERT INTO telemetry_raw FORMAT JSONEachRow", bytes.NewReader(m.Data))
		if e == nil {
			if e = m.AckSync(); e != nil {
				log.Print("storage acknowledgement pending replay")
			}
			continue
		}
		meta, err := m.Metadata()
		if err != nil {
			return err
		}
		if code == 400 && meta.NumDelivered >= 5 {
			if _, err = js.Publish("telemetry.dead", m.Data); err == nil {
				err = m.AckSync()
			}
			log.Print("storage batch rejected; inspect DEAD stream")
		} else {
			err = m.NakWithDelay(2 * time.Second)
			log.Print("storage unavailable; batch retained")
		}
		if err != nil {
			return err
		}
	}
}
