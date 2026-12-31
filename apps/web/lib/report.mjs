const model = 'qwen2.5:1.5b';
const actions = {
  trace:
    'Compare a failing trace with a healthy request and inspect the first failing dependency.',
  logs: 'Check linked errors and recent changes before considering a rollback.',
  metrics:
    'Compare the affected interval with the prior baseline and verify request volume.',
  traffic:
    'Verify the incoming request rate and counter exports before changing capacity.',
};

function snapshot({ candidates }) {
  const evidence = [];
  const c = candidates[0];
  if (!c) return evidence;
  const base = { service: c.service };
  const m = c.metric;
  if (m) {
    const value = Number(m.value);
    const fact =
      m.kind === 'errors'
        ? Number((value * 100).toFixed(2)) + '% errors'
        : m.kind === 'latency'
          ? 'p95 above ' + value + ' ms'
          : value + ' requests per 10 seconds';
    evidence.push({ ...base, id: 'M1', fact, end: m.end, kind: m.kind });
  }
  if (c.span) {
    const s = c.span;
    const fact =
      (s.status_code === 2 ? 'Failed span' : 'Slow span') +
      (s.http_status >= 100 && s.http_status < 600
        ? ' HTTP ' + Number(s.http_status)
        : '');
    evidence.push({
      ...base,
      id: 'T1',
      fact: c.connection ? 'Caller could not connect to this dependency' : fact,
      trace: s.trace_id,
      span: s.span_id,
      at: Number(BigInt(s.event_ns) / 1000000n),
    });
  }
  if (c.log)
    evidence.push({
      ...base,
      id: 'L1',
      fact: 'Linked error log',
      trace: c.log.trace_id,
      log: c.log.id,
      at: Number(BigInt(c.log.event_ns) / 1000000n),
    });
  return evidence;
}

export async function generateReport(
  analysis,
  request = fetch,
  enabled = process.env.SENTINEL_AI !== 'off',
) {
  const evidence = snapshot(analysis);
  const first = evidence[0];
  const [lead, second] = analysis.candidates;
  const tied =
    second && (lead.score * 100).toFixed(2) === (second.score * 100).toFixed(2);
  const base = {
    model,
    promptVersion: 1,
    created: Date.now(),
    end: analysis.end,
    evidence,
    uncertainty: tied
      ? 'The top scores are tied. The evidence cannot distinguish a single origin.'
      : lead?.connection
        ? 'The caller could not reach the dependency. DNS, network and service failures can look alike.'
        : 'The failure mechanism is unconfirmed. Sampled evidence may omit other causes.',
  };
  const fallback = (reason) => ({
    ...base,
    source: 'fallback',
    reason,
    explanation: lead?.connection
      ? 'Repeated connection failures were recorded by the caller.'
      : first
        ? 'The first ranked service showed ' +
          first.fact +
          '. Verify the service ranking against the recorded observations.'
        : 'Insufficient evidence to identify an affected service.',
    action: !first
      ? 'Verify telemetry coverage and collect a fresh sample.'
      : actions[
          first.kind === 'drop' ? 'traffic' : first.trace ? 'trace' : 'metrics'
        ],
    citations: evidence.map((e) => e.id),
  });
  if (!first) return fallback('No qualifying evidence.');
  if (tied) return fallback('No unique leading service.');
  if (!enabled) return fallback('Local AI is disabled.');
  const facts = evidence.map(({ id, fact }) => ({ id, fact }));
  const checks = [];
  if (evidence.some((e) => e.span)) checks.push('trace');
  if (evidence.some((e) => e.log)) checks.push('logs');
  if (first.kind) checks.push(first.kind === 'drop' ? 'traffic' : 'metrics');
  const ids = facts.map((e) => e.id);
  const format = {
    type: 'object',
    additionalProperties: false,
    required: ['explanation', 'citations', 'action'],
    properties: {
      explanation: { type: 'string', minLength: 1, maxLength: 480 },
      citations: {
        type: 'array',
        minItems: 1,
        maxItems: ids.length,
        items: { type: 'string', enum: ids },
      },
      action: { type: 'string', enum: checks },
    },
  };
  const signal = AbortSignal.timeout(45000);
  let received = false;
  try {
    const response = await request('http://ollama:11434/api/chat', {
      method: 'POST',
      redirect: 'error',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        format,
        options: { temperature: 0, num_predict: 256, num_ctx: 2048 },
        messages: [
          {
            role: 'system',
            content:
              'Write one concise sentence explaining why the leading service warrants investigation. Use only the supplied observations. No diagnosis, no speculation or recommendations in the sentence. Cite the supporting IDs in citations only. Choose the next check in action.',
          },
          { role: 'user', content: JSON.stringify({ evidence: facts }) },
        ],
      }),
    });
    if (!response.ok) return fallback('Local model unavailable.');
    received = true;
    const envelope = await response.json();
    if (
      !envelope?.done ||
      envelope.done_reason === 'length' ||
      typeof envelope.message?.content !== 'string'
    )
      return fallback('Invalid model response.');
    const result = JSON.parse(envelope.message.content);
    const { explanation, citations, action } = result;
    if (
      Object.keys(result).length !== 3 ||
      typeof explanation !== 'string' ||
      !explanation.trim() ||
      !explanation.isWellFormed() ||
      explanation.includes('\0') ||
      explanation.length > 480 ||
      typeof action !== 'string' ||
      !checks.includes(action) ||
      !Array.isArray(citations) ||
      !citations.length ||
      citations.length > ids.length
    )
      return fallback('Invalid report format.');
    const numbers = (text) => text.match(/\d+(?:\.\d+)?%?/g) ?? [];
    const observed = facts
      .filter((e) => citations.includes(e.id))
      .flatMap((e) => numbers(e.fact));
    if (
      new Set(citations).size !== citations.length ||
      !citations.every((id) => ids.includes(id)) ||
      /\b[SMTL]\d+\b/i.test(explanation) ||
      numbers(explanation).some((n) => !observed.includes(n))
    )
      return fallback('Unsupported evidence reference or measurement.');
    return {
      ...base,
      source: 'local',
      explanation: explanation.trim(),
      citations,
      action: actions[action],
    };
  } catch (error) {
    if (signal.aborted || error.name === 'TimeoutError')
      return fallback('Local model timed out.');
    return fallback(
      received ? 'Invalid model response.' : 'Local model unavailable.',
    );
  }
}
