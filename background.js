import { summarizeSession, summarizeDemoIntent } from './summarizer.js';

const STATE_KEY = 'agentState';
const HISTORY_KEY = 'sessionHistory';
const HISTORY_CAP = 50;
const DRAFT_KEY = 'draftDemo';
const DEMO_LIBRARY_KEY = 'demoLibrary';
const ACTIVE_DEMO_KEY = 'activeDemo';

// Serialize state read-modify-writes so concurrent events do not clobber each other.
let writeQueue = Promise.resolve();
function enqueue(fn) {
  const next = writeQueue.then(fn).catch((e) => {
    console.warn('[session-agent] write failed', e);
  });
  writeQueue = next;
  return next;
}

async function getState() {
  const result = await chrome.storage.local.get(STATE_KEY);
  return result[STATE_KEY] || { agentOn: false };
}

async function setState(state) {
  await chrome.storage.local.set({ [STATE_KEY]: state });
}

function newSessionId() {
  return [...crypto.getRandomValues(new Uint8Array(8))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

function extractSearchQuery(url) {
  try {
    const u = new URL(url);
    const params = u.searchParams;
    for (const k of ['q', 'query', 'search', 'wd', 'p']) {
      const v = params.get(k);
      if (v && v.trim()) return v.trim();
    }
  } catch {
    /* ignore */
  }
  return null;
}

async function startSession(tab) {
  const now = Date.now();
  const state = {
    agentOn: true,
    trackedTabId: tab.id,
    sessionId: newSessionId(),
    startedAt: now,
    initialUrl: tab.url,
    events: [
      {
        type: 'page_visit',
        url: tab.url,
        title: tab.title || '',
        timestamp: now,
      },
    ],
  };
  const initialQuery = extractSearchQuery(tab.url);
  if (initialQuery) {
    state.events.push({
      type: 'search_query',
      query: initialQuery,
      source: 'url',
      url: tab.url,
      timestamp: now,
    });
  }
  await setState(state);
}

async function stopSession() {
  const state = await getState();
  if (!state.agentOn) return null;
  const endedAt = Date.now();
  const session = {
    sessionId: state.sessionId,
    startedAt: state.startedAt,
    endedAt,
    initialUrl: state.initialUrl,
    events: state.events || [],
  };
  const summary = await summarizeSession(session);
  // Preserve the raw events with the saved summary so the history view can
  // render the full chronological log. Capped at HISTORY_CAP sessions overall.
  summary.events = session.events;

  const result = await chrome.storage.local.get(HISTORY_KEY);
  const history = result[HISTORY_KEY] || [];
  history.unshift(summary);
  if (history.length > HISTORY_CAP) history.length = HISTORY_CAP;
  await chrome.storage.local.set({ [HISTORY_KEY]: history });

  await setState({ agentOn: false });
  return summary;
}

async function appendEvent(event) {
  return enqueue(async () => {
    const state = await getState();
    if (!state.agentOn) return;
    state.events = state.events || [];
    state.events.push(event);
    await setState(state);
  });
}

// ---------- demo recorder (draft) helpers ----------

async function getDraft() {
  const result = await chrome.storage.local.get(DRAFT_KEY);
  return result[DRAFT_KEY] || null;
}

async function setDraft(draft) {
  if (draft == null) {
    await chrome.storage.local.remove(DRAFT_KEY);
  } else {
    await chrome.storage.local.set({ [DRAFT_KEY]: draft });
  }
}

function slugify(name) {
  return (
    String(name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'demo'
  );
}

function generateDemoId(name) {
  const suffix = [...crypto.getRandomValues(new Uint8Array(2))]
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
  return `${slugify(name)}-${suffix}`;
}

async function appendDraftStep(step, expectedTabId) {
  return enqueue(async () => {
    const draft = await getDraft();
    if (!draft || !draft.recording) return;
    if (expectedTabId != null && draft.tabId !== expectedTabId) return;
    draft.steps = draft.steps || [];
    draft.steps.push({ ...step, capturedAt: Date.now() });
    await setDraft(draft);
  });
}

function notifyTab(tabId, msg) {
  if (tabId == null) return;
  try {
    chrome.tabs.sendMessage(tabId, msg, () => {
      void chrome.runtime.lastError;
    });
  } catch {
    /* tab gone or no listener */
  }
}

// Generate (or regenerate) the draft's intent via the LLM. Maintains
// `intentGenerating` on the draft so the popup can render a clear
// "Generating intent…" state and keep its export button disabled.
async function generateIntentForDraft({ force = false } = {}) {
  const initial = await getDraft();
  if (!initial) return;
  if (!force && initial.intent) return;

  await enqueue(async () => {
    const fresh = await getDraft();
    if (!fresh) return;
    if (force) {
      fresh.intent = null;
      fresh.intentSource = null;
    }
    fresh.intentGenerating = true;
    await setDraft(fresh);
  });

  let intent = null;
  let source = null;
  try {
    const reread = await getDraft();
    if (reread) {
      const result = await summarizeDemoIntent(reread);
      intent = result.intent;
      source = result.source;
    }
  } catch (e) {
    console.warn('[session-agent] intent generation failed:', e);
  }

  await enqueue(async () => {
    const latest = await getDraft();
    if (!latest) return;
    if (intent) {
      latest.intent = intent;
      latest.intentSource = source;
    }
    latest.intentGenerating = false;
    await setDraft(latest);
  });
}

// ---------- guided demo (library + active) helpers ----------

async function getDemoLibrary() {
  const r = await chrome.storage.local.get(DEMO_LIBRARY_KEY);
  return r[DEMO_LIBRARY_KEY] || {};
}

async function setDemoLibrary(lib) {
  await chrome.storage.local.set({ [DEMO_LIBRARY_KEY]: lib });
}

async function getActiveDemo() {
  const r = await chrome.storage.local.get(ACTIVE_DEMO_KEY);
  return r[ACTIVE_DEMO_KEY] || null;
}

async function setActiveDemo(active) {
  if (active == null) await chrome.storage.local.remove(ACTIVE_DEMO_KEY);
  else await chrome.storage.local.set({ [ACTIVE_DEMO_KEY]: active });
}

function validateImportedDemo(demo) {
  if (!demo || typeof demo !== 'object') {
    throw new Error('Demo must be a JSON object.');
  }
  const name = String(demo.name || '').trim();
  if (!name) throw new Error('Demo "name" is required.');
  if (!Array.isArray(demo.steps) || demo.steps.length === 0) {
    throw new Error('Demo "steps" must be a non-empty array.');
  }
  const steps = demo.steps.map((s, i) => {
    if (!s || typeof s !== 'object') {
      throw new Error(`Step ${i + 1} must be an object.`);
    }
    const title = String(s.title || '').trim();
    const body = String(s.body || '').trim();
    if (!title) throw new Error(`Step ${i + 1}: "title" is required.`);
    if (!body) throw new Error(`Step ${i + 1}: "body" is required.`);
    return {
      title,
      body,
      target: s.target ? String(s.target) : null,
      kind: s.kind ? String(s.kind) : 'click',
    };
  });
  return {
    id: demo.id ? String(demo.id) : generateDemoId(name),
    name,
    description: demo.description ? String(demo.description) : '',
    intent: demo.intent ? String(demo.intent).slice(0, 2000) : null,
    intentSource: demo.intentSource ? String(demo.intentSource) : null,
    startUrl: demo.startUrl || null,
    createdAt: demo.createdAt || new Date().toISOString(),
    steps,
  };
}

async function emitDemoEvent(active, event) {
  // Only logged into the session if recorder is on AND demo's tab matches.
  const state = await getState();
  if (!state.agentOn || active.tabId !== state.trackedTabId) return;
  await appendEvent({ ...event, timestamp: Date.now() });
}

function pushDemoState(tabId, active, demo) {
  notifyTab(tabId, {
    type: 'demoState',
    state: { active: true, demo, stepIndex: active.stepIndex },
  });
}

async function advanceStep(disposition) {
  const active = await getActiveDemo();
  if (!active) return;
  const lib = await getDemoLibrary();
  const demo = lib[active.demoId];
  if (!demo) {
    await enqueue(() => setActiveDemo(null));
    return;
  }
  const stepDuration = Date.now() - (active.currentStepStartedAt || active.startedAt);
  await emitDemoEvent(active, {
    type: disposition === 'skipped' ? 'step_skipped' : 'step_completed',
    demoId: demo.id,
    stepIndex: active.stepIndex,
    durationMs: stepDuration,
  });

  const nextIndex = active.stepIndex + 1;
  if (nextIndex >= demo.steps.length) {
    await emitDemoEvent(active, {
      type: 'demo_completed',
      demoId: demo.id,
      completedSteps: nextIndex,
      totalSteps: demo.steps.length,
    });
    notifyTab(active.tabId, { type: 'demoState', state: { active: false } });
    await enqueue(() => setActiveDemo(null));
    return;
  }

  active.stepIndex = nextIndex;
  active.currentStepStartedAt = Date.now();
  await enqueue(() => setActiveDemo(active));
  await emitDemoEvent(active, {
    type: 'step_started',
    demoId: demo.id,
    stepIndex: nextIndex,
    title: demo.steps[nextIndex]?.title || '',
  });
  pushDemoState(active.tabId, active, demo);
}

async function stopActiveDemo() {
  const active = await getActiveDemo();
  if (!active) return;
  const lib = await getDemoLibrary();
  const demo = lib[active.demoId];
  if (demo) {
    await emitDemoEvent(active, {
      type: 'demo_stopped',
      demoId: demo.id,
      completedSteps: active.stepIndex,
      totalSteps: demo.steps.length,
    });
  }
  notifyTab(active.tabId, { type: 'demoState', state: { active: false } });
  await enqueue(() => setActiveDemo(null));
}

// ---------- message routing ----------

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  (async () => {
    try {
      if (msg?.type === 'toggleAgent') {
        const state = await getState();
        if (state.agentOn) {
          const summary = await enqueue(() => stopSession());
          sendResponse({ ok: true, agentOn: false, lastSummary: summary });
        } else {
          const [tab] = await chrome.tabs.query({
            active: true,
            currentWindow: true,
          });
          if (!tab) {
            sendResponse({ ok: false, error: 'No active tab' });
            return;
          }
          await enqueue(() => startSession(tab));
          sendResponse({
            ok: true,
            agentOn: true,
            trackedTabId: tab.id,
            trackedUrl: tab.url,
          });
        }
        return;
      }

      if (msg?.type === 'getStatus') {
        const state = await getState();
        const result = await chrome.storage.local.get(HISTORY_KEY);
        const history = result[HISTORY_KEY] || [];
        let trackedTab = null;
        if (state.agentOn && state.trackedTabId != null) {
          try {
            trackedTab = await chrome.tabs.get(state.trackedTabId);
          } catch {
            /* tab gone */
          }
        }
        const draft = await getDraft();
        const draftSummary = draft
          ? {
              name: draft.name,
              id: draft.id,
              startedAt: draft.startedAt,
              endedAt: draft.endedAt ?? null,
              tabId: draft.tabId,
              recording: !!draft.recording,
              stepCount: (draft.steps || []).length,
              lastStep: (draft.steps || []).slice(-1)[0] || null,
              intent: draft.intent || null,
              intentSource: draft.intentSource || null,
              intentGenerating: !!draft.intentGenerating,
            }
          : null;
        const activeDemo = await getActiveDemo();
        const lib = await getDemoLibrary();
        let activeDemoSummary = null;
        if (activeDemo && lib[activeDemo.demoId]) {
          const d = lib[activeDemo.demoId];
          activeDemoSummary = {
            demoId: d.id,
            demoName: d.name,
            stepIndex: activeDemo.stepIndex,
            totalSteps: d.steps.length,
            currentTitle: d.steps[activeDemo.stepIndex]?.title || '',
            tabId: activeDemo.tabId,
            intent: d.intent || null,
          };
        }
        const demos = Object.values(lib).map((d) => ({
          id: d.id,
          name: d.name,
          stepCount: (d.steps || []).length,
        }));
        sendResponse({
          agentOn: !!state.agentOn,
          trackedTabId: state.trackedTabId ?? null,
          startedAt: state.startedAt ?? null,
          eventCount: (state.events || []).length,
          trackedTabTitle: trackedTab?.title || null,
          trackedTabUrl: trackedTab?.url || null,
          lastSummary: history[0] || null,
          draft: draftSummary,
          activeDemo: activeDemoSummary,
          demos,
        });
        return;
      }

      if (msg?.type === 'getHistory') {
        const result = await chrome.storage.local.get(HISTORY_KEY);
        sendResponse({ history: result[HISTORY_KEY] || [] });
        return;
      }

      if (msg?.type === 'contentEvent') {
        const state = await getState();
        if (!state.agentOn || sender.tab?.id !== state.trackedTabId) {
          sendResponse({ ok: false, ignored: true });
          return;
        }
        await appendEvent({
          ...msg.event,
          tabId: sender.tab.id,
          timestamp: Date.now(),
        });
        sendResponse({ ok: true });
        return;
      }

      // ---------- demo recorder messages ----------

      if (msg?.type === 'startRecording') {
        const existing = await getDraft();
        if (existing && existing.recording) {
          sendResponse({ ok: false, error: 'A recording is already in progress' });
          return;
        }
        const name = (msg.name || '').trim();
        if (!name) {
          sendResponse({ ok: false, error: 'Demo name is required' });
          return;
        }
        const [tab] = await chrome.tabs.query({
          active: true,
          currentWindow: true,
        });
        if (!tab || tab.id == null) {
          sendResponse({ ok: false, error: 'No active tab' });
          return;
        }
        if (tab.url && /^(chrome|chrome-extension|edge|about):/i.test(tab.url)) {
          sendResponse({ ok: false, error: 'Cannot record on this page' });
          return;
        }
        const newDraft = {
          name,
          id: generateDemoId(name),
          startedAt: Date.now(),
          tabId: tab.id,
          startUrl: tab.url || null,
          recording: true,
          steps: [],
        };
        await enqueue(() => setDraft(newDraft));
        notifyTab(tab.id, { type: 'recorderState', recording: true });
        sendResponse({ ok: true, draft: newDraft });
        return;
      }

      if (msg?.type === 'stopRecording') {
        const initial = await getDraft();
        if (!initial) {
          sendResponse({ ok: false, error: 'No draft' });
          return;
        }
        if (initial.recording) {
          await enqueue(async () => {
            const fresh = await getDraft();
            if (!fresh) return;
            fresh.recording = false;
            fresh.endedAt = Date.now();
            await setDraft(fresh);
          });
          notifyTab(initial.tabId, { type: 'recorderState', recording: false });
        }
        await generateIntentForDraft();
        const finalDraft = await getDraft();
        sendResponse({ ok: true, draft: finalDraft });
        return;
      }

      if (msg?.type === 'regenerateIntent') {
        await generateIntentForDraft({ force: true });
        const refreshed = await getDraft();
        sendResponse({ ok: true, draft: refreshed });
        return;
      }

      if (msg?.type === 'cancelRecording') {
        const draft = await getDraft();
        if (draft) {
          notifyTab(draft.tabId, { type: 'recorderState', recording: false });
        }
        await enqueue(() => setDraft(null));
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === 'getDraft') {
        const draft = await getDraft();
        sendResponse({ draft: draft || null });
        return;
      }

      if (msg?.type === 'isRecordingThisTab') {
        const draft = await getDraft();
        const isThis = !!(
          draft &&
          draft.recording &&
          sender.tab?.id === draft.tabId
        );
        sendResponse({ recording: isThis });
        return;
      }

      if (msg?.type === 'recordedAction') {
        const draft = await getDraft();
        if (
          !draft ||
          !draft.recording ||
          sender.tab?.id !== draft.tabId
        ) {
          sendResponse({ ok: false, ignored: true });
          return;
        }
        await appendDraftStep(msg.step, sender.tab.id);
        sendResponse({ ok: true });
        return;
      }

      // ---------- guided demo messages ----------

      if (msg?.type === 'importDemo') {
        try {
          const validated = validateImportedDemo(msg.demo);
          const lib = await getDemoLibrary();
          lib[validated.id] = validated;
          await setDemoLibrary(lib);
          sendResponse({ ok: true, demo: validated });
        } catch (e) {
          sendResponse({ ok: false, error: String(e?.message || e) });
        }
        return;
      }

      if (msg?.type === 'listDemos') {
        const lib = await getDemoLibrary();
        sendResponse({ demos: Object.values(lib) });
        return;
      }

      if (msg?.type === 'deleteDemo') {
        const lib = await getDemoLibrary();
        delete lib[msg.id];
        await setDemoLibrary(lib);
        const active = await getActiveDemo();
        if (active && active.demoId === msg.id) {
          await stopActiveDemo();
        }
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === 'startDemo') {
        const existing = await getActiveDemo();
        if (existing) {
          sendResponse({ ok: false, error: 'A demo is already running.' });
          return;
        }
        const lib = await getDemoLibrary();
        const demo = lib[msg.id];
        if (!demo) {
          sendResponse({ ok: false, error: 'Demo not found.' });
          return;
        }
        const [tab] = await chrome.tabs.query({
          active: true,
          currentWindow: true,
        });
        if (!tab || tab.id == null) {
          sendResponse({ ok: false, error: 'No active tab.' });
          return;
        }
        if (tab.url && /^(chrome|chrome-extension|edge|about):/i.test(tab.url)) {
          sendResponse({ ok: false, error: 'Cannot run a demo on this page.' });
          return;
        }
        const active = {
          demoId: demo.id,
          stepIndex: 0,
          tabId: tab.id,
          startedAt: Date.now(),
          currentStepStartedAt: Date.now(),
        };
        await enqueue(() => setActiveDemo(active));
        await emitDemoEvent(active, {
          type: 'demo_started',
          demoId: demo.id,
          name: demo.name,
          totalSteps: demo.steps.length,
        });
        await emitDemoEvent(active, {
          type: 'step_started',
          demoId: demo.id,
          stepIndex: 0,
          title: demo.steps[0]?.title || '',
        });
        pushDemoState(tab.id, active, demo);
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === 'demoNext') {
        await advanceStep('completed');
        sendResponse({ ok: true });
        return;
      }
      if (msg?.type === 'demoSkip') {
        await advanceStep('skipped');
        sendResponse({ ok: true });
        return;
      }
      if (msg?.type === 'demoStop') {
        await stopActiveDemo();
        sendResponse({ ok: true });
        return;
      }

      if (msg?.type === 'getDemoStateForThisTab') {
        const active = await getActiveDemo();
        if (!active || sender.tab?.id !== active.tabId) {
          sendResponse({ active: false });
          return;
        }
        const lib = await getDemoLibrary();
        const demo = lib[active.demoId];
        if (!demo) {
          sendResponse({ active: false });
          return;
        }
        sendResponse({
          active: true,
          demo,
          stepIndex: active.stepIndex,
        });
        return;
      }

      sendResponse({ ok: false, error: 'unknown message' });
    } catch (e) {
      console.warn('[session-agent] handler error', e);
      sendResponse({ ok: false, error: String(e) });
    }
  })();
  return true; // keep the channel open for async sendResponse
});

// ---------- navigation events ----------

async function handleNav(details) {
  if (details.frameId !== 0) return;
  const state = await getState();
  const draft = await getDraft();

  // ---- session recorder side ----
  if (state.agentOn && details.tabId === state.trackedTabId) {
    let title = '';
    try {
      const tab = await chrome.tabs.get(details.tabId);
      title = tab.title || '';
    } catch {
      /* ignore */
    }
    const events = state.events || [];
    const lastVisit = [...events].reverse().find((e) => e.type === 'page_visit');
    const dupe =
      lastVisit &&
      lastVisit.url === details.url &&
      Date.now() - lastVisit.timestamp < 1500;
    if (!dupe) {
      await appendEvent({
        type: 'page_visit',
        url: details.url,
        title,
        timestamp: Date.now(),
      });
      const q = extractSearchQuery(details.url);
      if (q) {
        await appendEvent({
          type: 'search_query',
          query: q,
          source: 'url',
          url: details.url,
          timestamp: Date.now(),
        });
      }
    }
  }

  // ---- demo recorder side ----
  if (draft && draft.recording && details.tabId === draft.tabId) {
    const steps = draft.steps || [];
    const last = steps[steps.length - 1];
    // Click-triggered navigations are redundant with the click step itself;
    // drop them if a click landed within the last 2s.
    const recentClick =
      last &&
      last.kind === 'click' &&
      Date.now() - (last.capturedAt || 0) < 2000;
    const dupeNav =
      last &&
      last.kind === 'navigation' &&
      (last.capturedUrl === details.url ||
        Date.now() - (last.capturedAt || 0) < 1500);

    if (!recentClick && !dupeNav) {
      let pathOrHost = details.url;
      let pageTitle = '';
      try {
        const tab = await chrome.tabs.get(details.tabId);
        pageTitle = (tab.title || '').trim();
        const u = new URL(details.url);
        pathOrHost = u.pathname && u.pathname !== '/' ? u.pathname : u.hostname;
      } catch {
        /* keep raw */
      }
      const titleShort =
        pageTitle && pageTitle.length > 40
          ? pageTitle.slice(0, 39) + '…'
          : pageTitle;
      await appendDraftStep(
        {
          kind: 'navigation',
          target: null,
          title: titleShort ? `Open '${titleShort}'` : `Go to ${pathOrHost}`,
          body: titleShort
            ? `Open the '${titleShort}' page.`
            : `Navigate to ${pathOrHost}.`,
          capturedUrl: details.url,
        },
        details.tabId
      );
    }
  }
}

chrome.webNavigation.onCompleted.addListener(handleNav);
chrome.webNavigation.onHistoryStateUpdated.addListener(handleNav);

// ---------- tab focus / removal ----------

chrome.tabs.onActivated.addListener(async ({ tabId }) => {
  const state = await getState();
  if (!state.agentOn || state.trackedTabId == null) return;

  const events = state.events || [];
  const lastFocus = [...events]
    .reverse()
    .find((e) => e.type === 'tab_focus' || e.type === 'tab_blur');

  if (tabId === state.trackedTabId) {
    if (!lastFocus || lastFocus.type === 'tab_blur') {
      await appendEvent({ type: 'tab_focus', timestamp: Date.now() });
    }
  } else {
    if (!lastFocus || lastFocus.type === 'tab_focus') {
      await appendEvent({ type: 'tab_blur', timestamp: Date.now() });
    }
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  const state = await getState();
  if (state.agentOn && tabId === state.trackedTabId) {
    // Tracked tab is gone — finalize so the events aren't lost. The user wanted
    // toggle-off as the canonical end, but a closed tab can't be tracked further.
    await enqueue(() => stopSession());
  }
  const draft = await getDraft();
  if (draft && draft.recording && tabId === draft.tabId) {
    // Closing the recording tab finalizes the draft. The popup will surface
    // an Export / Discard prompt next time it's opened.
    await enqueue(async () => {
      const fresh = await getDraft();
      if (fresh && fresh.recording) {
        fresh.recording = false;
        fresh.endedAt = Date.now();
        await setDraft(fresh);
      }
    });
    // Fire-and-forget intent generation so the popup later opens to a ready
    // state instead of having to click anything. The service worker stays
    // alive while a pending promise is in flight.
    generateIntentForDraft().catch((e) =>
      console.warn('[session-agent] tab-close intent gen failed:', e)
    );
  }
  const active = await getActiveDemo();
  if (active && tabId === active.tabId) {
    await stopActiveDemo();
  }
});
