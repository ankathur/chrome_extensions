// Calls a local Ollama model (default: gemma4) for summary + sentiment.
// Falls back to a heuristic so a slow/down Ollama doesn't lose the session.
//
// To change model or endpoint without editing code:
//   chrome.storage.local.set({ agentConfig: { model: 'gemma3', endpoint: 'http://localhost:11434/api/generate' } })

const DEFAULT_OLLAMA_URL = 'http://localhost:11434/api/generate';
const DEFAULT_MODEL = 'gemma4:e2b';
const REQUEST_TIMEOUT_MS = 90_000;
const INTENT_TIMEOUT_MS = 45_000;
const MAX_EVENTS_IN_PROMPT = 200;

export async function summarizeSession(session) {
  const { sessionId, startedAt, endedAt, initialUrl, events } = session;
  const stats = computeStats(events, endedAt);
  const ai = await runAi(events, stats, { startedAt, endedAt, initialUrl });
  return {
    sessionId,
    startedAt,
    endedAt,
    durationMs: endedAt - startedAt,
    initialUrl,
    stats,
    summary: ai.summary,
    sentiment: ai.sentiment,
    signals: ai.signals,
    aiSource: ai.source,
    demoProgress: ai.demoProgress ?? stats.demoProgress ?? null,
  };
}

function computeStats(events, endedAt) {
  const visits = events.filter((e) => e.type === 'page_visit');
  const searches = events.filter((e) => e.type === 'search_query');
  const submits = events.filter((e) => e.type === 'form_submit');
  const blurs = events.filter((e) => e.type === 'tab_blur').length;
  const focuses = events.filter((e) => e.type === 'tab_focus').length;

  const dwellByDomain = {};
  for (let i = 0; i < visits.length; i++) {
    const next = i + 1 < visits.length ? visits[i + 1].timestamp : endedAt;
    const dwell = Math.max(0, next - visits[i].timestamp);
    const domain = safeDomain(visits[i].url);
    dwellByDomain[domain] = (dwellByDomain[domain] || 0) + dwell;
  }
  const topDomain =
    Object.entries(dwellByDomain).sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;

  return {
    totalPages: visits.length,
    uniqueDomains: Object.keys(dwellByDomain).length,
    totalSearches: searches.length,
    totalFormSubmits: submits.length,
    tabBlurs: blurs,
    tabFocuses: focuses,
    topDomain,
    dwellByDomain,
    searches: searches.map((s) => s.query).filter(Boolean),
    demoProgress: computeDemoProgress(events),
  };
}

function computeDemoProgress(events) {
  const started = events.find((e) => e.type === 'demo_started');
  if (!started) return null;
  const completed = events.filter((e) => e.type === 'step_completed');
  const skipped = events.filter((e) => e.type === 'step_skipped');
  const ended = events.find(
    (e) => e.type === 'demo_completed' || e.type === 'demo_stopped'
  );

  const allFinished = [...completed, ...skipped];
  let stuckOnStep = null;
  let maxDur = 0;
  for (const e of allFinished) {
    if (typeof e.durationMs === 'number' && e.durationMs > maxDur) {
      maxDur = e.durationMs;
      stuckOnStep = (e.stepIndex ?? 0) + 1;
    }
  }
  const avg =
    completed.length > 0
      ? completed.reduce((a, e) => a + (e.durationMs || 0), 0) /
        completed.length
      : null;

  return {
    demoName: started.name || null,
    completedSteps: completed.length,
    skippedSteps: skipped.length,
    totalSteps: started.totalSteps || 0,
    avgStepMs: avg ? Math.round(avg) : null,
    stuckOnStep,
    finished: !!ended,
    finishedReason: ended?.type || null,
  };
}

function safeDomain(url) {
  try {
    return new URL(url).hostname;
  } catch {
    return 'unknown';
  }
}

async function getConfig() {
  try {
    const { agentConfig } = await chrome.storage.local.get('agentConfig');
    return {
      model: agentConfig?.model || DEFAULT_MODEL,
      endpoint: agentConfig?.endpoint || DEFAULT_OLLAMA_URL,
    };
  } catch {
    return { model: DEFAULT_MODEL, endpoint: DEFAULT_OLLAMA_URL };
  }
}

async function runAi(events, stats, meta) {
  try {
    const cfg = await getConfig();
    const result = await callOllama(cfg, events, stats, meta);
    return { ...result, source: `ollama:${cfg.model}` };
  } catch (err) {
    console.warn('[session-agent] Ollama call failed, using fallback:', err);
    return { ...heuristicFallback(stats), source: 'fallback' };
  }
}

async function callOllama(cfg, events, stats, meta) {
  const prompt = buildPrompt(events, stats, meta);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        prompt,
        format: 'json',
        stream: false,
        options: { temperature: 0.2 },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Ollama HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    return parseAiJson(data.response || '');
  } finally {
    clearTimeout(timer);
  }
}

