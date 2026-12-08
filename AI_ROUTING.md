# Stock Terminal — AI Task-Based Routing

Stock Terminal uses **Google AI Studio (Free Tier)** exclusively (`$0`, unbilled API key stored locally in `data/ai.json`, never touching Google Cloud billing).

Because Free Tier rate limits vary dramatically across models — from ~20 requests/day on frontier reasoning models to 500–14,400+ requests/day on Lite and Gemma models — Stock Terminal uses **task-based routing** rather than sending every feature to a single model.

---

## Mandatory Rule Before Adding Any New AI Feature

Before implementing **any** new AI feature (e.g., earnings digest, compare verdict, filing Q&A, news summary, portfolio review, screener helper):

1. **Research the task first — never pick a model blindly.**
   - Estimate the **input/output token size** of the prompt packet.
   - Estimate **how often a user triggers it** per minute and per day (high-frequency browsing vs occasional deep-dive).
   - Check the **current Google AI Studio Free Tier limits** (RPM, TPM, RPD) and benchmark quality of the models in our curated pool (and check whether any newer Free Tier models have launched on Google AI Studio).
   - Pick the **lowest-cost-quota model that reliably meets the quality bar** for that task, and define an ordered **`429` fallback chain** so hitting one model's bucket never breaks the user experience.
2. **Register the task in `TASK_ROUTES` inside `stockterminal/ai.py`.**
   - Specify `label`, `model` (primary), `fallbacks` (ordered list), `temperature`, `max_tokens`, `json_mode`, `reasoning_effort`, and `reason`.
   - Call `ai.chat(..., task="<task_id>")` — never hardcode a model string inside a feature module.
3. **Update this file (`AI_ROUTING.md`)** by adding the new task to the [Task Routing Table](#task-routing-table) with its primary model, fallback chain, token budget, and rationale.
4. **Add offline regression checks** in `stockterminal/selftest.py` covering the task's routing, fallback behavior, and output parsing.
5. **Respect privacy for personal data.**
   - Google AI Studio Free Tier prompts/outputs may be used by Google to improve products.
   - Public market data (SEC filings, Yahoo prices/news/estimates) is safe to send when the user requests it.
   - Any future task that includes **private user data** (portfolio positions, trades, watchlists, tax info) must clearly disclose this in the UI and remain strictly opt-in.

---

## Curated Google AI Studio Free Tier Model Pool

Only clean, verified text/reasoning models live in `GEMINI_STUDIO_MODELS` (`stockterminal/ai.py`). Audio/TTS, image/video, robotics, embedding, paid-only (`429` on Free Tier), retired (`404`), and stalling preview models are intentionally excluded.

| Model ID | Context (In / Out) | Verified Free Tier Quota* | Strength & Role |
| --- | --- | --- | --- |
| `gemini-3.5-flash-lite` | 1M / 65K | **15 RPM, 250K TPM, 500 RPD** | **Primary high-volume workhorse.** Fast (~2s), reliable structured JSON, generous daily quota AND huge 250K TPM headroom. Best default for routine per-stock summaries and medium-to-large prompts. |
| `gemma-4-31b-it` | 256K / 32K | **30 RPM, 16K TPM, 14.4K RPD** | **Ultra-high-RPD dense 31B fallback.** Massive daily request count, **but capped at 16K TPM** — great fallback for compact packets (~2–4K tokens, ~4–5 calls/min max), **never route >12K-token prompts here**. |
| `gemma-4-26b-a4b-it` | 256K / 32K | **30 RPM, 16K TPM, 14.4K RPD** | **Ultra-fast MoE fallback** (26B total / 4B active). Same **16K TPM** ceiling and 14.4K RPD pool — compact prompts only. |
| `gemini-3.5-flash` | 1M / 65K | ~5 RPM, 250K TPM, 20 RPD | **Mid-tier synthesis.** Separate quota bucket with 250K TPM; good step-up when stronger multi-source synthesis is needed. |
| `gemini-3.6-flash` | 1M / 65K | **5 RPM, 250K TPM, 20 RPD** | **Newer mid-tier synthesis.** Separate 20 RPD bucket with 250K TPM; strong balance of speed and nuance. |
| `gemini-4-hydrogen` | 1M / 65K | **5 RPM, 250K TPM, 20 RPD** | **Deepest reasoning** (use `reasoning_effort="low"` and `max_tokens >= 8192`). Reserve for occasional, high-value deep analysis tasks — do not spend its 20 RPD on routine browsing. |

*\*Observed live on Google AI Studio Free Tier (resets midnight Pacific Time). Google can adjust quotas dynamically per project — always verify at https://aistudio.google.com/rate-limit.*
*(Note: `gemini-3.1-flash-lite` also carries a separate 15 RPM / 250K TPM / 500 RPD bucket if another high-TPM Lite overflow slot is ever needed.)*

---

## Task Routing Table

Every AI feature in Stock Terminal maps to a task ID in `stockterminal/ai.py` (`TASK_ROUTES`).

| Task ID | Feature | Primary Model | `429` Fallback Chain | Typical Footprint | Rationale |
| --- | --- | --- | --- | --- | --- |
| `overview` | Stock page **AI overview** (`AiOverview.tsx`) | `gemini-3.5-flash-lite` | `gemma-4-31b-it` → `gemma-4-26b-a4b-it` → `gemini-3.5-flash` → `gemini-3.6-flash` → `gemini-4-hydrogen` | ~2.7K input / ~4K total tokens; cached in `ai_cache` | Users open and generate many stocks per day. `gemini-3.5-flash-lite` gives strong structured JSON summaries with ~500 RPD; if rate-limited, it spills into the huge Gemma 4 pool first before touching tighter Flash/Hydrogen buckets. |

---

## How Routing, Fallback & User Overrides Work

- **Default (`Auto` / `"auto"`):** Each feature uses its assigned `TASK_ROUTES[task]["model"]`. If a model fails with `HTTP 429` (rate limit), `HTTP 404` (unavailable/retired), `HTTP 5xx` (overloaded/server error), a per-model timeout (`45s`), or an empty/malformed reply, `ai.chat()` automatically steps down the task's `fallbacks` list until one succeeds.
- **Short in-memory cooldowns:** A failed model gets a brief cooldown (`5m` for `429`, `15m` for `404`, `60s` for `5xx`/timeout, `30s` for empty reply) so consecutive stock clicks go straight to the healthy fallback instead of re-waiting on the same failing model. If every model in the chain is cooling down, the earliest-expiring models are still retried so recovery is never blocked.
- **Fail-fast errors:** Bad API keys (`401`/`403`) and offline/DNS connection errors fail immediately without walking the fallback chain.
- **Manual override (`Settings > AI > AI model`):** If a user explicitly selects a specific model (for example `gemini-4-hydrogen`), that model is tried first for all tasks, with the task's fallback chain still available if it fails.
- **Transparency:** Every cached/rendered AI output records the exact `model` string returned by Google AI Studio and displays it in the UI badge so the user always knows which model generated the result.
- **Caching:** Results are cached locally in `ai_cache` (`data/terminal.db`) keyed by `(ticker, kind)` with a `data_hash` so revisiting a stock uses zero API requests.
