import { mask, unmask, isTriviallyUntranslatable, MaskedRow } from "./placeholders"
import { RowForModel } from "./prompt"

export type ModelReply =
    | { kind: "ok"; translations: Map<number, string> }
    /** The whole request produced nothing usable (refusal, schema failure, cut off, bad JSON) */
    | { kind: "failed"; reason: string }

/** Sends one request. API/network errors should throw: they abort the batch. */
export type ModelCall = (rows: RowForModel[]) => Promise<ModelReply>

export interface BatchOptions {
    rowsPerRequest: number
    matcher: RegExp | null
    /** Total tries per row, first try included */
    maxAttempts?: number
    log?: (msg: string) => void
    isAborted?: () => boolean
    onProgress?: (done: number, total: number) => void
}

/**
 * Translate rows in batches. Returns one string per input row, in order.
 * A row that never comes back with its control codes intact is returned as ""
 * so Translator++ leaves that cell untranslated instead of writing broken codes.
 */
export async function translateRows(texts: string[], call: ModelCall, opts: BatchOptions): Promise<string[]> {
    const log = opts.log ?? (() => {})
    const maxAttempts = opts.maxAttempts ?? 3
    const rows: MaskedRow[] = texts.map(t => mask(t ?? "", opts.matcher))
    const results: (string | null)[] = texts.map(() => null)

    const pending: number[] = []
    rows.forEach((row, i) => {
        if (isTriviallyUntranslatable(row)) results[i] = texts[i] ?? ""
        else pending.push(i)
    })

    const preview = (i: number) => JSON.stringify((texts[i] ?? "").slice(0, 60))

    async function run(ids: number[], attempt: number): Promise<void> {
        if (opts.isAborted?.()) return
        const reply = await call(ids.map(id => ({ id, text: rows[id].masked })))

        const failed: number[] = []
        if (reply.kind === "ok") {
            for (const id of ids) {
                const out = reply.translations.get(id)
                if (out === undefined) {
                    log(`Row ${id}: missing from reply (try ${attempt}/${maxAttempts})`)
                    failed.push(id)
                    continue
                }
                const restored = unmask(out, rows[id])
                if (restored.ok) results[id] = restored.text
                else {
                    log(`Row ${id}: control codes changed: ${restored.reason} (try ${attempt}/${maxAttempts})`)
                    failed.push(id)
                }
            }
        } else {
            log(`Request for ${ids.length} row(s) failed: ${reply.reason} (try ${attempt}/${maxAttempts})`)
            failed.push(...ids)
        }

        if (!failed.length) return
        if (attempt >= maxAttempts) {
            for (const id of failed) {
                results[id] = ""
                log(`Row ${id} left untranslated after ${maxAttempts} tries: ${preview(id)}`)
            }
            return
        }
        // A whole-request failure on several rows: split, so one problem row
        // (e.g. a refusal) can't sink its neighbours. Otherwise retry just the bad rows.
        if (reply.kind === "failed" && failed.length > 1) {
            const mid = Math.ceil(failed.length / 2)
            await run(failed.slice(0, mid), attempt + 1)
            await run(failed.slice(mid), attempt + 1)
        } else {
            await run(failed, attempt + 1)
        }
    }

    const size = Math.max(1, Math.floor(opts.rowsPerRequest) || 1)
    for (let start = 0; start < pending.length; start += size) {
        if (opts.isAborted?.()) break
        await run(pending.slice(start, start + size), 1)
        opts.onProgress?.(Math.min(start + size, pending.length), pending.length)
    }

    return results.map(r => r ?? "")
}

/** Parse the structured-output JSON. Returns null when it isn't the expected shape. */
export function parseTranslations(json: string): Map<number, string> | null {
    let data: any
    try { data = JSON.parse(json) } catch { return null }
    if (!data || !Array.isArray(data.translations)) return null
    const map = new Map<number, string>()
    for (const item of data.translations) {
        if (item && Number.isInteger(item.id) && typeof item.text === "string" && !map.has(item.id)) {
            map.set(item.id, item.text)
        }
    }
    return map
}