function buildPrompt(events, stats, meta) {
  const compact = events.slice(-MAX_EVENTS_IN_PROMPT).map((e) => {
    const ts = new Date(e.timestamp).toISOString();
    switch (e.type) {
      case 'page_visit':
        return `${ts} VISIT ${e.url}${e.title ? ` — ${e.title}` : ''}`;
      case 'search_query':
        return `${ts} SEARCH "${e.query}" (${e.source})`;
      case 'form_submit':
        return `${ts} SUBMIT ${e.formAction}`;
      case 'tab_focus':
        return `${ts} FOCUS`;
      case 'tab_blur':
        return `${ts} BLUR`;
      case 'page_leave':
        return `${ts} LEAVE ${e.url}`;
      case 'demo_started':
        return `${ts} DEMO_START "${e.name || ''}" (${e.totalSteps} steps)`;
      case 'step_started':
        return `${ts} STEP_START [${(e.stepIndex ?? 0) + 1}] "${e.title || ''}"`;
      case 'step_completed':
        return `${ts} STEP_DONE [${(e.stepIndex ?? 0) + 1}] (${e.durationMs ?? '?'}ms)`;
      case 'step_skipped':
        return `${ts} STEP_SKIP [${(e.stepIndex ?? 0) + 1}] (${e.durationMs ?? '?'}ms)`;
      case 'demo_completed':
        return `${ts} DEMO_DONE ${e.completedSteps}/${e.totalSteps}`;
      case 'demo_stopped':
        return `${ts} DEMO_STOP ${e.completedSteps}/${e.totalSteps}`;
      default:
        return `${ts} ${e.type}`;
    }
  });

  const dp = stats.demoProgress;
  const demoFact = dp
    ? `${dp.demoName || 'unnamed'} — ${dp.completedSteps}/${dp.totalSteps} completed, ${dp.skippedSteps} skipped${dp.finished ? ` (${dp.finishedReason})` : ' (in progress)'}`
    : 'none';

  const demoSchema = dp
    ? `,
  "demoProgress": {
    "demoName": "string",
    "completedSteps": 0,
    "totalSteps": 0,
    "stuckOnStep": 1,
    "avgStepMs": 0,
    "summary": "1 sentence: did the user complete the demo, where did they linger or skip"
  }`
    : '';

  return `You analyze a single browser-tab session and return a JSON object.

Output schema (return ONLY this JSON, no prose, no markdown fences):
{
  "summary": "2-3 sentences in plain English describing what the user was doing",
  "sentiment": "one of: focused, exploratory, distracted, frustrated, satisfied, confused, brief, neutral",
  "signals": {
    "engagement": "low | medium | high",
    "intent": "short phrase describing the user's apparent goal",
    "frustration": true,
    "searchHeavy": true,
    "distracted": true
  }${demoSchema}
}

Session facts:
- Started: ${new Date(meta.startedAt).toISOString()}
- Ended: ${new Date(meta.endedAt).toISOString()}
- Duration (ms): ${meta.endedAt - meta.startedAt}
- Initial URL: ${meta.initialUrl}
- Pages visited: ${stats.totalPages}
- Unique domains: ${stats.uniqueDomains}
- Top domain: ${stats.topDomain ?? 'n/a'}
- Searches (${stats.totalSearches}): ${stats.searches.slice(0, 10).join(' | ') || 'none'}
- Form submits: ${stats.totalFormSubmits}
- Tab blurs (switched away): ${stats.tabBlurs}
- Guided demo: ${demoFact}

Event log (chronological, latest ${compact.length} of ${events.length}):
${compact.join('\n')}

Return ONLY the JSON object.`;
}

function parseAiJson(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) throw new Error(`Model did not return JSON: ${text.slice(0, 200)}`);
    parsed = JSON.parse(m[0]);
  }
  const signals = parsed.signals && typeof parsed.signals === 'object' ? parsed.signals : {};
  const dp = parsed.demoProgress && typeof parsed.demoProgress === 'object' ? parsed.demoProgress : null;
  return {
    summary: String(parsed.summary || '').slice(0, 2000),
    sentiment: String(parsed.sentiment || 'neutral'),
    signals: {
      engagement: signals.engagement ?? null,
      intent: signals.intent ?? null,
      frustration: !!signals.frustration,
      searchHeavy: !!signals.searchHeavy,
      distracted: !!signals.distracted,
    },
    demoProgress: dp
      ? {
          demoName: dp.demoName ? String(dp.demoName) : null,
          completedSteps: Number(dp.completedSteps) || 0,
          totalSteps: Number(dp.totalSteps) || 0,
          stuckOnStep: dp.stuckOnStep ? Number(dp.stuckOnStep) : null,
          avgStepMs: dp.avgStepMs ? Number(dp.avgStepMs) : null,
          summary: dp.summary ? String(dp.summary).slice(0, 500) : null,
        }
      : null,
  };
}

