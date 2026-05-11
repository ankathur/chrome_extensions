const $ = (id) => document.getElementById(id);

async function load() {
  const { sessionHistory = [] } = await chrome.storage.local.get('sessionHistory');
  render(sessionHistory);
}

function render(history) {
  const list = $('list');
  const empty = $('empty');
  $('count').textContent = `${history.length} session${history.length === 1 ? '' : 's'}`;

  if (history.length === 0) {
    empty.classList.remove('hidden');
    list.innerHTML = '';
    return;
  }
  empty.classList.add('hidden');
  list.innerHTML = history.map(renderSession).join('');

  list.querySelectorAll('[data-toggle]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const card = btn.closest('.session');
      card.classList.toggle('expanded');
      btn.textContent = card.classList.contains('expanded')
        ? 'Hide details'
        : 'Show details';
    });
  });
}

function renderSession(s) {
  const start = new Date(s.startedAt);
  const dur = formatDuration(s.durationMs);
  const sentiment = s.sentiment || 'neutral';
  const sigBadges = renderSignalBadges(s.signals || {});
  const searches = s.stats?.searches || [];
  const dwell = s.stats?.dwellByDomain || {};
  const events = s.events || [];

  return `
    <li class="session">
      <header>
        <div class="title-row">
          <span class="when">${esc(start.toLocaleString())}</span>
          <span class="sentiment ${sentimentClass(sentiment)}">${esc(sentiment)}</span>
          <span class="meta-pill">${esc(dur)}</span>
          <span class="meta-pill mono">${esc(s.aiSource || '—')}</span>
        </div>
        <div class="summary">${esc(s.summary || '')}</div>
        ${
          s.signals?.intent
            ? `<div class="intent"><span class="label">Intent:</span> ${esc(s.signals.intent)}</div>`
            : ''
        }
        ${sigBadges ? `<div class="badges">${sigBadges}</div>` : ''}
        <button class="ghost" data-toggle>Show details</button>
      </header>

      <section class="details">
        <div class="grid">
          <div><span class="label">Initial URL:</span> <span class="mono break">${esc(s.initialUrl || '')}</span></div>
          <div><span class="label">Pages visited:</span> ${s.stats?.totalPages ?? 0}</div>
          <div><span class="label">Unique domains:</span> ${s.stats?.uniqueDomains ?? 0}</div>
          <div><span class="label">Searches:</span> ${s.stats?.totalSearches ?? 0}</div>
          <div><span class="label">Form submits:</span> ${s.stats?.totalFormSubmits ?? 0}</div>
          <div><span class="label">Tab blurs:</span> ${s.stats?.tabBlurs ?? 0}</div>
        </div>

        ${renderDemoProgress(s.demoProgress)}

        <h3>Raw signals</h3>
        <pre class="json">${esc(JSON.stringify(s.signals || {}, null, 2))}</pre>

        ${
          searches.length
            ? `<h3>Search queries</h3>
               <ul class="bullets">${searches
                 .map((q) => `<li>${esc(q)}</li>`)
                 .join('')}</ul>`
            : ''
        }

        ${
          Object.keys(dwell).length
            ? `<h3>Time spent per domain</h3>
               <table class="dwell">
                 <thead><tr><th>Domain</th><th>Time</th></tr></thead>
                 <tbody>${Object.entries(dwell)
                   .sort((a, b) => b[1] - a[1])
                   .map(
                     ([d, ms]) =>
                       `<tr><td class="mono">${esc(d)}</td><td>${esc(formatDuration(ms))}</td></tr>`
                   )
                   .join('')}</tbody>
               </table>`
            : ''
        }

        ${
          events.length
            ? `<h3>Event log <span class="muted">(${events.length})</span></h3>
               <ol class="events">${events.map(renderEvent).join('')}</ol>`
            : '<h3>Event log</h3><div class="muted">Raw events not preserved for this session.</div>'
        }
      </section>
    </li>
  `;
}

