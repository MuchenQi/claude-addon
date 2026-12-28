export interface PromptSettings {
    sourceLanguage: string
    targetLanguage: string
    gameTitle: string
    gameEngine: string
    /** Free text from the options form: glossary, character voice notes, style rules */
    userNotes: string
}

/**
 * The system prompt is identical for every batch of a run, so it is cached
 * (cache_control on the block). Keep anything that varies per request out of it.
 */
export function buildSystemPrompt(s: PromptSettings): string {
    const about = [
        s.gameTitle && `Game: ${s.gameTitle}`,
        s.gameEngine && `Engine: ${s.gameEngine}`,
        `Source language: ${s.sourceLanguage || "detect from the text"}`,
        `Target language: ${s.targetLanguage}`,
    ].filter(Boolean).join("\n")

    const notes = s.userNotes.trim()

    return `You are the localization translator for a video game. You receive rows of in-game text extracted with Translator++ and return a translation for each row.

${about}

How to translate
- Write natural, idiomatic ${s.targetLanguage} that a native player would expect from a professionally localized game: dialogue should sound spoken, UI text should be short and conventional.
- Rows arrive in game order, so neighbouring rows are usually the same scene. Use them as context, but translate each row on its own and never merge, split, or reorder rows.
- Keep each character's voice consistent with the notes below. When a row starts with a speaker name or a name tag, keep that speaker's voice.
- Follow the glossary exactly. If a glossary term appears, use the given rendering every time, including in UI text.
- Translate everything that is text, including mature or crude content in the source: this is fiction and the job is a faithful localization. Do not add notes, warnings, or explanations.
- If a row is already in ${s.targetLanguage}, or is a code, a file name, or a number, return it unchanged.

Control codes
- Tokens like ⟦1⟧, ⟦2⟧ stand for game control codes (colors, variables, names, icons, waits, line breaks). Copy every token exactly once into the translation, unchanged.
- You may move a token so it sits next to the word it belongs to in the new word order (for example a color code around a name), but never drop, duplicate, renumber, or translate one.
- Keep the same number of line breaks as the source row: text boxes in the game have a fixed width and line count.

Output
- Reply with JSON only, matching the schema: {"translations": [{"id": <row id>, "text": "<translation>"}]} with exactly one entry for every row id you received.${notes ? `

Glossary, character voices, and style notes from the project lead (these take priority over the general guidance above):
<project_notes>
${notes}
</project_notes>` : ""}`
}

export interface RowForModel { id: number; text: string }

export function buildUserMessage(rows: RowForModel[]): string {
    return `Translate these rows:\n${JSON.stringify({ rows })}`
}

export const OUTPUT_SCHEMA = {
    type: "object",
    properties: {
        translations: {
            type: "array",
            items: {
                type: "object",
                properties: {
                    id: { type: "integer" },
                    text: { type: "string" },
                },
                required: ["id", "text"],
                additionalProperties: false,
            },
        },
    },
    required: ["translations"],
    additionalProperties: false,
} as const
