package main

import (
	"strings"
	"testing"
)

func TestNestedRedactionAndProjectIsolation(t *testing.T) {
	t.Setenv("REDACT_KEYS", "private.field")
	data := []byte(`{"resourceLogs":[{"resource":{"attributes":[{"key":"service.name","value":{"stringValue":"api"}},{"key":"project","value":{"stringValue":"forged"}}]},"scopeLogs":[{"logRecords":[{"timeUnixNano":"1700000000000000001","body":{"kvlistValue":{"values":[{"key":"PRIVATE.FIELD","value":{"stringValue":"secret-marker"}}]}}}]}]}]}`)
	a, e := normalize("trusted", "logs", data)
	if e != nil || len(a) != 1 {
		t.Fatal(e)
	}
	b, e := normalize("other", "logs", data)
	if e != nil || len(b) != 1 {
		t.Fatal(e)
	}
	if a[0].Project != "trusted" || b[0].Project != "other" || a[0].ID != b[0].ID || a[0].Service != "api" || strings.Contains(a[0].Payload, "secret-marker") || !strings.Contains(a[0].Payload, "[REDACTED]") {
		t.Fatal("incorrect identity, service or redaction")
	}
}
func TestMissingSpanIdentity(t *testing.T) {
	_, e := normalize("demo", "traces", []byte(`{"resourceSpans":[{"scopeSpans":[{"spans":[{"startTimeUnixNano":"1","endTimeUnixNano":"2"}]}]}]}`))
	if e != invalid {
		t.Fatal("missing span identity accepted")
	}
}

func TestTimestampRange(t *testing.T) {
	if nanos("18446744073709551615") != 0 {
		t.Fatal("out-of-range timestamp accepted")
	}
}
