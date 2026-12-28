export type Effort = "low" | "medium" | "high" | "xhigh" | "max"

export interface ModelCaps {
    /** Accepts output_config.effort; `xhigh` false means clamp xhigh → high */
    effort: boolean
    xhigh: boolean
    /** Server-side refusal fallback (`fallbacks: "default"`) is available */
    fallbacks: boolean
    /**
     * Honors a non-default temperature. Only models from before Claude 4.7 do,
     * and only on API version 2023-06-01: API version 2026-10-21 (what the
     * SDK sends) rejects `temperature` on every model.
     */
    temperature: boolean
}

const CURRENT: ModelCaps = { effort: true, xhigh: true, fallbacks: true, temperature: false }

const CAPS: Record<string, ModelCaps> = {
    "claude-opus-5-6":   CURRENT,
    "claude-sonnet-5-6": CURRENT,
    "claude-fable-5-2":  CURRENT,
    "claude-opus-5-5":   CURRENT,
    "claude-sonnet-5-5": CURRENT,
    "claude-haiku-5-5":  { effort: true,  xhigh: true,  fallbacks: false, temperature: false },
    "claude-opus-4-8":   { effort: true,  xhigh: true,  fallbacks: false, temperature: false },
    "claude-sonnet-4-6": { effort: true,  xhigh: false, fallbacks: false, temperature: true },
    "claude-opus-4-6":   { effort: true,  xhigh: false, fallbacks: false, temperature: true },
    "claude-haiku-4-5":  { effort: false, xhigh: false, fallbacks: false, temperature: true },
}

/** Shown in the options dropdown, first = default. */
export const MODEL_CHOICES = [
    "claude-opus-5-6",
    "claude-sonnet-5-6",
    "claude-haiku-5-5",
    "claude-fable-5-2",
    "claude-opus-5-5",
    "claude-sonnet-4-6",
    "claude-haiku-4-5",
]
export const DEFAULT_MODEL = MODEL_CHOICES[0]

/** Unknown IDs (typed into "Custom model ID") get effort only: the safest guess for a newer model. */
export function capsFor(model: string): ModelCaps {
    return CAPS[model] ?? { effort: true, xhigh: true, fallbacks: false, temperature: false }
}

export const LEGACY_API_VERSION = "2023-06-01"
