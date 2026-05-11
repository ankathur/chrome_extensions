// Demo Recorder content script. Captures clicks and form submits on the
// recording tab and ships them to the background as draft demo steps.
// Inactive on tabs that aren't the current recording target.

(function () {
  let recording = false;
  let listenersAttached = false;

  chrome.runtime.sendMessage({ type: 'isRecordingThisTab' }, (resp) => {
    if (chrome.runtime.lastError) return;
    if (resp?.recording) {
      recording = true;
      attachListeners();
    }
  });

  chrome.runtime.onMessage.addListener((msg) => {
    if (msg?.type === 'recorderState') {
      const wasRecording = recording;
      recording = !!msg.recording;
      if (recording && !wasRecording) attachListeners();
    }
  });

  function attachListeners() {
    if (listenersAttached) return;
    listenersAttached = true;
    document.addEventListener('click', onClick, true);
    document.addEventListener('submit', onSubmit, true);
  }

  function onClick(e) {
    if (!recording) return;
    const raw = e.target;
    if (!(raw instanceof Element)) return;
    const el =
      raw.closest(
        'button, a, [role="button"], input[type="submit"], input[type="button"], input[type="checkbox"], input[type="radio"], summary, [role="link"], [role="menuitem"]'
      ) || raw;
    const selector = bestSelector(el);
    const label = describeElement(el);
    const kind = classifyClick(el);
    const step = buildClickStep(el, selector, label, kind);
    safeSend({ type: 'recordedAction', step });
  }

  function onSubmit(e) {
    if (!recording) return;
    const form = e.target;
    if (!(form instanceof HTMLFormElement)) return;
    const selector = bestSelector(form);
    const label = describeElement(form);
    const isLabelMeaningful = label && label !== 'form';
    safeSend({
      type: 'recordedAction',
      step: {
        kind: 'form_submit',
        target: selector,
        title: 'Submit form',
        body: isLabelMeaningful ? `Submit the '${truncate(label, 40)}' form.` : 'Submit the form.',
        capturedUrl: location.href,
      },
    });
  }

  function classifyClick(el) {
    const tag = el.tagName.toLowerCase();
    if (tag === 'a' || el.getAttribute('role') === 'link') return 'link';
    if (tag === 'button' || el.getAttribute('role') === 'button') return 'button';
    if (tag === 'input') {
      const type = (el.getAttribute('type') || 'text').toLowerCase();
      if (type === 'submit' || type === 'button') return 'button';
      if (type === 'checkbox' || type === 'radio') return 'toggle';
    }
    return 'other';
  }

  function nounByKind(el, kind) {
    if (kind === 'link') return 'link';
    if (kind === 'button') return 'button';
    if (kind === 'toggle') {
      const type = (el.getAttribute('type') || '').toLowerCase();
      return type === 'radio' ? 'option' : 'checkbox';
    }
    return el.tagName.toLowerCase();
  }

  function buildClickStep(el, selector, label, kind) {
    const labelShort = truncate(label, 40);
    const tag = el.tagName.toLowerCase();
    const noun = nounByKind(el, kind);
    const meaningfulLabel = label && label.toLowerCase() !== tag;
    const base = { kind: 'click', target: selector, capturedUrl: location.href };

    if (kind === 'toggle') {
      return {
        ...base,
        title: meaningfulLabel ? `Toggle '${labelShort}'` : `Toggle the ${noun}`,
        body: meaningfulLabel
          ? `Toggle the '${labelShort}' ${noun}.`
          : `Toggle the ${noun}.`,
      };
    }
    return {
      ...base,
      title: meaningfulLabel ? `Click '${labelShort}'` : `Click the ${noun}`,
      body: meaningfulLabel
        ? `Click the '${labelShort}' ${noun}.`
        : `Click the ${noun}.`,
    };
  }

  function describeElement(el) {
    const aria = el.getAttribute('aria-label');
    if (aria && aria.trim()) return aria.trim();
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (text) return text;
    const title = el.getAttribute('title');
    if (title && title.trim()) return title.trim();
    const placeholder = el.getAttribute('placeholder');
    if (placeholder) return placeholder;
    const value = (el.getAttribute('value') || el.value || '').toString().trim();
    if (value) return value;
    return el.tagName.toLowerCase();
  }

  function truncate(s, n) {
    s = String(s);
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  // ---------- bestSelector ----------

  const STABLE_TEST_ATTRS = ['data-testid', 'data-test', 'data-cy', 'data-qa'];

  function bestSelector(el) {
    if (!(el instanceof Element)) return null;
    const tag = el.tagName.toLowerCase();

    if (el.id && isStableId(el.id)) return `#${cssEscape(el.id)}`;

    for (const attr of STABLE_TEST_ATTRS) {
      const v = el.getAttribute(attr);
      if (v) return `${tag}[${attr}="${cssEscapeAttr(v)}"]`;
    }

    const aria = el.getAttribute('aria-label');
    if (aria) return `${tag}[aria-label="${cssEscapeAttr(aria)}"]`;

    if (tag === 'button' || tag === 'input') {
      const type = el.getAttribute('type');
      const name = el.getAttribute('name');
      const parts = [];
      if (type) parts.push(`[type="${cssEscapeAttr(type)}"]`);
      if (name) parts.push(`[name="${cssEscapeAttr(name)}"]`);
      if (parts.length) return tag + parts.join('');
    }

    const path = structuralPath(el, 5);
    if (path) return path;
    return tag;
  }

  function structuralPath(el, maxDepth) {
    const segments = [];
    let cur = el;
    for (let i = 0; i < maxDepth && cur && cur.nodeType === 1 && cur !== document.documentElement; i++) {
      let seg = cur.tagName.toLowerCase();
      const parent = cur.parentElement;
      if (parent) {
        const sameTag = [...parent.children].filter((c) => c.tagName === cur.tagName);
        if (sameTag.length > 1) {
          const idx = sameTag.indexOf(cur) + 1;
          seg += `:nth-of-type(${idx})`;
        }
      }
      segments.unshift(seg);
      if (cur.id && isStableId(cur.id)) {
        segments.unshift(`#${cssEscape(cur.id)}`);
        return segments.join(' > ');
      }
      cur = cur.parentElement;
    }
    return segments.length ? segments.join(' > ') : null;
  }

  function isStableId(id) {
    if (!id) return false;
    if (/^\d/.test(id)) return false;
    if (id.includes(':')) return false;
    if (/(ember|ng-|react-|mui-|radix-)\d+/i.test(id)) return false;
    if (/^[a-f0-9]{16,}$/i.test(id)) return false;
    return true;
  }

  function cssEscape(s) {
    if (window.CSS && CSS.escape) return CSS.escape(s);
    return String(s).replace(/[^a-zA-Z0-9_-]/g, (c) => '\\' + c);
  }

  function cssEscapeAttr(s) {
    return String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  }

  function safeSend(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      /* extension context invalidated */
    }
  }
})();
