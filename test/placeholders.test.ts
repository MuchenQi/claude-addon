import test from "node:test"
import assert from "node:assert/strict"
import { buildMatcher, mask, unmask, isTriviallyUntranslatable } from "../src/Engine/placeholders"

const auto = buildMatcher("auto")

test("RPG Maker codes become numbered tokens and round-trip", () => {
    const src = String.raw`\C[2]ハロルド\C[0]：「\N[1]、\V[5]ゴールドだ！」\!`
    const row = mask(src, auto)
    assert.deepEqual(row.codes, [String.raw`\C[2]`, String.raw`\C[0]`, String.raw`\N[1]`, String.raw`\V[5]`, String.raw`\!`])
    assert.equal(row.masked, "⟦1⟧ハロルド⟦2⟧：「⟦3⟧、⟦4⟧ゴールドだ！」⟦5⟧")

    // Model reorders tokens for English word order: allowed.
    const out = unmask("⟦1⟧Harold⟦2⟧: \"⟦4⟧ gold, ⟦3⟧!\"⟦5⟧", row)
    assert.deepEqual(out, { ok: true, text: String.raw`\C[2]Harold\C[0]: "\V[5] gold, \N[1]!"\!` })
})

test("dropped, duplicated or invented tokens are rejected", () => {
    const row = mask(String.raw`\C[2]Hi\C[0]`, auto)
    assert.equal(unmask("⟦1⟧Salut", row).ok, false)
    assert.equal(unmask("⟦1⟧Sa⟦1⟧lut⟦2⟧", row).ok, false)
    assert.equal(unmask("⟦1⟧Salut⟦2⟧⟦3⟧", row).ok, false)
})

test("spaces inside token brackets are tolerated", () => {
    const row = mask(String.raw`\N[1] smiles.`, auto)
    assert.deepEqual(unmask("⟦ 1 ⟧ sourit.", row), { ok: true, text: String.raw`\N[1] sourit.` })
})

test("leading/trailing whitespace is kept out of the model and restored", () => {
    const row = mask("  こんにちは\n", auto)
    assert.equal(row.masked, "こんにちは")
    assert.deepEqual(unmask("Hello", row), { ok: true, text: "  Hello\n" })
})

test("bare backslash codes don't swallow words after a literal \\n", () => {
    const row = mask(String.raw`Line one\nHello \G`, auto)
    assert.deepEqual(row.codes, [String.raw`\n`, String.raw`\G`])
    assert.equal(row.masked, "Line one⟦1⟧Hello ⟦2⟧")
})

test("printf, %n, brace, Ren'Py and HTML placeholders", () => {
    const cases: [string, string[]][] = [
        ["%1は%2を手に入れた！", ["%1", "%2"]],
        ["Got %d coins (%s)", ["%d", "%s"]],
        ["{0} hits {1:N0} times", ["{0}", "{1:N0}"]],
        ["{i}Hey{/i} [player_name]!", ["{i}", "{/i}", "[player_name]"]],
        ["<color=#ff0>Warning</color>", ["<color=#ff0>", "</color>"]],
        ["Hello[r]World[p]", ["[r]", "[p]"]],
    ]
    for (const [src, codes] of cases) assert.deepEqual(mask(src, auto).codes, codes, src)
})

test("50% off and plain brackets in prose are left alone", () => {
    assert.deepEqual(mask("50% of players", auto).codes, [])
})

test("profile none sends text untouched", () => {
    const row = mask(String.raw`\C[2]Hi`, buildMatcher("none"))
    assert.equal(row.masked, String.raw`\C[2]Hi`)
})

test("custom regexes run first; invalid ones throw a readable error", () => {
    const m = buildMatcher("auto", "# comment\n@@\\w+@@")
    assert.deepEqual(mask("Hi @@hero@@", m).codes, ["@@hero@@"])
    assert.throws(() => buildMatcher("auto", "(unclosed"), /Invalid custom control-code regex/)
})

test("rows with no letters outside codes are trivially untranslatable", () => {
    assert.equal(isTriviallyUntranslatable(mask(String.raw`\C[2]\V[1]`, auto)), true)
    assert.equal(isTriviallyUntranslatable(mask("……！？ 100", auto)), true)
    assert.equal(isTriviallyUntranslatable(mask("はい", auto)), false)
})
