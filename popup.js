const $ = (id) => document.getElementById(id);

function refresh() {
  chrome.runtime.sendMessage({ type: 'getStatus' }, (status) => {
    if (chrome.runtime.lastError || !status) return;
    render(status);
  });
}

function render(status) {
  const btn = $('toggleBtn');
  const statusEl = $('status');
  const liveBox = $('liveBox');
  const summaryBox = $('summaryBox');

  if (status.agentOn) {
    btn.textContent = 'Stop agent';
    btn.classList.remove('primary');
    btn.classList.add('danger');
    statusEl.textContent = 'Recording';
    statusEl.classList.add('on');
    liveBox.classList.remove('hidden');
    $('tabTitle').textContent = status.trackedTabTitle || '(loading…)';
    $('tabUrl').textContent = status.trackedTabUrl || '';
    $('eventCount').textContent = String(status.eventCount ?? 0);
    $('startedAt').textContent = status.startedAt
      ? new Date(status.startedAt).toLocaleTimeString()
      : '';
  } else {
    btn.textContent = 'Start agent';
    btn.classList.add('primary');
    btn.classList.remove('danger');
    statusEl.textContent = 'Idle';
    statusEl.classList.remove('on');
    liveBox.classList.add('hidden');
  }

  if (status.lastSummary) {
    summaryBox.classList.remove('hidden');
    $('summaryContent').innerHTML = formatSummary(status.lastSummary);
  } else {
    summaryBox.classList.add('hidden');
  }

  renderAuthoring(status);
  renderDemo(status);
}

function renderDemo(status) {
  const idle = $('demoIdle');
  const active = $('demoActive');
  if (status.activeDemo) {
    idle.classList.add('hidden');
    active.classList.remove('hidden');
    $('activeDemoName').textContent = status.activeDemo.demoName || '';
    $('activeStepLabel').textContent = `${status.activeDemo.stepIndex + 1} of ${status.activeDemo.totalSteps}`;
    $('activeStepTitle').textContent = status.activeDemo.currentTitle || '';
    const isLast = status.activeDemo.stepIndex + 1 === status.activeDemo.totalSteps;
    $('demoNextBtn').textContent = isLast ? 'Finish' : 'Next';
    const intentBlock = $('activeDemoIntentBlock');
    const intent = status.activeDemo.intent;
    if (intent) {
      intentBlock.classList.remove('hidden');
      $('activeDemoIntent').textContent = intent;
    } else {
      intentBlock.classList.add('hidden');
    }
  } else {
    idle.classList.remove('hidden');
    active.classList.add('hidden');
    populateDemoDropdown(status.demos || []);
  }
}

function populateDemoDropdown(demos) {
  const sel = $('demoSelect');
  const prev = sel.value;
  sel.innerHTML = '';
  if (demos.length === 0) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = 'No demos imported';
    sel.appendChild(opt);
    sel.disabled = true;
    $('startDemoBtn').disabled = true;
    $('deleteDemoBtn').disabled = true;
    return;
  }
  sel.disabled = false;
  $('startDemoBtn').disabled = false;
  $('deleteDemoBtn').disabled = false;
  for (const d of demos) {
    const opt = document.createElement('option');
    opt.value = d.id;
    opt.textContent = `${d.name} (${d.stepCount} step${d.stepCount === 1 ? '' : 's'})`;
    sel.appendChild(opt);
  }
  if (prev && demos.some((d) => d.id === prev)) sel.value = prev;
}

function renderAuthoring(status) {
  const recIdle = $('recIdle');
  const recActive = $('recActive');
  const recReady = $('recReady');
  const draft = status.draft;

  if (!draft) {
    recIdle.classList.remove('hidden');
    recActive.classList.add('hidden');
    recReady.classList.add('hidden');
    return;
  }

  if (draft.recording) {
    recIdle.classList.add('hidden');
    recActive.classList.remove('hidden');
    recReady.classList.add('hidden');
    $('recName').textContent = draft.name;
    $('recStepCount').textContent = String(draft.stepCount ?? 0);
    const last = draft.lastStep;
    $('recLastStep').textContent = last ? truncate(last.title || last.kind, 60) : '—';
    // Leaving the active state resets edit tracking so the next Ready binding starts fresh.
    resetIntentEditState();
  } else {
    recIdle.classList.add('hidden');
    recActive.classList.add('hidden');
    recReady.classList.remove('hidden');
    $('readyName').textContent = draft.name;
    $('readyStepCount').textContent = String(draft.stepCount ?? 0);
    populateIntentTextarea(draft);
    $('readyIntentSource').textContent =
      draft.intentSource ||
      (draft.intentGenerating ? 'generating…' : draft.intent ? 'unknown' : '—');
    applyIntentGeneratingUI(!!draft.intentGenerating, !!draft.intent);
  }
}

