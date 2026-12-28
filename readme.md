# Claude add-on for Translator++

Uses Anthropic's Claude (Messages API) as a Translator++ translation engine.

- **Batched rows:** each request carries many rows (default 25) and returns structured JSON keyed by row id, so rows can't shift or merge.
- **Control codes kept safe:** codes such as `\C[2]`, `\N[1]`, `%1`, `{0}`, `{i}`, `[r]` and `<color=…>` are swapped for tokens like `⟦1⟧` before sending and restored afterwards. A row whose codes don't come back intact is retried; if it still fails it is **left untranslated** (and logged), never written with broken codes.
- **Your glossary and voice notes** go into the system prompt, which is prompt-cached, so a long glossary is billed at the cached rate after the first request.

Forked from [rafael-vasconcellos/gemini-addon](https://github.com/rafael-vasconcellos/gemini-addon) (MIT).

## Install

1. Build it (below) or take `release/claude-api-v<version>.zip`.
2. Extract the zip into the Translator++ folder (the one that contains `www/`). You should end up with `www/addons/claude-api/`.
3. Restart Translator++. **Claude** now appears among the add-ons and translators; open its options and fill them in.
4. Pick Claude as the translator for selected rows or for the whole project, as you would any built-in engine.

You need a Claude API key from <https://platform.claude.com> (Settings → API keys). API usage is billed to that Console account, separately from any claude.ai plan.

## Options

| Option | What it does |
|---|---|
| API key | Your key. Stored by Translator++ on this machine. |
| Model | Default `claude-opus-5-6`. `claude-sonnet-5-6` costs half as much; `claude-haiku-5-5` is far cheaper and good for UI strings and item names. Opus 5.6 requires your org to allow 30-day data retention; under zero data retention, pick `claude-opus-5-5`. |
| Custom model ID | Any model ID; overrides the dropdown. |
| Effort | `low` … `max`. How much the model reasons per request. `medium` is the model default; try `low` for menus and item lists, `high` for story scenes. |
| Temperature | See [the caveat](#temperature) below. Blank = default. |
| Source / Target language | Blank = the project's languages from Translator++. |
| Game title | Your game's title, given to the model as context. |
| Control codes | Which engine's codes to protect: Auto, RPG Maker, Wolf RPG, Ren'Py, KiriKiri/Tyrano, Generic, None. Auto covers all of them. |
| Extra control-code regexes | One JavaScript regex per line for anything the presets miss (e.g. a plugin's `<SE:...>`); `#` lines are comments. |
| Glossary & character notes | Pasted into the system prompt verbatim. Put your glossary, character voices, honorific rules and style guide here. |
| Rows per request | 1–100, default 25. Lower it if you see rate-limit errors or many retries. |
| Refusal fallback | If Claude declines a request (it can happen with mature content), the API retries it on a fallback model in the same call. Available on the Opus/Sonnet/Fable 5.x models; it doesn't apply to Haiku or 4.x models. |

### Glossary format

Any readable format works; for example:

```
## Glossary (always use these)
ハロルド = Harold
魔導石 = mana stone (lowercase in prose)
ギルド = Guild (capitalized)

## Voices
Harold: gruff veteran, short sentences, no contractions.
Mia: cheerful, calls Harold "old man", uses lots of exclamation marks.

## Style
Keep -san/-sama honorifics. US spelling. Item names in Title Case.
```

### Temperature

On the current Claude API version (`2026-10-21`, which this add-on's SDK uses), **every model rejects `temperature`**, and the newest models only sample at their default anyway. To keep the option meaningful, the add-on sends it only to the older models that still honor it (`claude-sonnet-4-6`, `claude-opus-4-6`, `claude-haiku-4-5`), pinning those calls to API version `2023-06-01`. On any other model the value is ignored and the log says so once. For more consistent output on current models, rely on the glossary and notes, and lower Effort for formulaic text.

## How a batch flows

1. Translator++ hands the engine a batch of rows (up to ~6000 characters).
2. Rows that are empty or contain only codes, numbers or punctuation are passed through unchanged, with no API call.
3. The rest are masked and sent `Rows per request` at a time, as `{"rows":[{"id":…, "text":…}]}`, with a JSON-schema output format.
4. Each reply is matched back by id, and every token must reappear exactly once.
5. Rows that fail (a missing token, a missing id, a refusal, a cut-off reply) are retried. A failed multi-row request is split in half, so one problem row can't sink its neighbours. After 3 tries the row is left blank and logged in the Translator++ console.

## Build

Requires Node 20+.

```
npm install
npm test          # type-check + unit tests (no API key needed; HTTP is mocked)
npm run build     # → dist/www/addons/claude-api/
npm run package   # → also release/claude-api-v<version>.zip
```

`dist/www` mirrors the Translator++ folder layout: copy it over Translator++'s `www/`.

## Layout

```
src/main.ts               entry script Translator++ runs (this = add-on)
src/Engine/claude.ts      engine: options form, Claude request/response
src/Engine/custom.ts      Translator++ engine plumbing (from the Gemini add-on)
src/Engine/batch.ts       batching, retries, row/id bookkeeping
src/Engine/placeholders.ts control-code masking per engine profile
src/Engine/prompt.ts      system prompt + output schema
src/Engine/models.ts      per-model capabilities (effort, fallback, temperature)
scripts/build.mjs         esbuild bundle + manifest + zip
```

## Differences from the Gemini add-on

- Uses `@anthropic-ai/sdk` bundled into a single `engine.js`; no `tsc-alias` path rewriting.
- Doesn't download or replace Translator++'s own `www/js/trans.js`. The Gemini build did that by default; this add-on works with the stock file.
- Has control-code masking/validation, a glossary field, per-row retries and an explicit output schema in place of JSON repair.
