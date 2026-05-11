# Session Agent

A Chrome extension that records browser-tab activity, generates LLM summaries with sentiment analysis, and lets you author + replay guided product demos.

Built as Manifest V3 with a service worker, Shadow-DOM content scripts, and a local Ollama model for summarization and demo-intent generation.

## What it does

Three features in one extension, each independently usable:

1. **Session recorder** — toggle the agent on for any tab. It captures high-level events (page visits, dwell time, search queries, form submits, tab focus/blur). When you toggle off, it sends the event log to a local LLM and produces a session summary with sentiment, engagement, intent, and signal flags (frustration / search-heavy / distracted).
2. **Demo recorder (authoring)** — give your demo a name, click "Record demo," and walk through the workflow. The extension captures clicks, form submits, and navigations, derives a stable CSS selector for each interaction, auto-generates per-step instruction text, and (on Stop) calls the LLM to generate a 2-3 sentence demo *intent*. Review/edit the intent and Export to download a self-describing JSON file.
3. **Guided demo (execution)** — import a previously-recorded JSON and click Start. A fixed right-side panel shows the demo intent, the current step, an overview of all steps, a progress bar, and Next/Skip/Stop controls. A blue ring highlights the target element on the page so the user knows where to interact.

When both the session recorder and a guided demo are active on the same tab, the recorder logs step events (`demo_started`, `step_completed`, `step_skipped`, etc.) into the session — the post-demo summary reports completion rate, longest step, and average time per step.

## Requirements

