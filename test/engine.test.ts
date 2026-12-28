/**
 * Drives EngineClient the way Translator++ does, with the Translator++ globals
 * stubbed and fetch mocked, to check the HTTP request the SDK actually sends.
 */
import test from "node:test"
import assert from "node:assert/strict"

type Captured = { url: string; headers: Record<string, string>; body: any }
const captured: Captured[] = []
const logs: string[] = []
let reply: (body: any) => any = body => {
    const rows = JSON.parse(body.messages[0].content.replace(/^[^{]*/, "")).rows
    return {
        id: "msg_test", type: "message", role: "assistant", model: body.model,
        stop_reason: "end_turn", stop_sequence: null,
        usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0 },
        content: [{ type: "text", text: JSON.stringify({ translations: rows.map((r: any) => ({ id: r.id, text: `EN:${r.text}` })) }) }],
    }
}

const g = globalThis as any
g.ui = { log: (m: string) => logs.push(String(m)) }
g.alert = (m: string) => { throw new Error("alert: " + m) }
g.trans = { getSl: () => "ja", getTl: () => "en", abortTranslation: () => {} }
g.TranslatorEngine = class {
    values: Record<string, unknown> = {}
    optionsForm: any
    constructor(o: any) { this.optionsForm = o.optionsForm; Object.assign(this, o) }
    getOptions(k: string) { return this.values[k] }
    update(k: string, v: unknown) { this.values[k] = v }
    init() {}
}
g.fetch = async (url: string, init: any) => {
    const headers: Record<string, string> = {}
    new Headers(init.headers).forEach((v, k) => { headers[k] = v })
    const body = JSON.parse(init.body)
    captured.push({ url: String(url), headers, body })
    return new Response(JSON.stringify(reply(body)), { status: 200, headers: { "content-type": "application/json" } })
}

// Imported after the globals exist.
const { EngineClient } = require("../src/Engine/claude") as typeof import("../src/Engine/claude")

function makeClient(options: Record<string, unknown>) {
    const addon: any = { package: { name: "claude-api", title: "Claude", description: "", version: "1.0.0", author: "x" } }
    const client = new EngineClient(addon)
    for (const [k, v] of Object.entries(options)) client.getEngine().optionsForm.onChange(null, k, v)
    return client
}

function run(client: any, texts: string[]): Promise<any> {
    return new Promise((resolve, reject) => {
        client.getEngine().translate(texts, {
            sl: "ja", tl: "en",
            onAfterLoading: resolve,
            onError: (_e: any, _t: any, msg: string) => reject(new Error(msg)),
        })
    })
}

test("default model: batched structured-output request with cached system prompt and refusal fallback", async () => {
    captured.length = 0
    const client = makeClient({
        api_key: "sk-test", rows_per_request: 2, game_title: "Test Game",
        system_prompt: "ハロルド = Harold (gruff, short sentences)",
    })
    const result = await run(client, [String.raw`\C[2]ハロルド\C[0]だ。`, "はい", "いいえ"])

    assert.deepEqual(result.translation, [String.raw`EN:\C[2]ハロルド\C[0]だ。`, "EN:はい", "EN:いいえ"])
    assert.equal(captured.length, 2, "3 rows at 2 per request = 2 requests")

    const { url, headers, body } = captured[0]
    assert.match(url, /^https:\/\/api\.anthropic\.com\/v1\/messages/)
    assert.equal(headers["authorization"], "Bearer sk-test") // SDK 1.x sends the key as a bearer token
    assert.equal(headers["anthropic-version"], "2026-10-21")
    assert.equal(headers["anthropic-beta"], "server-side-fallback-2026-07-01")
    assert.equal(body.model, "claude-opus-5-6")
    assert.equal(body.fallbacks, "default")
    assert.equal(body.temperature, undefined)
    assert.equal(body.output_config.effort, "medium")
    assert.equal(body.output_config.format.type, "json_schema")
    assert.deepEqual(body.system[0].cache_control, { type: "ephemeral" })
    assert.match(body.system[0].text, /Game: Test Game/)
    assert.match(body.system[0].text, /ハロルド = Harold/)
    assert.match(body.messages[0].content, /⟦1⟧ハロルド⟦2⟧だ。/)
})

test("temperature on a current model is not sent (the API would 400) and is logged once", async () => {
    captured.length = 0
    logs.length = 0
    const client = makeClient({ api_key: "sk-test", model: "claude-sonnet-5-6", temperature: 0, effort: "low" })
    await run(client, ["はい"])
    await run(client, ["いいえ"])
    assert.equal(captured[0].body.temperature, undefined)
    assert.equal(captured[0].body.output_config.effort, "low")
    assert.equal(logs.filter(l => l.includes("temperature is ignored")).length, 1)
})

test("temperature 0 on claude-haiku-4-5 is sent, pinned to API version 2023-06-01, without effort", async () => {
    captured.length = 0
    const client = makeClient({ api_key: "sk-test", model: "claude-haiku-4-5", temperature: 0 })
    await run(client, ["はい"])
    const { headers, body } = captured[0]
    assert.equal(body.temperature, 0)
    assert.equal(headers["anthropic-version"], "2023-06-01")
    assert.equal(body.output_config.effort, undefined)
    assert.equal(body.fallbacks, undefined)
    assert.equal(headers["anthropic-beta"], undefined)
})

test("refusal fallback can be switched off; custom model ID wins over the dropdown", async () => {
    captured.length = 0
    const client = makeClient({ api_key: "sk-test", refusal_fallback: false, custom_model: "claude-opus-5-5" })
    await run(client, ["はい"])
    assert.equal(captured[0].body.model, "claude-opus-5-5")
    assert.equal(captured[0].body.fallbacks, undefined)
})

test("schema_enforcement_failed is retried; a second success is used", async () => {
    captured.length = 0
    const normal = reply
    let n = 0
    reply = body => (++n === 1 ? { ...normal(body), stop_reason: "schema_enforcement_failed", content: [] } : normal(body))
    try {
        const client = makeClient({ api_key: "sk-test" })
        const result = await run(client, ["はい"])
        assert.deepEqual(result.translation, ["EN:はい"])
        assert.equal(captured.length, 2)
    } finally { reply = normal }
})

test("an invalid API key surfaces as a Translator++ error, not a crash", async () => {
    const normal = g.fetch
    g.fetch = async () => new Response(JSON.stringify({ type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }), { status: 401, headers: { "content-type": "application/json" } })
    try {
        const client = makeClient({ api_key: "sk-bad" })
        await assert.rejects(run(client, ["はい"]), /API key was rejected/)
    } finally { g.fetch = normal }
})
