// Guided Demo viewer. Renders a fixed side panel on the right of the
// viewport with: demo name, progress bar, intent, current step, full step
// list, and Next/Skip/Stop controls. Keeps the highlight ring around the
// current step's target element so the user still knows where to interact.

(function () {
  const HOST_ID = '__session-agent-demo-overlay__';
  const MINIMIZED_KEY = '__session_agent_demo_minimized__';

  let host = null;
  let shadow = null;
  let currentState = null; // { active, demo, stepIndex }
  let observer = null;
  let scrollHandler = null;
  let resizeHandler = null;
  let resizeRaf = null;
  let firstMount = true;

  const CSS = `
    :host { all: initial; }

    .ring {
      position: fixed;
      pointer-events: none;
      box-shadow: 0 0 0 3px #2563eb, 0 0 0 6px rgba(37, 99, 235, 0.25);
      border-radius: 6px;
      transition: top 0.18s ease, left 0.18s ease, width 0.18s ease, height 0.18s ease;
      z-index: 2147483646;
    }

    .panel {
      position: fixed;
      top: 16px;
      right: 16px;
      bottom: 16px;
      width: 360px;
      max-width: calc(100vw - 32px);
      background: #ffffff;
      border-radius: 12px;
      box-shadow:
        0 16px 40px rgba(0, 0, 0, 0.18),
        0 0 0 1px rgba(0, 0, 0, 0.06);
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      font-size: 13px;
      color: #1f2937;
      display: flex;
      flex-direction: column;
      z-index: 2147483647;
      overflow: hidden;
    }
    .panel.first-mount { animation: slidein 0.25s ease; }
    @keyframes slidein {
      from { transform: translateX(24px); opacity: 0; }
      to   { transform: translateX(0);    opacity: 1; }
    }

    /* ---------- header ---------- */
    .header {
      display: flex;
      align-items: center;
      gap: 8px;
      padding: 12px 14px;
      border-bottom: 1px solid #f3f4f6;
      background: linear-gradient(180deg, #f9fafb 0%, #ffffff 100%);
    }
    .header .brand {
      flex: 1;
      font-weight: 600;
      font-size: 12px;
      letter-spacing: 0.02em;
      color: #1f2937;
    }
    .header .brand .dot {
      display: inline-block;
      width: 8px;
      height: 8px;
      border-radius: 50%;
      background: #2563eb;
      margin-right: 6px;
      vertical-align: middle;
      box-shadow: 0 0 0 4px rgba(37, 99, 235, 0.15);
    }
    .header button {
      background: transparent;
      border: 0;
      cursor: pointer;
      color: #6b7280;
      padding: 4px 6px;
      border-radius: 4px;
      font-size: 16px;
      line-height: 1;
    }
    .header button:hover { background: #f3f4f6; color: #1f2937; }

    /* ---------- body ---------- */
    .body {
      flex: 1;
      overflow-y: auto;
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 14px;
    }
    .body::-webkit-scrollbar { width: 8px; }
    .body::-webkit-scrollbar-thumb { background: #e5e7eb; border-radius: 4px; }

    /* Demo info */
    .demo-name {
      font-size: 15px;
      font-weight: 600;
      margin-bottom: 8px;
      color: #111827;
      line-height: 1.3;
    }
    .progress-row {
      display: flex;
      justify-content: space-between;
      align-items: center;
      margin-bottom: 4px;
      font-size: 11px;
      color: #6b7280;
      letter-spacing: 0.02em;
    }
    .progress-bar {
      height: 6px;
      background: #e5e7eb;
      border-radius: 3px;
      overflow: hidden;
    }
    .progress-bar .fill {
      height: 100%;
      background: linear-gradient(90deg, #2563eb 0%, #3b82f6 100%);
      transition: width 0.3s ease;
    }

    /* Intent box */
    .intent {
      background: #eff6ff;
      border-left: 3px solid #2563eb;
      border-radius: 6px;
      padding: 10px 12px;
    }
    .intent .label {
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #1e3a8a;
      font-weight: 700;
      margin-bottom: 4px;
    }
    .intent .text {
      line-height: 1.5;
      color: #1f2937;
      font-size: 12.5px;
      white-space: pre-wrap;
    }

    /* Current step card */
    .current-step {
      border: 1px solid #dbeafe;
      background: #fafbff;
      border-radius: 8px;
      padding: 12px 14px;
    }
    .current-step .step-pill {
      display: inline-block;
      font-size: 10px;
      padding: 2px 8px;
      border-radius: 999px;
      background: #2563eb;
      color: #fff;
      font-weight: 600;
      letter-spacing: 0.04em;
      text-transform: uppercase;
      margin-bottom: 6px;
    }
    .current-step h3 {
      margin: 0 0 6px;
      font-size: 14.5px;
      font-weight: 600;
      line-height: 1.3;
      color: #111827;
    }
    .current-step p {
      margin: 0;
      line-height: 1.5;
      color: #374151;
      white-space: pre-wrap;
      font-size: 13px;
    }
    .target-warn {
      margin-top: 10px;
      font-size: 11px;
      padding: 6px 8px;
      background: #fef3c7;
      color: #92400e;
      border-radius: 4px;
      line-height: 1.4;
    }

    /* Step list (collapsible) */
    details.steps-section { }
    details.steps-section > summary {
      cursor: pointer;
      font-size: 10px;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      color: #6b7280;
      font-weight: 700;
      list-style: none;
      padding: 4px 0;
      user-select: none;
    }
    details.steps-section > summary::-webkit-details-marker { display: none; }
    details.steps-section > summary::before { content: '▸'; margin-right: 6px; display: inline-block; transition: transform 0.15s; }
    details.steps-section[open] > summary::before { transform: rotate(90deg); }
    .steplist {
      display: flex;
      flex-direction: column;
      gap: 2px;
      padding-top: 6px;
    }
    .step-item {
      display: flex;
      gap: 10px;
      padding: 6px 8px;
      border-radius: 6px;
      font-size: 12px;
      color: #4b5563;
      align-items: flex-start;
      line-height: 1.4;
    }
    .step-item.done { color: #9ca3af; }
    .step-item.done .step-title { text-decoration: line-through; text-decoration-color: rgba(0,0,0,0.15); }
    .step-item.current {
      background: #eff6ff;
      color: #1e3a8a;
      font-weight: 600;
    }
    .marker {
      flex: 0 0 auto;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 10px;
      font-weight: 700;
      background: #e5e7eb;
      color: #6b7280;
      margin-top: 1px;
    }
    .step-item.done .marker { background: #10b981; color: #fff; }
    .step-item.current .marker { background: #2563eb; color: #fff; box-shadow: 0 0 0 3px rgba(37, 99, 235, 0.22); }
    .step-title { flex: 1; }

    /* Footer */
    .footer {
      padding: 12px 14px;
      border-top: 1px solid #f3f4f6;
      background: #fafafa;
      display: grid;
      grid-template-columns: 2fr 1fr;
      gap: 6px;
    }
    .footer button {
      padding: 8px 12px;
      border-radius: 6px;
      font-size: 13px;
      border: 0;
      cursor: pointer;
      font-family: inherit;
      font-weight: 500;
    }
    .footer .primary { background: #2563eb; color: #fff; }
    .footer .primary:hover { background: #1d4ed8; }
    .footer .ghost { background: transparent; border: 1px solid #d1d5db; color: #374151; }
    .footer .ghost:hover { background: #f3f4f6; }
    .footer .danger {
      grid-column: 1 / -1;
      background: transparent;
      color: #b91c1c;
      border: 1px solid #fecaca;
    }
    .footer .danger:hover { background: #fef2f2; }

    /* Minimized handle */
    .handle {
      position: fixed;
      top: 16px;
      right: 16px;
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: #2563eb;
      color: #fff;
      box-shadow: 0 8px 24px rgba(37, 99, 235, 0.35);
      cursor: pointer;
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 700;
      font-size: 13px;
      z-index: 2147483647;
      letter-spacing: 0.02em;
      border: 0;
      font-family: inherit;
    }
    .handle:hover { background: #1d4ed8; }
  `;

  function isMinimized() {
    try {
      return sessionStorage.getItem(MINIMIZED_KEY) === '1';
    } catch {
      return false;
    }
  }
  function setMinimized(v) {
    try {
      sessionStorage.setItem(MINIMIZED_KEY, v ? '1' : '0');
    } catch {
      /* ignore */
    }
  }

  function ensureShadow() {
    if (host && document.body && document.body.contains(host)) return shadow;
    if (!document.body) return null;
    host = document.createElement('div');
    host.id = HOST_ID;
    host.style.all = 'initial';
    document.body.appendChild(host);
    shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    shadow.appendChild(style);
    firstMount = true;
    return shadow;
  }

  function teardown() {
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (scrollHandler) {
      window.removeEventListener('scroll', scrollHandler, true);
      scrollHandler = null;
    }
    if (resizeHandler) {
      window.removeEventListener('resize', resizeHandler);
      resizeHandler = null;
    }
    if (host && host.parentNode) host.parentNode.removeChild(host);
    host = null;
    shadow = null;
    firstMount = true;
    setMinimized(false);
  }

  function findTarget(selector) {
    if (!selector) return null;
    try {
      return document.querySelector(selector);
    } catch {
      return null;
    }
  }

  function esc(s) {
    return String(s ?? '').replace(
      /[&<>"']/g,
      (c) =>
        ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]
    );
  }

  function render() {
    const s = currentState;
    if (!s || !s.active || !s.demo) {
      teardown();
      return;
    }
    const sr = ensureShadow();
    if (!sr) return;
    const step = s.demo.steps[s.stepIndex];
    if (!step) {
      teardown();
      return;
    }

    sr.querySelectorAll('.panel, .ring, .handle').forEach((el) => el.remove());

    if (isMinimized()) {
      const handle = document.createElement('button');
      handle.className = 'handle';
      handle.title = 'Expand demo viewer';
      handle.textContent = `${s.stepIndex + 1}/${s.demo.steps.length}`;
      handle.addEventListener('click', () => {
        setMinimized(false);
        render();
      });
      sr.appendChild(handle);
      // Still anchor the ring so the user sees the target while minimized.
      addRingIfTargetExists(sr, step);
      setupAnchorListeners(step.target);
      anchor();
      return;
    }

    const panel = document.createElement('div');
    panel.className = `panel${firstMount ? ' first-mount' : ''}`;
    firstMount = false;

    const total = s.demo.steps.length;
    const isLast = s.stepIndex + 1 === total;
    const pct = Math.round(((s.stepIndex + 1) / total) * 100);
    const targetEl = step.target ? findTarget(step.target) : null;

    const stepListHtml = s.demo.steps
      .map((st, i) => {
        const cls =
          i < s.stepIndex
            ? 'done'
            : i === s.stepIndex
            ? 'current'
            : '';
        const markerContent = i < s.stepIndex ? '✓' : String(i + 1);
        return `
          <div class="step-item ${cls}">
            <span class="marker">${markerContent}</span>
            <span class="step-title">${esc(st.title || `Step ${i + 1}`)}</span>
          </div>
        `;
      })
      .join('');

    panel.innerHTML = `
      <div class="header">
        <span class="brand"><span class="dot"></span>Session Agent · Demo</span>
        <button title="Minimize" data-action="minimize">−</button>
        <button title="Stop demo" data-action="stop">×</button>
      </div>
      <div class="body">
        <div>
          <div class="demo-name">${esc(s.demo.name || 'Demo')}</div>
          <div class="progress-row">
            <span>Step ${s.stepIndex + 1} of ${total}</span>
            <span>${pct}%</span>
          </div>
          <div class="progress-bar"><div class="fill" style="width: ${pct}%"></div></div>
        </div>

        ${
          s.demo.intent
            ? `<div class="intent">
                 <div class="label">Demo intent</div>
                 <div class="text">${esc(s.demo.intent)}</div>
               </div>`
            : ''
        }

        <div class="current-step">
          <span class="step-pill">Current step</span>
          <h3>${esc(step.title || '')}</h3>
          <p>${esc(step.body || '')}</p>
          ${
            step.target && !targetEl
              ? `<div class="target-warn">Target not on this page — use Next when ready, or wait for it to appear.</div>`
              : ''
          }
        </div>

        <details class="steps-section"${total <= 8 ? ' open' : ''}>
          <summary>All steps (${total})</summary>
          <div class="steplist">${stepListHtml}</div>
        </details>
      </div>
      <div class="footer">
        <button class="primary" data-action="next">${isLast ? 'Finish' : 'Next →'}</button>
        <button class="ghost" data-action="skip">Skip</button>
        <button class="danger" data-action="stop">Stop demo</button>
      </div>
    `;

    panel.addEventListener('click', (e) => {
      const btn = e.target instanceof Element ? e.target.closest('button') : null;
      if (!btn) return;
      const action = btn.getAttribute('data-action');
      if (action === 'minimize') {
        setMinimized(true);
        render();
        return;
      }
      if (action === 'next') sendAction('demoNext');
      else if (action === 'skip') sendAction('demoSkip');
      else if (action === 'stop') sendAction('demoStop');
    });

    sr.appendChild(panel);

    addRingIfTargetExists(sr, step);
    setupAnchorListeners(step.target);
    anchor();
  }

  function addRingIfTargetExists(sr, step) {
    if (!step.target) return;
    if (!findTarget(step.target)) return;
    const ring = document.createElement('div');
    ring.className = 'ring';
    sr.appendChild(ring);
  }

  function anchor() {
    if (!shadow || !currentState || !currentState.demo) return;
    const ring = shadow.querySelector('.ring');
    if (!ring) return;

    const step = currentState.demo.steps[currentState.stepIndex];
    if (!step) return;
    const targetEl = step.target ? findTarget(step.target) : null;
    if (!targetEl) {
      ring.remove();
      return;
    }
    const rect = targetEl.getBoundingClientRect();
    ring.style.top = `${rect.top - 4}px`;
    ring.style.left = `${rect.left - 4}px`;
    ring.style.width = `${rect.width + 8}px`;
    ring.style.height = `${rect.height + 8}px`;
  }

  function setupAnchorListeners(targetSelector) {
    if (!scrollHandler) {
      scrollHandler = anchor;
      window.addEventListener('scroll', scrollHandler, true);
    }
    if (!resizeHandler) {
      resizeHandler = () => {
        if (resizeRaf) cancelAnimationFrame(resizeRaf);
        resizeRaf = requestAnimationFrame(anchor);
      };
      window.addEventListener('resize', resizeHandler);
    }

    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (targetSelector && !findTarget(targetSelector)) {
      observer = new MutationObserver(() => {
        if (findTarget(targetSelector)) render();
      });
      if (document.body) {
        observer.observe(document.body, { childList: true, subtree: true });
      }
    }
  }

  function sendAction(type) {
    try {
      chrome.runtime.sendMessage({ type }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      /* ignore */
    }
  }

  // ---- bootstrap ----

  chrome.runtime.sendMessage({ type: 'getDemoStateForThisTab' }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp?.active) {
      currentState = { active: true, demo: resp.demo, stepIndex: resp.stepIndex };
      render();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'demoState') {
      currentState = msg.state;
      render();
    }
  });
})();