- Chrome (any recent version with Manifest V3 support)
- [Ollama](https://ollama.com/) running locally with a model installed. Defaults assume `gemma4:e2b` on `http://localhost:11434`.
- Ollama configured to accept browser-extension requests (see below).

## Install

1. Clone or download this folder.
2. Open `chrome://extensions`.
3. Enable **Developer mode** (top-right).
4. Click **Load unpacked** and select this folder.
5. Pin "Session Agent" to the toolbar from the puzzle-piece menu.

## Configure Ollama for the extension

Ollama 0.1+ checks the `Origin` header on incoming requests. Service-worker fetches from a Chrome extension include `Origin: chrome-extension://<id>`, which Ollama rejects with HTTP 403 by default.

**macOS, when running Ollama as the menu-bar app:**
```bash
launchctl setenv OLLAMA_ORIGINS "chrome-extension://*"
```
Then **Quit and relaunch** the Ollama app (env vars are read at startup).

**Terminal-launched Ollama:**
```bash
OLLAMA_ORIGINS='chrome-extension://*' ollama serve
```

**Verify** (the test mimics what the extension sends):
```bash
curl -sS -o /dev/null -w "%{http_code}\n" \
  -H "Origin: chrome-extension://abcdefghijklmnop" \
  http://localhost:11434/api/tags
```
Should return `200` once configured.

If you'd rather not allow all extensions, grab your extension's ID from `chrome://extensions` and use `chrome-extension://<your-id>` instead of the wildcard.

## Configuration overrides

The Ollama model and endpoint default to `gemma4:e2b` and `http://localhost:11434/api/generate`. Override either at runtime from the extension's DevTools console (right-click the popup → Inspect → Console):

```js
chrome.storage.local.set({
  agentConfig: {
    model: 'gemma3:latest',
    endpoint: 'http://localhost:11434/api/generate'
  }
})
```

No reload required — the next LLM call reads the new config.

## Usage

### Session recording

1. Open the page you want to track.
2. Click the extension icon → **Start agent**. The popup shows the tracked tab title, URL, live event counter, and start time.
3. Browse normally. Only events on the tab you started on are captured.
4. Click **Stop agent**. The summary appears in the popup with sentiment, engagement, intent, the AI source (e.g. `ollama:gemma4:e2b` or `fallback`), and the summary text.
5. Click **View history →** for the full per-session view: all stats, time-spent-per-domain, raw signals, search list, and the chronological event log.

The session also auto-finalizes if you close the tracked tab, so events aren't lost.

### Demo authoring

1. Open the page where you want to start the demo.
2. Popup → **Demo authoring** → type a demo name → **Record demo**. The popup shows "Recording: <name>" with a live step count and the most-recent captured action.
3. Walk through the demo: click buttons/links, fill and submit forms, navigate between pages. Each interaction becomes a step with auto-generated title/body using the element's visible label (aria-label → text → title → placeholder), and a stable CSS selector (preferring `id`, `data-testid`/`-test`/`-cy`/`-qa`, `aria-label`, or a structural fallback).
4. Click **Stop**. The button switches to "Analyzing demo…" while the LLM generates a 2-3 sentence intent.
5. The Ready panel appears with the intent in an editable textarea. Edit if desired. Click **Regenerate** for a fresh LLM attempt, or **Discard** to throw the recording away.
6. Click **Export JSON** to download `<demo-slug>.json` to your Downloads folder.

Notes:
- Closing the recording tab auto-finalizes the draft and runs intent generation in the background. Open the popup later to Export or Discard.
- Click-triggered navigations (a click immediately followed by a page load within 2s) are deduped — the click step covers the user intent.

### Guided demo

1. Popup → **Guided demo** → **Import…** → pick a previously-exported (or hand-crafted) demo JSON. It appears in the dropdown.
2. Open the page where the demo should start, then click **Start demo**.
3. A fixed panel slides in from the right showing:
   - Demo name + progress bar (Step N of M, %)
   - **Demo intent** in a blue-accented box (skipped if the JSON has no intent)
   - **Current step** card with the title, body, and a yellow warning if the step's target isn't on the current page
   - Collapsible **All steps** list with done (✓ struck-through), current (blue ring), and upcoming markers
   - Footer: **Next** / **Finish**, **Skip**, **Stop demo**
4. A blue ring highlights the target element on the page.
5. Click **−** in the header to minimize the panel to a small circular handle in the top-right (the highlight ring stays visible). Click the handle to expand again.

Tip: turn the recorder on *before* starting the demo to capture step events into a session — the summary will include a `demoProgress` block with completion rate, longest step, and avg step time.

## Demo JSON schema

```json
{
  "id": "checkout-demo-a1b2",
  "name": "Checkout demo",
  "description": "",
  "intent": "Walk a new user through the checkout flow, from product selection to order confirmation, demonstrating the cart review and shipping options.",
  "intentSource": "ollama:gemma4:e2b",
  "startUrl": "https://shop.example/products",
  "createdAt": "2026-05-10T12:34:56.000Z",
  "steps": [
    {
      "title": "Click 'Add to cart'",
      "body": "Click the 'Add to cart' button.",
      "target": "button[data-testid=\"add-to-cart\"]",
      "kind": "click"
    },
    {
      "title": "Open 'Checkout — Shop'",
      "body": "Open the 'Checkout — Shop' page.",
      "target": null,
      "kind": "navigation"
    },
    {
      "title": "Submit form",
      "body": "Submit the 'shipping' form.",
      "target": "form#shipping",
      "kind": "form_submit"
    }
  ]
}
```

Rules:
- `name` and `steps` required. Everything else optional.
- Per step: `title` and `body` required (plain text). `target` is a CSS selector or `null` (Guided demo falls back to no ring; Next still works). `kind` is `click | form_submit | navigation`.
- `intentSource` may be `ollama:<model>`, `fallback`, or `user-edited`.

Hand-edit the JSON freely before sharing — clean up auto-generated wording, swap brittle selectors for stable ones, drop redundant steps.

## File structure

| File | Purpose |
| --- | --- |
| `manifest.json` | MV3 manifest. Permissions: `tabs`, `storage`, `webNavigation`, `activeTab`; host permissions for `<all_urls>` + `localhost`. |
| `background.js` | Service worker. State machine for the session recorder, demo recorder, and guided demo. Routes all extension messages. |
| `summarizer.js` | LLM integration. `summarizeSession()` produces session summaries; `summarizeDemoIntent()` produces demo intents. Heuristic fallback if Ollama is unavailable. |
| `content.js` | Content script for the session recorder — captures form submits and `pagehide` events. |
| `demo-recorder-content.js` | Content script for the demo recorder — captures clicks and form submits, builds CSS selectors via `bestSelector()`, derives labels via `describeElement()`. |
| `demo-overlay.js` | Content script for the guided demo — renders the right-side panel and target highlight ring in a closed Shadow DOM. |
| `popup.html` / `popup.js` / `popup.css` | Extension popup with three cards: Recording / Demo authoring / Guided demo. |
| `history.html` / `history.js` / `history.css` | Full-page history viewer at `chrome-extension://<id>/history.html`. |

## Storage keys

All in `chrome.storage.local`:

- `agentState` — current session: `{ agentOn, trackedTabId, sessionId, startedAt, initialUrl, events[] }`.
- `sessionHistory` — most-recent 50 finalized sessions, newest first. Each entry contains the summary, stats, signals, demoProgress (if any), and the full event log.
- `draftDemo` — in-progress / awaiting-export demo recording.
- `demoLibrary` — imported guided-demo scripts, keyed by id.
- `activeDemo` — currently-running demo: `{ demoId, stepIndex, tabId, startedAt, currentStepStartedAt }`.
- `agentConfig` — optional override `{ model, endpoint }`.

## Caveats

- LLM calls run against a local Ollama instance. If Ollama is unreachable or slow, the extension falls back to a heuristic summary/intent so nothing is lost (look for `aiSource: "fallback"` or `intentSource: "fallback"`).
- The guided demo panel overlays the page on the right (~376px wide). Minimize it if it blocks important UI.
- `chrome://`, `chrome-extension://`, and similar internal URLs reject recording and demo-start with a clear error.
- A click on a link that navigates can produce both a `click` step (with the link label) and a `navigation` step. Navigations within 2s of a click are deduped, but if you see redundancy, trim before sharing.
- Selectors are best-effort. Auto-generated/hash-style ids (e.g. `mui-12345`, `:r0:`, long hex) are rejected and the recorder falls back to `nth-of-type` paths anchored at the nearest stable id. Inspect generated JSON before publishing.

## Development

After editing any file:
1. `chrome://extensions` → Session Agent → reload icon.
2. For content-script changes, also reload any open tabs that should re-inject.
3. Service-worker logs: extensions page → "service worker" link → Console.
4. Popup logs: right-click the popup → Inspect → Console.
