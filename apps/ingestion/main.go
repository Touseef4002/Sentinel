package main

import (
	"compress/gzip"
	"context"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/nats-io/nats.go"
	"go.opentelemetry.io/collector/pdata/plog/plogotlp"
	"go.opentelemetry.io/collector/pdata/pmetric/pmetricotlp"
	"go.opentelemetry.io/collector/pdata/ptrace/ptraceotlp"
	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	_ "google.golang.org/grpc/encoding/gzip"
	"google.golang.org/grpc/metadata"
	"google.golang.org/grpc/status"
)

const limit = 4 << 20

type request interface {
	MarshalJSON() ([]byte, error)
	UnmarshalJSON([]byte) error
	UnmarshalProto([]byte) error
}
type gateway struct {
	js      nats.JetStreamContext
	keys    map[string]string
	slots   chan struct{}
	waiting chan struct{}
}

// Absorb synchronized exporter bursts before reading any HTTP bodies.
func (g *gateway) acquire(ctx context.Context) bool {
	select {
	case g.slots <- struct{}{}:
		return true
	case g.waiting <- struct{}{}:
		defer func() { <-g.waiting }()
	default:
		return false
	}
	select {
	case g.slots <- struct{}{}:
		return true
	case <-ctx.Done():
	case <-time.After(500 * time.Millisecond):
	}
	return false
}

func (g *gateway) project(auth string) string {
	key, ok := strings.CutPrefix(auth, "Bearer ")
	if !ok || len(key) == 0 || len(key) > 512 {
		return ""
	}
	return g.keys[digest([]byte(key))]
}
func (g *gateway) accept(ctx context.Context, project, sig string, r request) error {
	b, e := r.MarshalJSON()
	if e != nil {
		return invalid
	}
	rows, e := normalize(project, sig, b)
	if e != nil {
		return e
	}
	ctx, cancel := context.WithTimeout(ctx, 8*time.Second)
	defer cancel()
	return publish(ctx, g.js, rows)
}
func (g *gateway) http(w http.ResponseWriter, r *http.Request) {
	project := g.project(r.Header.Get("Authorization"))
	if project == "" {
		http.Error(w, "invalid ingestion key", 401)
		return
	}
	if !g.acquire(r.Context()) {
		http.Error(w, "busy", 429)
		return
	}
	defer func() { <-g.slots }()
	sig := r.PathValue("signal")
	var req request
	switch sig {
	case "traces":
		req = ptraceotlp.NewExportRequest()
	case "logs":
		req = plogotlp.NewExportRequest()
	case "metrics":
		req = pmetricotlp.NewExportRequest()
	default:
		http.NotFound(w, r)
		return
	}
	ct, _, _ := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if ct != "application/x-protobuf" && ct != "application/json" {
		http.Error(w, "unsupported content type", 415)
		return
	}
	var reader io.Reader = http.MaxBytesReader(w, r.Body, limit)
	switch r.Header.Get("Content-Encoding") {
	case "", "identity":
	case "gzip":
		z, e := gzip.NewReader(reader)
		if e != nil {
			http.Error(w, "invalid gzip", 400)
			return
		}
		defer z.Close()
		reader = z
	default:
		http.Error(w, "unsupported encoding", 415)
		return
	}
	b, e := io.ReadAll(io.LimitReader(reader, limit+1))
	if len(b) > limit {
		http.Error(w, "too large", 413)
		return
	}
	if e != nil {
		http.Error(w, "invalid body", 400)
		return
	}
	if ct == "application/json" {
		e = req.UnmarshalJSON(b)
	} else {
		e = req.UnmarshalProto(b)
	}
	if e != nil {
		http.Error(w, "invalid OTLP", 400)
		return
	}
	e = g.accept(r.Context(), project, sig, req)
	if errors.Is(e, invalid) {
		http.Error(w, "invalid telemetry", 400)
		return
	}
	if e != nil {
		http.Error(w, "durable queue unavailable", 503)
		return
	}
	w.Header().Set("Content-Type", ct)
	if ct == "application/json" {
		io.WriteString(w, "{}")
	} else {
		w.WriteHeader(200)
	}
}

type projectContext struct{}

