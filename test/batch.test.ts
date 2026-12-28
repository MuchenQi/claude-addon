import test from "node:test"
import assert from "node:assert/strict"
import { translateRows, parseTranslations, ModelCall } from "../src/Engine/batch"
import { buildMatcher } from "../src/Engine/placeholders"
import { RowForModel } from "../src/Engine/prompt"

const matcher = buildMatcher("auto")
/** Fake "translation": tag the text, keep tokens. Reply order is shuffled to prove we key by id. */
const fakeTranslate = (r: RowForModel) => `EN(${r.text})`
const ok = (rows: RowForModel[], fn = fakeTranslate) =>
    ({ kind: "ok" as const, translations: new Map([...rows].reverse().map(r => [r.id, fn(r)])) })

test("rows are split into requests of rows_per_request and returned in order", async () => {
    const sizes: number[] = []
    const call: ModelCall = async rows => { sizes.push(rows.length); return ok(rows) }
    const texts = ["a1", "b2", "c3", "d4", "e5", "f6", "g7"]
    const out = await translateRows(texts, call, { rowsPerRequest: 3, matcher })
    assert.deepEqual(sizes, [3, 3, 1])
    assert.deepEqual(out, texts.map(t => `EN(${t})`))
})

test("control codes are masked on the way out and restored on the way back", async () => {
    let sent: RowForModel[] = []
    const call: ModelCall = async rows => { sent = rows; return ok(rows) }
    const out = await translateRows([String.raw`\C[2]やあ\C[0]`], call, { rowsPerRequest: 10, matcher })
    assert.equal(sent[0].text, "⟦1⟧やあ⟦2⟧")
    assert.deepEqual(out, [String.raw`EN(\C[2]やあ\C[0])`])
})

test("empty and code-only rows never reach the API", async () => {
    let calls = 0
    const call: ModelCall = async rows => { calls++; return ok(rows) }
    const out = await translateRows(["", String.raw`\C[1]\V[2]`, "  "], call, { rowsPerRequest: 10, matcher })
    assert.equal(calls, 0)
    assert.deepEqual(out, ["", String.raw`\C[1]\V[2]`, "  "])
})

test("a row whose codes come back wrong is retried alone, then succeeds", async () => {
    const requests: number[][] = []
    const call: ModelCall = async rows => {
        requests.push(rows.map(r => r.id))
        // First time, drop the token from row 1
        return ok(rows, r => (r.id === 1 && requests.length === 1 ? "lost the code" : fakeTranslate(r)))
    }
    const out = await translateRows(["あ", String.raw`\N[1]い`, "う"], call, { rowsPerRequest: 10, matcher })
    assert.deepEqual(requests, [[0, 1, 2], [1]])
    assert.deepEqual(out, ["EN(あ)", String.raw`EN(\N[1]い)`, "EN(う)"])
})

test("a whole-request failure (e.g. refusal) is split so one bad row doesn't sink the rest", async () => {
    const requests: number[][] = []
    const call: ModelCall = async rows => {
        requests.push(rows.map(r => r.id))
        if (rows.some(r => r.id === 2)) return { kind: "failed", reason: "model declined" }
        return ok(rows)
    }
    const logs: string[] = []
    const out = await translateRows(["a", "b", "c", "d"], call, { rowsPerRequest: 4, matcher, log: m => logs.push(m) })
    assert.deepEqual(out, ["EN(a)", "EN(b)", "", "EN(d)"])
    assert.deepEqual(requests, [[0, 1, 2, 3], [0, 1], [2, 3], [2], [3]])
    assert.ok(logs.some(l => l.includes("Row 2 left untranslated")))
})

test("rows missing from the reply are retried", async () => {
    let n = 0
    const call: ModelCall = async rows => {
        n++
        const r = ok(rows)
        if (n === 1) r.translations.delete(1)
        return r
    }
    const out = await translateRows(["a", "b"], call, { rowsPerRequest: 5, matcher })
    assert.deepEqual(out, ["EN(a)", "EN(b)"])
    assert.equal(n, 2)
})

test("abort stops before the next request", async () => {
    let aborted = false
    let calls = 0
    const call: ModelCall = async rows => { calls++; aborted = true; return ok(rows) }
    const out = await translateRows(["a", "b", "c"], call, { rowsPerRequest: 1, matcher, isAborted: () => aborted })
    assert.equal(calls, 1)
    assert.deepEqual(out, ["EN(a)", "", ""])
})

test("API errors propagate so Translator++ reports them", async () => {
    const call: ModelCall = async () => { throw new Error("401") }
    await assert.rejects(translateRows(["a"], call, { rowsPerRequest: 1, matcher }), /401/)
})

test("parseTranslations accepts the schema shape and rejects anything else", () => {
    assert.deepEqual(parseTranslations('{"translations":[{"id":0,"text":"x"},{"id":1,"text":"y"}]}'), new Map([[0, "x"], [1, "y"]]))
    assert.equal(parseTranslations("not json"), null)
    assert.equal(parseTranslations('{"rows":[]}'), null)
})
