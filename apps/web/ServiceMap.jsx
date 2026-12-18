import { useEffect, useRef } from 'react';
import { layout } from './lib/graph.mjs';

function connector(from, to) {
  if (to.x > from.x) {
    const x = from.x + 180;
    const mid = (x + to.x) / 2;
    return `M${x},${from.y} C${mid},${from.y} ${mid},${to.y} ${to.x - 4},${to.y}`;
  }
  if (to.x === from.x) {
    const x = from.x + 180;
    return `M${x},${from.y} C${x + 38},${from.y} ${x + 38},${to.y} ${x + 4},${to.y}`;
  }
  const y = Math.min(from.y, to.y) - 56;
  return `M${from.x + 90},${from.y - 36} V${y} H${to.x + 90} V${to.y - 40}`;
}

export default function ServiceMap({ data, f, url, selected, select }) {
  const { rows, edges } = data;
  const active = useRef(null);
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [selected]);
  if (!rows.length) return <p>No named services observed in this window.</p>;
  const service = rows.find((r) => r.service === selected);
  const graph = layout(
    rows.map((r) => r.service),
    edges,
  );
  const connected = edges.filter(
    (e) => e.source === selected || e.target === selected,
  );
  const scope = {
    project: f.project,
    minutes: f.minutes,
    end: f.end,
    service: selected,
  };
  return (
    <section className="panel topology">
      <header className="split">
        <h2>
          {rows.length} services / {edges.length} dependencies
        </h2>
        {service && <button onClick={() => select('')}>Clear selection</button>}
      </header>
      <p className="muted">
        Arrows run from caller to callee. Missing or sampled spans can hide
        connections.
      </p>
      <div
        className="scroll map-field"
        tabIndex={0}
        aria-label="Observed service dependencies"
      >
        <div
          className="graph"
          style={{ width: graph.width, height: graph.height }}
        >
          <svg width={graph.width} height={graph.height} aria-hidden="true">
            <defs>
              <marker
                id="arrow"
                markerWidth="7"
                markerHeight="7"
                refX="6"
                refY="3.5"
                orient="auto"
              >
                <path d="M0 0 L7 3.5 L0 7Z" fill="var(--muted)" />
              </marker>
            </defs>
            {edges.map((e, i) => (
              <path
                key={i}
                d={connector(
                  graph.positions.get(e.source),
                  graph.positions.get(e.target),
                )}
                opacity={service && !connected.includes(e) ? 0.24 : 1}
                fill="none"
                stroke="var(--muted)"
                strokeWidth="2"
                markerEnd="url(#arrow)"
              />
            ))}
          </svg>
          {rows.map((r) => {
            const pos = graph.positions.get(r.service);
            return (
              <button
                key={r.service}
                className="node"
                ref={selected === r.service ? active : null}
                style={{ left: pos.x, top: pos.y - 36 }}
                aria-pressed={selected === r.service}
                onClick={() => select(r.service)}
                title={r.service}
              >
                <b>{r.service}</b>
                <span className={r.status}>{r.status}</span>
              </button>
            );
          })}
        </div>
      </div>
      {service ? (
        <div className="inspector">
          <header className="split">
            <h2>{selected}</h2>
            <div>
              <a href={url('services', scope)}>Performance</a> /{' '}
              <a href={url('logs', scope)}>Logs</a> /{' '}
              <a href={url('traces', scope)}>Traces</a>
            </div>
          </header>
          {connected.length === 0 && (
            <p>No observed dependencies for this service.</p>
          )}
          {connected.map((e, i) => (
            <button
              key={i}
              className="connection"
              onClick={() =>
                select(e.source === selected ? e.target : e.source)
              }
            >
              <span>
                {e.source} → {e.target}
              </span>
              <small>
                {e.calls} observed {Number(e.calls) === 1 ? 'call' : 'calls'}
              </small>
            </button>
          ))}
        </div>
      ) : (
        <p className="muted">
          Select a service to inspect its callers and dependencies.
        </p>
      )}
    </section>
  );
}
