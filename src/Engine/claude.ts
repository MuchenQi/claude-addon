import Anthropic from "@anthropic-ai/sdk"
import { CustomEngine, TranslationFailException } from "./custom"
import { translateRows, parseTranslations, ModelReply } from "./batch"
import { buildMatcher, ProfileName, PROFILE_NAMES } from "./placeholders"
import { buildSystemPrompt, buildUserMessage, OUTPUT_SCHEMA, RowForModel } from "./prompt"
import { capsFor, DEFAULT_MODEL, Effort, LEGACY_API_VERSION, MODEL_CHOICES } from "./models"

const PROFILE_LABELS: Record<ProfileName, string> = {
    auto: "Auto (all common formats)",
    rpgmaker: "RPG Maker (MV / MZ / VX Ace / XP)",
    wolf: "Wolf RPG Editor",
    renpy: "Ren'Py",
    kirikiri: "KiriKiri / TyranoScript",
    generic: "Generic (Unity, %s, {0}, HTML tags)",
    none: "None (send text as-is)",
}

const EFFORTS: Effort[] = ["low", "medium", "high", "xhigh", "max"]

function toNumber(value: unknown): number | undefined {
    if (value === undefined || value === null || value === "") return undefined
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
}

export class EngineClient extends CustomEngine {
    private warnedTemperature = ""

    get apiKey() { return (this.option<string>("api_key") ?? "").trim() }
    get model() { return (this.option<string>("custom_model") ?? "").trim() || this.option<string>("model") || DEFAULT_MODEL }
    get effort() { return (this.option<Effort>("effort") ?? "medium") }
    get temperature() { return toNumber(this.option("temperature")) }
    get rowsPerRequest() { return toNumber(this.option("rows_per_request")) ?? 25 }
    get profile() { return (this.option<ProfileName>("control_codes") ?? "auto") }
    get refusalFallback() { return this.option<boolean>("refusal_fallback") !== false }

    get sourceLanguage() {
        return this.option<string>("source_language") ?? this.currentOptions.sl ?? safe(() => trans.getSl()) ?? ""
    }
    get targetLanguage() {
        return this.option<string>("target_language") ?? this.currentOptions.tl ?? safe(() => trans.getTl()) ?? "English"
    }

    constructor(thisAddon: Addon) {
        super({
            id: thisAddon.package.name,
            name: thisAddon.package.title,
            description: thisAddon.package.description,
            version: thisAddon.package.version,
            author: typeof thisAddon.package.author === "object" ? thisAddon.package.author.name : thisAddon.package.author ?? "",
            // Characters per batch Translator++ hands to translate(); we split it further by rows_per_request.
            maxRequestLength: 6000,
            batchDelay: 1, // 0 is falsy and would revert to the default 5000 ms
            optionsForm: {
                schema: {
                    api_key: { type: "string", title: "API key", description: "Your Claude API key from platform.claude.com (stored locally by Translator++).", required: true },
                    model: { type: "string", title: "Model", description: "Claude model used for translation.", default: DEFAULT_MODEL, enum: MODEL_CHOICES },
                    custom_model: { type: "string", title: "Custom model ID", description: "Optional. Overrides the dropdown with any model ID.", default: "" },
                    effort: { type: "string", title: "Effort", description: "How much the model thinks per request. Higher is slower and costs more; medium suits most dialogue.", default: "medium", enum: EFFORTS },
                    temperature: { type: "number", title: "Temperature", description: "Optional, 0–1. Only claude-sonnet-4-6, claude-opus-4-6 and claude-haiku-4-5 accept it; newer models ignore it (the API rejects it). Leave blank for the default." },
                    source_language: { type: "string", title: "Source language", description: "Blank = the project's source language.", default: "" },
                    target_language: { type: "string", title: "Target language", description: "Blank = the project's target language.", default: "" },
                    game_title: { type: "string", title: "Game title", description: "Your game's title, given to the model as context.", default: "" },
                    control_codes: { type: "string", title: "Control codes", description: "Which engine's control codes / placeholders to protect.", default: "auto", enum: PROFILE_NAMES },
                    custom_codes: { type: "string", title: "Extra control-code regexes", description: "Optional. One JavaScript regex per line for codes the presets miss; lines starting with # are ignored.", default: "" },
                    system_prompt: { type: "string", title: "Glossary & character notes", description: "Pasted into the system prompt: glossary (source = target), character voices, honorific and style rules.", default: "" },
                    rows_per_request: { type: "number", title: "Rows per request", description: "How many rows go in one API request (1–100).", default: 25 },
                    refusal_fallback: { type: "boolean", title: "Refusal fallback", description: "If the model declines a request, let the API retry it on a fallback model (newer models only).", default: true },
                },
                form: [
                    { key: "api_key", type: "password" },
                    { key: "model", titleMap: Object.fromEntries(MODEL_CHOICES.map(m => [m, m])) },
                    { key: "custom_model" },
                    { key: "effort" },
                    { key: "temperature" },
                    { key: "source_language" },
                    { key: "target_language" },
                    { key: "game_title" },
                    { key: "control_codes", titleMap: PROFILE_LABELS },
                    { key: "custom_codes", type: "textarea" },
                    { key: "system_prompt", type: "textarea" },
                    { key: "rows_per_request" },
                    { key: "refusal_fallback", inlinetitle: "Retry declined requests on a fallback model" },
                ],
                onChange: (_elm: HTMLInputElement, key: string, value: unknown) => {
                    // Keep 0 and false: they are real values (temperature 0, fallback off).
                    this.update(key, value === undefined || value === null || typeof value === "object" ? "" : value)
                },
            },
        })
    }

