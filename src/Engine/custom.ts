/**
 * Translator++ engine plumbing, adapted from rafael-vasconcellos/gemini-addon
 * (MIT). Translator++ calls `engine.translate(rows, options)` with a batch of
 * rows ("rowByRow" mode) and expects `options.onAfterLoading(result)` with one
 * translation per row, or `options.onError(...)`.
 */

export interface TranslationFailExceptionDTO {
    message: string
    status?: number | string
}

export class TranslationFailException extends Error {
    public status: TranslationFailExceptionDTO["status"]
    constructor(data: TranslationFailExceptionDTO) {
        super(data.message)
        this.status = data.status
    }
}

export abstract class CustomEngine {
    protected engine: TranslatorEngine
    protected aborted = false
    protected currentOptions: Partial<TranslatorOptions> = {}

    constructor(engineOptions: TranslationEngineOptions) {
        engineOptions.mode = "rowByRow"
        this.engine = new TranslatorEngine(engineOptions)
        this.engine.translate = this.translate.bind(this)
        this.engine.abort = () => { this.aborted = true }
    }

    public option<T = string>(key: string): T | undefined {
        const value = this.engine?.getOptions(key)
        return value === "" || value === null ? undefined : value
    }

    public update(option: string, value: unknown) { this.engine.update(option, value) }
    public init() { this.engine.init() }
    public getEngine() { return this.engine }

    /** Return one translation per input row, same order. */
    protected abstract fetcher(texts: string[]): Promise<string[]>
    /** Checked before a batch starts; return a message to refuse to run. */
    protected abstract preflight(): string | null

    public async translate(texts: string[], options: Partial<TranslatorOptions>) {
        const startTime = performance.now()
        this.aborted = false
        this.currentOptions = options

        const problem = this.preflight()
        if (problem) {
            alert(problem)
            trans.abortTranslation()
            options.always?.()
            return
        }

        ui.log(`\nClaude: batch of ${texts.length} row(s)`)
        try {
            const translation = await this.fetcher(texts)
            ui.log(`Claude: batch done in ${((performance.now() - startTime) / 1000).toFixed(1)}s`)
            const result: TranslatorEngineResults = {
                sourceText: texts.join(),
                translationText: translation.join(),
                source: texts,
                translation,
            }
            if (!options.onAfterLoading) {
                throw new TranslationFailException({ status: 200, message: 'Fatal error: "onAfterLoading" callback not received' })
            }
            await options.onAfterLoading(result)
        } catch (e: any) {
            if (!(e instanceof TranslationFailException)) ui.log(e?.stack ?? String(e))
            if (options.onError) options.onError(e, undefined, e?.message ?? String(e))
            else ui.log('Fatal error: "onError" callback not received')
        } finally {
            options.always?.()
        }
    }
}