func (g *gateway) authorize(ctx context.Context, req any, info *grpc.UnaryServerInfo, next grpc.UnaryHandler) (any, error) {
	headers := metadata.ValueFromIncomingContext(ctx, "authorization")
	if len(headers) != 1 {
		return nil, status.Error(codes.Unauthenticated, "ingestion key required")
	}
	p := g.project(headers[0])
	if p == "" {
		return nil, status.Error(codes.Unauthenticated, "invalid key")
	}
	if !g.acquire(ctx) {
		return nil, status.Error(codes.Unavailable, "busy")
	}
	defer func() { <-g.slots }()
	return next(context.WithValue(ctx, projectContext{}, p), req)
}

type TraceService struct {
	ptraceotlp.UnimplementedGRPCServer
	g *gateway
}

func (s TraceService) Export(ctx context.Context, r ptraceotlp.ExportRequest) (ptraceotlp.ExportResponse, error) {
	e := s.g.accept(ctx, ctx.Value(projectContext{}).(string), "traces", r)
	return ptraceotlp.NewExportResponse(), rpcError(e)
}

type LogService struct {
	plogotlp.UnimplementedGRPCServer
	g *gateway
}

func (s LogService) Export(ctx context.Context, r plogotlp.ExportRequest) (plogotlp.ExportResponse, error) {
	e := s.g.accept(ctx, ctx.Value(projectContext{}).(string), "logs", r)
	return plogotlp.NewExportResponse(), rpcError(e)
}

type MetricService struct {
	pmetricotlp.UnimplementedGRPCServer
	g *gateway
}

func (s MetricService) Export(ctx context.Context, r pmetricotlp.ExportRequest) (pmetricotlp.ExportResponse, error) {
	e := s.g.accept(ctx, ctx.Value(projectContext{}).(string), "metrics", r)
	return pmetricotlp.NewExportResponse(), rpcError(e)
}
func rpcError(e error) error {
	if e == nil {
		return nil
	}
	if errors.Is(e, invalid) {
		return status.Error(codes.InvalidArgument, "invalid telemetry")
	}
	return status.Error(codes.Unavailable, "durable queue unavailable")
}
func run() error {
	nc, e := nats.Connect("nats://nats:4222", nats.MaxReconnects(-1))
	if e != nil {
		return e
	}
	defer nc.Close()
	js, e := nc.JetStream(nats.MaxWait(3 * time.Second))
	if e != nil {
		return e
	}
	if e = stream(js, "TELEMETRY", subject); e != nil {
		return e
	}
	if len(os.Args) > 1 && os.Args[1] == "worker" {
		if e = stream(js, "DEAD", "telemetry.dead"); e != nil {
			return e
		}
		return worker(js)
	}
	g := &gateway{js: js, slots: make(chan struct{}, 8), waiting: make(chan struct{}, 32)}
	if e = json.Unmarshal([]byte(os.Getenv("PROJECT_KEYS")), &g.keys); e != nil || len(g.keys) == 0 {
		return errors.New("configure hashed PROJECT_KEYS")
	}
	for hash, project := range g.keys {
		b, e := hex.DecodeString(hash)
		if e != nil || len(b) != 32 || project == "" {
			return errors.New("invalid project key entry")
		}
	}
	srv := grpc.NewServer(grpc.MaxRecvMsgSize(limit), grpc.UnaryInterceptor(g.authorize))
	ptraceotlp.RegisterGRPCServer(srv, &TraceService{g: g})
	plogotlp.RegisterGRPCServer(srv, &LogService{g: g})
	pmetricotlp.RegisterGRPCServer(srv, &MetricService{g: g})
	l, e := net.Listen("tcp", ":4317")
	if e != nil {
		return e
	}
	go func() {
		if e := srv.Serve(l); e != nil {
			log.Fatal(e)
		}
	}()
	mux := http.NewServeMux()
	mux.HandleFunc("POST /v1/{signal}", g.http)
	mux.HandleFunc("GET /healthz", func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(204) })
	return (&http.Server{Addr: ":4318", Handler: mux, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 15 * time.Second}).ListenAndServe()
}
func main() {
	if e := run(); e != nil {
		log.Fatal(e)
	}
}