    protected preflight(): string | null {
        if (!this.apiKey) return "Claude: no API key set. Add it under Options → Claude."
        try { buildMatcher(this.profile, this.option<string>("custom_codes") ?? "") }
        catch (e: any) { return "Claude: " + e.message }
        return null
    }

    protected async fetcher(texts: string[]): Promise<string[]> {
        const client = new Anthropic({
            apiKey: this.apiKey,
            // Translator++ is a desktop (NW.js) app: the key stays on this machine and is never served to a site.
            dangerouslyAllowBrowser: true,
            maxRetries: 4,
        })
        const model = this.model
        const caps = capsFor(model)
        const system = buildSystemPrompt({
            sourceLanguage: this.sourceLanguage,
            targetLanguage: this.targetLanguage,
            gameTitle: this.option<string>("game_title") ?? "",
            gameEngine: this.profile === "auto" || this.profile === "none" ? "" : PROFILE_LABELS[this.profile],
            userNotes: this.option<string>("system_prompt") ?? "",
        })

        const temperature = this.temperature
        const useTemperature = temperature !== undefined && caps.temperature
        if (temperature !== undefined && !caps.temperature && this.warnedTemperature !== model) {
            this.warnedTemperature = model
            ui.log(`Claude: temperature is ignored for ${model} (the API accepts it only on claude-sonnet-4-6, claude-opus-4-6 and claude-haiku-4-5).`)
        }

        let effort: Effort | undefined = caps.effort ? this.effort : undefined
        if (effort === "xhigh" && !caps.xhigh) effort = "high"

        const call = async (rows: RowForModel[]): Promise<ModelReply> => {
            const body: Record<string, unknown> = {
                model,
                max_tokens: 16000,
                system: [{ type: "text", text: system, cache_control: { type: "ephemeral" } }],
                messages: [{ role: "user", content: buildUserMessage(rows) }],
                output_config: {
                    format: { type: "json_schema", schema: OUTPUT_SCHEMA },
                    ...(effort ? { effort } : {}),
                },
            }
            if (caps.fallbacks && this.refusalFallback) {
                body.betas = ["server-side-fallback-2026-07-01"]
                body.fallbacks = "default"
            }
            const requestOptions: { headers?: Record<string, string> } = {}
            if (useTemperature) {
                // temperature is rejected on API version 2026-10-21 (the SDK default), so pin this call to the version that accepts it.
                body.temperature = temperature
                requestOptions.headers = { "anthropic-version": LEGACY_API_VERSION }
            }

            let msg: Anthropic.Beta.BetaMessage
            try {
                msg = await client.beta.messages.create(body as any, requestOptions) as Anthropic.Beta.BetaMessage
            } catch (e) {
                throw toFailure(e)
            }

            const u = msg.usage
            ui.log(`Claude: ${rows.length} row(s) · ${msg.model} · in ${u.input_tokens} (+${u.cache_read_input_tokens ?? 0} cached) · out ${u.output_tokens} · ${msg.stop_reason}`)

            const stop = msg.stop_reason as string
            if (stop === "refusal") {
                const category = (msg as any).stop_details?.category
                return { kind: "failed", reason: `model declined${category ? ` (${category})` : ""}` }
            }
            if (stop === "schema_enforcement_failed") return { kind: "failed", reason: "output did not match the schema" }
            if (stop === "max_tokens") return { kind: "failed", reason: "reply cut off at max_tokens" }

            const textBlocks = msg.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
            const last = textBlocks[textBlocks.length - 1]
            const translations = last ? parseTranslations(last.text) : null
            if (!translations) return { kind: "failed", reason: "reply was not the expected JSON" }
            return { kind: "ok", translations }
        }

        return translateRows(texts, call, {
            rowsPerRequest: Math.min(100, Math.max(1, this.rowsPerRequest)),
            matcher: buildMatcher(this.profile, this.option<string>("custom_codes") ?? ""),
            log: msg => ui.log("Claude: " + msg),
            isAborted: () => this.aborted,
            onProgress: (done, total) => this.currentOptions.progress?.(Math.round((100 * done) / total)),
        })
    }
}

function safe<T>(fn: () => T): T | undefined {
    try { return fn() || undefined } catch { return undefined }
}

function toFailure(e: unknown): TranslationFailException {
    if (e instanceof Anthropic.AuthenticationError) {
        return new TranslationFailException({ status: 401, message: "Claude: the API key was rejected. Check it under Options → Claude." })
    }
    if (e instanceof Anthropic.PermissionDeniedError) {
        return new TranslationFailException({ status: 403, message: "Claude: this API key can't use that model. " + e.message })
    }
    if (e instanceof Anthropic.NotFoundError) {
        return new TranslationFailException({ status: 404, message: "Claude: model not found. Check the model ID. " + e.message })
    }
    if (e instanceof Anthropic.RateLimitError) {
        return new TranslationFailException({ status: 429, message: "Claude: rate limited even after retries. Lower 'Rows per request' or wait a minute. " + e.message })
    }
    if (e instanceof Anthropic.BadRequestError) {
        return new TranslationFailException({ status: 400, message: "Claude: request rejected. " + e.message })
    }
    if (e instanceof Anthropic.APIError) {
        return new TranslationFailException({ status: e.status ?? "error", message: `Claude API error ${e.status ?? ""}: ${e.message}` })
    }
    return new TranslationFailException({ status: "error", message: "Claude: " + ((e as any)?.message ?? String(e)) })
}
