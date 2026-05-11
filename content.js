// Captures form submits and pagehide on every page; the background service
// worker filters by tab id and only records the tracked tab.

(function () {
  document.addEventListener(
    'submit',
    (e) => {
      const form = e.target;
      if (!(form instanceof HTMLFormElement)) return;

      const fields = [...form.elements]
        .filter((el) => el.name)
        .map((el) => ({ name: el.name, type: el.type || 'text' }));

      // A single visible text-like input is almost always a search-style query.
      const textInputs = [...form.elements].filter(
        (el) =>
          el.tagName === 'INPUT' &&
          (el.type === 'search' || el.type === 'text' || el.type === '') &&
          typeof el.value === 'string' &&
          el.value.trim()
      );
      const query = textInputs.length === 1 ? textInputs[0].value.trim() : null;

      safeSend({
        type: 'contentEvent',
        event: {
          type: 'form_submit',
          formAction: form.action || location.href,
          fields,
        },
      });
      if (query) {
        safeSend({
          type: 'contentEvent',
          event: { type: 'search_query', query, source: 'form' },
        });
      }
    },
    true
  );

  window.addEventListener('pagehide', () => {
    safeSend({
      type: 'contentEvent',
      event: { type: 'page_leave', url: location.href },
    });
  });

  function safeSend(msg) {
    try {
      chrome.runtime.sendMessage(msg, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      /* extension context invalidated; ignore */
    }
  }
})();