function renderDemoProgress(dp) {
  if (!dp) return '';
  return `
    <h3>Demo progress</h3>
    <div class="grid">
      <div><span class="label">Demo:</span> ${esc(dp.demoName || '—')}</div>
      <div><span class="label">Completed:</span> ${dp.completedSteps ?? 0} / ${dp.totalSteps ?? 0}</div>
      ${dp.skippedSteps != null ? `<div><span class="label">Skipped:</span> ${dp.skippedSteps}</div>` : ''}
      ${dp.avgStepMs ? `<div><span class="label">Avg step:</span> ${esc(formatDuration(dp.avgStepMs))}</div>` : ''}
      ${dp.stuckOnStep ? `<div><span class="label">Longest step:</span> #${dp.stuckOnStep}</div>` : ''}
    </div>
    ${dp.summary ? `<div class="demo-progress-summary">${esc(dp.summary)}</div>` : ''}
  `;
}

function renderEvent(e) {
  const t = new Date(e.timestamp).toLocaleTimeString();
  let body = '';
  switch (e.type) {
    case 'page_visit':
      body = `<strong>VISIT</strong> ${esc(e.title || '')} <span class="mono break muted">${esc(e.url || '')}</span>`;
      break;
    case 'search_query':
      body = `<strong>SEARCH</strong> "${esc(e.query)}" <span class="muted">(${esc(e.source)})</span>`;
      break;
    case 'form_submit':
      body = `<strong>SUBMIT</strong> <span class="mono break">${esc(e.formAction || '')}</span>`;
      break;
    case 'tab_focus':
      body = `<strong>FOCUS</strong>`;
      break;
    case 'tab_blur':
      body = `<strong>BLUR</strong>`;
      break;
    case 'page_leave':
      body = `<strong>LEAVE</strong> <span class="mono break muted">${esc(e.url || '')}</span>`;
      break;
    case 'demo_started':
      body = `<strong>DEMO START</strong> "${esc(e.name || '')}" <span class="muted">(${e.totalSteps || 0} steps)</span>`;
      break;
    case 'step_started':
      body = `<strong>STEP ${(e.stepIndex ?? 0) + 1}</strong> "${esc(e.title || '')}"`;
      break;
    case 'step_completed':
      body = `<strong>STEP DONE</strong> [${(e.stepIndex ?? 0) + 1}] <span class="muted">${formatDuration(e.durationMs)}</span>`;
      break;
    case 'step_skipped':
      body = `<strong>STEP SKIP</strong> [${(e.stepIndex ?? 0) + 1}] <span class="muted">${formatDuration(e.durationMs)}</span>`;
      break;
    case 'demo_completed':
      body = `<strong>DEMO DONE</strong> ${e.completedSteps}/${e.totalSteps}`;
      break;
    case 'demo_stopped':
      body = `<strong>DEMO STOP</strong> ${e.completedSteps}/${e.totalSteps}`;
      break;
    default:
      body = `<strong>${esc(e.type)}</strong>`;
  }
  return `<li><span class="ts">${esc(t)}</span> ${body}</li>`;
}

function renderSignalBadges(sig) {
  const parts = [];
  if (sig.engagement)
    parts.push(`<span class="badge">engagement: ${esc(sig.engagement)}</span>`);
  if (sig.searchHeavy) parts.push(`<span class="badge warn">search-heavy</span>`);
  if (sig.distracted) parts.push(`<span class="badge warn">distracted</span>`);
  if (sig.frustration) parts.push(`<span class="badge bad">frustration</span>`);
  return parts.join(' ');
}

function sentimentClass(s) {
  switch (s) {
    case 'frustrated':
    case 'distracted':
    case 'confused':
      return 'bad';
    case 'focused':
    case 'satisfied':
      return 'good';
    case 'exploratory':
      return 'info';
    default:
      return '';
  }
}

function formatDuration(ms) {
  const s = Math.round((ms || 0) / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  if (m < 60) return `${m}m ${rem}s`;
  const h = Math.floor(m / 60);
  return `${h}h ${m % 60}m`;
}

function esc(v) {
  return String(v).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]
  );
}

$('clearBtn').addEventListener('click', async () => {
  if (!confirm('Clear all session history? This cannot be undone.')) return;
  await chrome.storage.local.remove('sessionHistory');
  load();
});

$('exportBtn').addEventListener('click', async () => {
  const { sessionHistory = [] } = await chrome.storage.local.get('sessionHistory');
  const blob = new Blob([JSON.stringify(sessionHistory, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `session-agent-history-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
});

// Auto-refresh if a session ends in another tab while this page is open.
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.sessionHistory) load();
});

load();
