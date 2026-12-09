package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"os"
	"strconv"
	"strings"
	"time"
)

type object = map[string]any
type row struct {
	Project  string `json:"project"`
	Signal   string `json:"signal"`
	ID       string `json:"id"`
	Event    uint64 `json:"event_ns"`
	Received uint64 `json:"received_ns"`
	Service  string `json:"service"`
	Trace    string `json:"trace_id"`
	Span     string `json:"span_id"`
	Payload  string `json:"payload"`
}

var invalid = errors.New("invalid or unsupported telemetry record")

func obj(v any) object       { m, _ := v.(map[string]any); return m }
func list(v any) []any       { a, _ := v.([]any); return a }
func str(v any) string       { s, _ := v.(string); return s }
func digest(b []byte) string { h := sha256.Sum256(b); return hex.EncodeToString(h[:]) }
func clean(v any, blocked map[string]bool) {
	switch a := v.(type) {
	case map[string]any:
		if k, ok := a["key"].(string); ok && blocked[strings.ToLower(k)] {
			a["value"] = object{"stringValue": "[REDACTED]"}
		}
		for _, x := range a {
			clean(x, blocked)
		}
	case []any:
		for _, x := range a {
			clean(x, blocked)
		}
	}
}
func nanos(v any) uint64 {
	n, err := strconv.ParseUint(str(v), 10, 63)
	if err != nil {
		return 0
	}
	return n
}
func validID(s string, size int) bool {
	b, e := hex.DecodeString(s)
	return e == nil && len(b) == size && !bytes.Equal(b, make([]byte, size))
}

type format struct{ resources, scopes, records string }

var formats = map[string]format{"traces": {"resourceSpans", "scopeSpans", "spans"}, "logs": {"resourceLogs", "scopeLogs", "logRecords"}, "metrics": {"resourceMetrics", "scopeMetrics", "metrics"}}

func normalize(project, signal string, data []byte) ([]row, error) {
	var root object
	d := json.NewDecoder(bytes.NewReader(data))
	d.UseNumber()
	if e := d.Decode(&root); e != nil {
		return nil, invalid
	}
	blocked := map[string]bool{}
	for _, k := range strings.Split("authorization,password,token,api_key,cookie,set-cookie,"+os.Getenv("REDACT_KEYS"), ",") {
		if k = strings.ToLower(strings.TrimSpace(k)); k != "" {
			blocked[k] = true
		}
	}
	clean(root, blocked)
	f := formats[signal]
	var rows []row
	normalizedBytes := 0
	now := uint64(time.Now().UnixNano())
	for _, rv := range list(root[f.resources]) {
		rg := obj(rv)
		resource := obj(rg["resource"])
		service := "unknown"
		for _, av := range list(resource["attributes"]) {
			a := obj(av)
			if a["key"] == "service.name" {
				if s := str(obj(a["value"])["stringValue"]); s != "" {
					service = s
				}
			}
		}
		for _, sv := range list(rg[f.scopes]) {
			sg := obj(sv)
			for _, item := range list(sg[f.records]) {
				record := obj(item)
				emit := func(value object, t uint64) error {
					if t == 0 || len(rows) >= 10000 {
						return invalid
					}
					r := row{Project: project, Signal: signal, Event: t, Received: now, Service: service, Trace: str(record["traceId"]), Span: str(record["spanId"])}
					packet := object{"resource": resource, "scope": sg["scope"], "resourceSchemaUrl": rg["schemaUrl"], "scopeSchemaUrl": sg["schemaUrl"], "record": value}
					raw, e := json.Marshal(packet)
					if e != nil {
						return e
					}
					normalizedBytes += len(raw)
					if normalizedBytes > 4*limit {
						return invalid
					}
					r.Payload = string(raw)
					r.ID = digest(raw)
					if signal == "traces" {
						if !validID(r.Trace, 16) || !validID(r.Span, 8) || nanos(record["endTimeUnixNano"]) < t {
							return invalid
						}
						r.ID = r.Trace + r.Span
					}
					rows = append(rows, r)
					return nil
				}
				switch signal {
				case "traces":
					if e := emit(record, nanos(record["startTimeUnixNano"])); e != nil {
						return nil, e
					}
				case "logs":
					t := nanos(record["timeUnixNano"])
					if t == 0 {
						t = nanos(record["observedTimeUnixNano"])
					}
					if e := emit(record, t); e != nil {
						return nil, e
					}
				case "metrics":
					found := false
					for _, kind := range []string{"gauge", "sum", "histogram", "exponentialHistogram", "summary"} {
						series := obj(record[kind])
						if series == nil {
							continue
						}
						found = true
						for _, pv := range list(series["dataPoints"]) {
							part := object{}
							for k, v := range series {
								if k != "dataPoints" {
									part[k] = v
								}
							}
							part["dataPoints"] = []any{pv}
							m := object{}
							for k, v := range record {
								m[k] = v
							}
							m[kind] = part
							if e := emit(m, nanos(obj(pv)["timeUnixNano"])); e != nil {
								return nil, e
							}
						}
					}
					if !found {
						return nil, invalid
					}
				}
			}
		}
	}
	return rows, nil
}