function heuristicFallback(stats) {
  const lines = [];
  lines.push(
    `Visited ${stats.totalPages} page(s) across ${stats.uniqueDomains} domain(s).`
  );
  if (stats.topDomain) lines.push(`Most time on: ${stats.topDomain}.`);
  if (stats.totalSearches > 0) {
    lines.push(
      `Ran ${stats.totalSearches} search(es): ${stats.searches.slice(0, 5).join(' | ')}.`
    );
  }
  if (stats.totalFormSubmits > 0) lines.push(`Submitted ${stats.totalFormSubmits} form(s).`);
  if (stats.tabBlurs > 0) lines.push(`Switched away from the tab ${stats.tabBlurs} time(s).`);

  const dp = stats.demoProgress;
  if (dp) {
    lines.push(
      `Guided demo "${dp.demoName || 'unnamed'}": ${dp.completedSteps}/${dp.totalSteps} step(s) completed${dp.skippedSteps ? `, ${dp.skippedSteps} skipped` : ''}${dp.finished ? '.' : ' (in progress).'}`
    );
  }

  let sentiment = 'neutral';
  if (stats.totalSearches >= 3 && stats.totalPages >= 5) sentiment = 'exploratory';
  else if (stats.tabBlurs >= 5) sentiment = 'distracted';
  else if (stats.totalPages <= 1) sentiment = 'brief';

  const dpOut = dp
    ? {
        demoName: dp.demoName,
        completedSteps: dp.completedSteps,
        totalSteps: dp.totalSteps,
        stuckOnStep: dp.stuckOnStep,
        avgStepMs: dp.avgStepMs,
        summary: dp.finished
          ? `Demo ${dp.finishedReason === 'demo_completed' ? 'completed' : 'stopped early'}.`
          : 'Demo did not finish.',
      }
    : null;

  return {
    summary: lines.join(' '),
    sentiment,
    signals: {
      engagement: stats.totalPages > 5 ? 'high' : stats.totalPages > 1 ? 'medium' : 'low',
      intent: null,
      frustration: false,
      searchHeavy: stats.totalSearches >= 3,
      distracted: stats.tabBlurs >= 5,
    },
    demoProgress: dpOut,
  };
}

// ---------- Demo intent generation (used by the recorder export flow) ----------

export async function summarizeDemoIntent(draft) {
  try {
    const cfg = await getConfig();
    const intent = await callOllamaForIntent(cfg, draft);
    return { intent, source: `ollama:${cfg.model}` };
  } catch (err) {
    console.warn('[session-agent] intent generation failed, using fallback:', err);
    return { intent: heuristicIntent(draft), source: 'fallback' };
  }
}

async function callOllamaForIntent(cfg, draft) {
  const prompt = buildIntentPrompt(draft);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), INTENT_TIMEOUT_MS);
  try {
    const res = await fetch(cfg.endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: cfg.model,
        prompt,
        format: 'json',
        stream: false,
        options: { temperature: 0.3 },
      }),
      signal: controller.signal,
    });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new Error(`Ollama HTTP ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const text = data.response || '';
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      const m = text.match(/\{[\s\S]*\}/);
      if (!m) throw new Error(`Model did not return JSON: ${text.slice(0, 200)}`);
      parsed = JSON.parse(m[0]);
    }
    const intent = String(parsed.intent || '').trim();
    if (!intent) throw new Error('Empty intent in model response');
    return intent.slice(0, 1500);
  } finally {
    clearTimeout(timer);
  }
}

function buildIntentPrompt(draft) {
  const steps = draft.steps || [];
  const stepLines = steps.map((s, i) => {
    const targetHint = s.target ? ` (selector: ${s.target})` : '';
    return `${i + 1}. [${s.kind || 'click'}] ${s.title} — ${s.body}${targetHint}`;
  });

  return `You write a short "intent" describing what a recorded product demo teaches.
The demo will be replayed step-by-step for an end user, so the intent should help them understand the overall goal before they start.

Return ONLY a JSON object with this shape:
{
  "intent": "2-3 sentences describing what the user will learn and accomplish."
}

Write from a presenter's perspective. Mention the product/page being demonstrated, the workflow being walked through, and the user outcome. Do not list steps; summarize purpose.

Demo facts:
- Name: ${draft.name || 'unnamed'}
- Start URL: ${draft.startUrl || 'n/a'}
- Number of steps: ${steps.length}

Steps (chronological):
${stepLines.join('\n')}

Return ONLY the JSON object.`;
}

function heuristicIntent(draft) {
  const steps = draft.steps || [];
  const n = steps.length;
  const clicks = steps.filter((s) => s.kind === 'click').length;
  const submits = steps.filter((s) => s.kind === 'form_submit').length;
  const navs = steps.filter((s) => s.kind === 'navigation').length;
  const parts = [`A ${n}-step demo${draft.name ? ` titled "${draft.name}"` : ''}.`];
  if (draft.startUrl) {
    try {
      parts.push(`Starts at ${new URL(draft.startUrl).hostname}.`);
    } catch {
      /* ignore */
    }
  }
  const beats = [];
  if (clicks) beats.push(`${clicks} click${clicks === 1 ? '' : 's'}`);
  if (submits) beats.push(`${submits} form submission${submits === 1 ? '' : 's'}`);
  if (navs) beats.push(`${navs} navigation${navs === 1 ? '' : 's'}`);
  if (beats.length) parts.push(`Covers ${beats.join(', ')}.`);
  return parts.join(' ');
}
