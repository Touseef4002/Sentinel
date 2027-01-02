export function metricFact({ kind, value }) {
  if (kind === 'errors') return Number((value * 100).toFixed(2)) + '% errors';
  if (kind === 'latency') return 'p95 above ' + Number(value) + ' ms';
  return Number(value) + ' requests per 10 seconds';
}

export const transitions = {
  Detected: { Acknowledge: 'Investigating', Resolve: 'Resolved' },
  Investigating: { Identify: 'Identified', Resolve: 'Resolved' },
  Identified: { Monitor: 'Monitoring', Resolve: 'Resolved' },
  Monitoring: { Resolve: 'Resolved' },
  Resolved: { Close: 'Closed', Reopen: 'Investigating' },
  Closed: { Reopen: 'Investigating' },
};

export function relatedGroups(events, links) {
  const groups = [];
  for (const category of ['Performance', 'Traffic drop']) {
    const rows = events.filter((e) =>
      category === 'Traffic drop'
        ? e.kind === 'drop'
        : ['errors', 'latency'].includes(e.kind),
    );
    const remaining = new Set(rows.map((e) => e.service));
    const edges = links.filter(
      (l) => category === 'Traffic drop' || l.affected,
    );
    while (remaining.size) {
      const services = new Set([remaining.values().next().value]);
      // Set iteration visits newly discovered neighbors, including transitive callers.
      for (const service of services) {
        remaining.delete(service);
        for (const { source, target } of edges) {
          const other =
            source === service ? target : target === service ? source : null;
          if (remaining.has(other)) services.add(other);
        }
      }
      groups.push({
        category,
        services: [...services].sort(),
        events: rows.filter((e) => services.has(e.service)),
        edges,
      });
    }
  }
  return groups;
}

export function matchIncident(group, candidates, end) {
  const same = candidates.filter(
    (i) => i.category === group.category && end >= i.last_ms,
  );
  const shared = same.find(
    (i) =>
      end - i.last_ms <= 300000 &&
      group.services.some((s) => i.services.includes(s)),
  );
  if (shared) return shared;
  return same.find(
    (i) =>
      end - i.last_ms <= 60000 &&
      group.edges.some(
        ({ source, target }) =>
          (group.services.includes(source) && i.services.includes(target)) ||
          (group.services.includes(target) && i.services.includes(source)),
      ),
  );
}

export function impact(previous, group, end) {
  const services = [
    ...new Set([...(previous?.services ?? []), ...group.services]),
  ].sort();
  const start = Math.min(
    previous?.start_ms ?? end,
    ...group.events.map((e) => e.evidence.start),
  );
  const critical =
    previous?.severity === 'Critical' ||
    services.length >= 2 ||
    end - start >= 60000 ||
    group.events.some((e) => e.evidence.score >= 0.8);
  const reopened =
    ['Resolved', 'Closed'].includes(previous?.status) &&
    end > previous.updated_ms;
  const alert =
    critical &&
    (previous?.severity !== 'Critical' || reopened) &&
    (!previous?.alert_ms || end - previous.alert_ms >= 60000);
  return {
    services,
    start,
    severity: critical ? 'Critical' : 'Warning',
    alert,
    status: reopened ? 'Detected' : (previous?.status ?? 'Detected'),
    action: reopened ? 'Reopened' : previous ? 'Evidence added' : 'Detected',
  };
}