// Intent textarea binding. Tracks whether the user has typed in the textarea;
// once they have, we never overwrite their text. Resets across drafts.
let intentBoundDraftId = null;
let intentUserEdited = false;

function resetIntentEditState() {
  intentBoundDraftId = null;
  intentUserEdited = false;
}

function populateIntentTextarea(draft) {
  const ta = $('readyIntent');
  if (intentBoundDraftId !== draft.id) {
    intentBoundDraftId = draft.id;
    intentUserEdited = false;
    ta.value = draft.intent || '';
    return;
  }
  if (!intentUserEdited) {
    ta.value = draft.intent || '';
  }
}

function applyIntentGeneratingUI(isGenerating, hasIntent) {
  const ta = $('readyIntent');
  const regen = $('regenerateIntentBtn');
  const exp = $('exportBtn');
  if (isGenerating) {
    ta.placeholder = 'Generating intent (running the LLM)…';
    ta.disabled = true;
    regen.disabled = true;
    regen.textContent = 'Generating…';
    exp.disabled = true;
  } else {
    ta.placeholder = hasIntent
      ? ''
      : 'Intent not generated — write one or click Regenerate.';
    ta.disabled = false;
    regen.disabled = false;
    regen.textContent = 'Regenerate';
    exp.disabled = false;
  }
}

