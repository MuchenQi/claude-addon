/**
 * Control-code protection.
 *
 * Before a row goes to Claude, every game control code / placeholder in it is
 * swapped for an opaque token such as ⟦1⟧. After translation each token must
 * come back exactly once; then the original codes are put back. A row whose
 * tokens don't round-trip is rejected (retried, then left untranslated) rather
 * than written into the game with broken codes.
 */

export type ProfileName = "auto" | "rpgmaker" | "wolf" | "renpy" | "kirikiri" | "generic" | "none"

interface PatternDef { name: string; source: string }

// Order matters: at each position the first alternative that matches wins,
// so specific forms come before the general ones they overlap with.
const PATTERNS: Record<string, PatternDef> = {
    // \C[2], \N[1], \FS[24], \px[10], Wolf \self[1], \cdb[0:1:2], \r[漢字,かんじ]
    bsBracket:   { name: "backslash code with [args]", source: String.raw`\\[A-Za-z]+\[[^\]\n]*\]` },
    // Yanfly-style \n<Name>, \ow<...>
    bsAngle:     { name: "backslash code with <args>", source: String.raw`\\[A-Za-z]+<[^>\n]*>` },
    // \{ \} \$ \. \| \! \> \< \^ \\
    bsSymbol:    { name: "backslash symbol code",      source: String.raw`\\[{}$.|!><^\\]` },
    // bare \G, \AA, \E (not followed by more letters, so "\nHello" is not eaten)
    bsBare:      { name: "bare backslash code",        source: String.raw`\\[A-Za-z]{1,3}(?![A-Za-z])` },
    // literal escape sequences in extracted strings: \n \r \t
    escapes:     { name: "literal escape",             source: String.raw`\\[nrt]` },
    // %1 %2 (RPG Maker system terms), %s %d %05.2f %1$s
    printf:      { name: "printf / %n placeholder",    source: String.raw`%(?:\d+\$)?[-+ 0#]*\d*(?:\.\d+)?[sdifuxXc]|%\d+` },
    // {0} {1:N2} {name} ${var}
    braces:      { name: "brace placeholder",          source: String.raw`\$\{[^}\n]+\}|\{\d+(?::[^}\n]*)?\}|\{[A-Za-z_][\w.]*\}` },
    // Ren'Py text tags {i} {/i} {color=#f00} {w=0.5}
    renpyTags:   { name: "Ren'Py text tag",            source: String.raw`\{/?[A-Za-z_]+(?:=[^}\n]*)?\}` },
    // Ren'Py interpolation [player_name] [mc.name]
    renpyInterp: { name: "Ren'Py interpolation",       source: String.raw`\[[A-Za-z_][\w.]*\]` },
    // KiriKiri / TyranoScript inline tags [r] [l] [p] [ruby text="..."]
    krTags:      { name: "KiriKiri/Tyrano tag",        source: String.raw`\[[A-Za-z_]+(?:\s+[^\]\n]*)?\]` },
    // HTML / Unity rich text <color=#fff> </b> <br/>
    htmlTags:    { name: "HTML / rich-text tag",       source: String.raw`</?[A-Za-z][\w-]*(?:[ =][^<>\n]*)?/?>` },
}

const PROFILES: Record<ProfileName, string[]> = {
    rpgmaker: ["bsBracket", "bsAngle", "bsSymbol", "bsBare", "printf", "htmlTags"],
    wolf:     ["bsBracket", "bsAngle", "bsSymbol", "bsBare", "printf"],
    renpy:    ["renpyTags", "renpyInterp", "braces", "printf", "escapes"],
    kirikiri: ["krTags", "escapes"],
    generic:  ["escapes", "printf", "braces", "htmlTags"],
    auto: [
        "bsBracket", "bsAngle", "bsSymbol", "bsBare", "escapes",
        "printf", "braces", "renpyTags", "renpyInterp", "krTags", "htmlTags",
    ],
    none: [],
}

export const PROFILE_NAMES = Object.keys(PROFILES) as ProfileName[]

export const TOKEN_OPEN = "⟦"
export const TOKEN_CLOSE = "⟧"
const token = (n: number) => `${TOKEN_OPEN}${n}${TOKEN_CLOSE}`
// Tolerate the model adding spaces inside the brackets.
const TOKEN_RE = /⟦\s*(\d+)\s*⟧/g

/**
 * Build the matcher for a profile plus the user's own regexes (one per line,
 * tried first). Throws with a readable message on an invalid custom regex.
 */
export function buildMatcher(profile: ProfileName, customPatterns = ""): RegExp | null {
    const custom = customPatterns
        .split(/\r?\n/)
        .map(line => line.trim())
        .filter(line => line && !line.startsWith("#"))
    for (const src of custom) {
        try { new RegExp(src) } catch (e: any) {
            throw new Error(`Invalid custom control-code regex "${src}": ${e.message}`)
        }
    }
    const builtIn = (PROFILES[profile] ?? PROFILES.auto).map(key => PATTERNS[key].source)
    const all = [...custom, ...builtIn]
    if (!all.length) return null
    return new RegExp(all.map(src => `(?:${src})`).join("|"), "g")
}

export interface MaskedRow {
    /** Text sent to the model: inner text with codes replaced by ⟦n⟧ */
    masked: string
    /** codes[i] is the original text of token ⟦i+1⟧ */
    codes: string[]
    /** Leading / trailing whitespace, kept out of the model's hands */
    lead: string
    trail: string
}

export function mask(text: string, matcher: RegExp | null): MaskedRow {
    const leadLen = text.length - text.trimStart().length
    const lead = text.slice(0, leadLen)
    const rest = text.slice(leadLen)
    const inner = rest.trimEnd()
    const trail = rest.slice(inner.length)

    const codes: string[] = []
    let masked = inner
    if (matcher) {
        matcher.lastIndex = 0
        masked = inner.replace(matcher, match => {
            if (!match) return match
            codes.push(match)
            return token(codes.length)
        })
    }
    return { masked, codes, lead, trail }
}

/** True when there is nothing for a translator to do (empty, or only codes/punctuation/digits). */
export function isTriviallyUntranslatable(row: MaskedRow): boolean {
    const stripped = row.masked.replace(TOKEN_RE, "")
    return !/[\p{L}]/u.test(stripped)
}

export type UnmaskResult =
    | { ok: true; text: string }
    | { ok: false; reason: string }

export function unmask(translated: string, row: MaskedRow): UnmaskResult {
    const seen = new Map<number, number>()
    for (const m of translated.matchAll(TOKEN_RE)) {
        const n = Number(m[1])
        seen.set(n, (seen.get(n) ?? 0) + 1)
    }
    const problems: string[] = []
    for (let n = 1; n <= row.codes.length; n++) {
        const count = seen.get(n) ?? 0
        if (count !== 1) problems.push(`${token(n)} (${row.codes[n - 1]}) appears ${count}×`)
    }
    for (const n of seen.keys()) {
        if (n < 1 || n > row.codes.length) problems.push(`unknown token ${token(n)}`)
    }
    if (problems.length) return { ok: false, reason: problems.join("; ") }

    const restored = translated.replace(TOKEN_RE, (_, n) => row.codes[Number(n) - 1])
    // The model handles inner text only; re-apply the original outer whitespace.
    return { ok: true, text: row.lead + restored.trim() + row.trail }
}