function truncate(s, n) {
  s = String(s);
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

function slugifyName(name) {
  return (
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'demo'
  );
}

function exportDraftAsFile(draft, intentOverride) {
  const intent = intentOverride != null ? intentOverride : draft.intent || null;
  const out = {
    id: draft.id,
    name: draft.name,
    description: '',
    intent: intent || null,
    intentSource: intent === draft.intent ? draft.intentSource || null : 'user-edited',
    startUrl: draft.startUrl || null,
    createdAt: new Date(draft.startedAt || Date.now()).toISOString(),
    steps: (draft.steps || []).map((s) => ({
      title: s.title,
      body: s.body,
      target: s.target ?? null,
      kind: s.kind,
    })),
  };
  const blob = new Blob([JSON.stringify(out, null, 2)], {
    type: 'application/json',
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${slugifyName(draft.name)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

function formatSummary(s) {
  const dur = Math.round((s.durationMs || 0) / 1000);
  const searches = s.stats?.searches || [];
  return `
    <div><span class="label">Duration:</span> ${dur}s</div>
    <div><span class="label">Sentiment:</span> ${escapeHtml(s.sentiment || '—')}</div>
    <div><span class="label">Engagement:</span> ${escapeHtml(s.signals?.engagement || '—')}</div>
    ${s.signals?.intent ? `<div><span class="label">Intent:</span> ${escapeHtml(s.signals.intent)}</div>` : ''}
    <div><span class="label">Source:</span> <span class="mono">${escapeHtml(s.aiSource || '—')}</span></div>
    <div class="summary-text">${escapeHtml(s.summary || '')}</div>
    ${
      searches.length
        ? `<div><span class="label">Searches:</span> ${searches
            .slice(0, 5)
            .map(escapeHtml)
            .join(' &middot; ')}</div>`
        : ''
    }
  `;
}

function escapeHtml(s) {
  return String(s).replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ]
  );
}

$('historyLink').addEventListener('click', (e) => {
  e.preventDefault();
  chrome.tabs.create({ url: chrome.runtime.getURL('history.html') });
});

$('toggleBtn').addEventListener('click', () => {
  $('toggleBtn').disabled = true;
  chrome.runtime.sendMessage({ type: 'toggleAgent' }, () => {
    $('toggleBtn').disabled = false;
    refresh();
  });
});

// ---------- demo recorder controls ----------

function showRecError(msg) {
  const el = $('recordError');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function hideRecError() {
  $('recordError').classList.add('hidden');
}

function startRecording() {
  const input = $('demoNameInput');
  const name = (input.value || '').trim();
  hideRecError();
  if (!name) {
    showRecError('Please enter a demo name.');
    input.focus();
    return;
  }
  $('recordBtn').disabled = true;
  chrome.runtime.sendMessage({ type: 'startRecording', name }, (resp) => {
    $('recordBtn').disabled = false;
    if (chrome.runtime.lastError || !resp?.ok) {
      showRecError(resp?.error || 'Failed to start recording.');
      return;
    }
    input.value = '';
    refresh();
  });
}

$('recordBtn').addEventListener('click', startRecording);
$('demoNameInput').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    e.preventDefault();
    startRecording();
  }
});

$('stopBtn').addEventListener('click', () => {
  const btn = $('stopBtn');
  btn.disabled = true;
  btn.textContent = 'Analyzing demo…';
  resetIntentEditState();
  chrome.runtime.sendMessage({ type: 'stopRecording' }, () => {
    btn.disabled = false;
    btn.textContent = 'Stop';
    refresh();
  });
});

$('readyIntent').addEventListener('input', () => {
  intentUserEdited = true;
});

$('regenerateIntentBtn').addEventListener('click', () => {
  const regen = $('regenerateIntentBtn');
  regen.disabled = true;
  regen.textContent = 'Generating…';
  // Allow the LLM result to flow back into the textarea by clearing the
  // edited flag — the user explicitly asked for a fresh one.
  intentUserEdited = false;
  chrome.runtime.sendMessage({ type: 'regenerateIntent' }, () => {
    refresh();
  });
});

$('cancelRecBtn').addEventListener('click', () => {
  if (!confirm('Discard this recording? Captured steps will be lost.')) return;
  chrome.runtime.sendMessage({ type: 'cancelRecording' }, refresh);
});

$('exportBtn').addEventListener('click', () => {
  const btn = $('exportBtn');
  btn.disabled = true;
  const editedIntent = ($('readyIntent').value || '').trim();
  chrome.runtime.sendMessage({ type: 'getDraft' }, (resp) => {
    if (resp?.draft) {
      exportDraftAsFile(resp.draft, editedIntent);
      chrome.runtime.sendMessage({ type: 'cancelRecording' }, () => {
        btn.disabled = false;
        refresh();
      });
    } else {
      btn.disabled = false;
      refresh();
    }
  });
});

$('discardBtn').addEventListener('click', () => {
  if (!confirm('Discard this recording? Captured steps will be lost.')) return;
  chrome.runtime.sendMessage({ type: 'cancelRecording' }, refresh);
});

// ---------- guided demo controls ----------

function showDemoError(msg) {
  const el = $('demoError');
  el.textContent = msg;
  el.classList.remove('hidden');
}
function hideDemoError() {
  $('demoError').classList.add('hidden');
}

$('importDemoBtn').addEventListener('click', () => $('demoFileInput').click());

$('demoFileInput').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const reader = new FileReader();
  reader.onerror = () => showDemoError('Could not read the file.');
  reader.onload = () => {
    let parsed;
    try {
      parsed = JSON.parse(String(reader.result));
    } catch {
      showDemoError('Invalid JSON file.');
      return;
    }
    chrome.runtime.sendMessage({ type: 'importDemo', demo: parsed }, (resp) => {
      if (resp?.ok) {
        hideDemoError();
        refresh();
      } else {
        showDemoError(resp?.error || 'Failed to import demo.');
      }
    });
  };
  reader.readAsText(file);
});

$('startDemoBtn').addEventListener('click', () => {
  const id = $('demoSelect').value;
  if (!id) return;
  $('startDemoBtn').disabled = true;
  chrome.runtime.sendMessage({ type: 'startDemo', id }, (resp) => {
    $('startDemoBtn').disabled = false;
    if (!resp?.ok) {
      showDemoError(resp?.error || 'Failed to start demo.');
    } else {
      hideDemoError();
    }
    refresh();
  });
});

$('deleteDemoBtn').addEventListener('click', () => {
  const id = $('demoSelect').value;
  if (!id) return;
  if (!confirm('Delete this demo from the library?')) return;
  chrome.runtime.sendMessage({ type: 'deleteDemo', id }, refresh);
});

$('demoNextBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'demoNext' }, refresh);
});
$('demoSkipBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'demoSkip' }, refresh);
});
$('demoStopBtn').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'demoStop' }, refresh);
});

refresh();
setInterval(refresh, 2000);
