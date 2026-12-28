// Translator++ runs this file with `this` bound to the add-on object.
// Keep it free of import/export statements so it stays a plain script and
// `this` is not rewritten by the bundler.

try {
    const { EngineClient } = require("www/addons/claude-api/engine.js") as typeof import("./Engine/claude")
    const thisAddon = this as unknown as Addon
    const client = new EngineClient(thisAddon)
    trans[thisAddon.package.name] = client.getEngine()
    thisAddon.optionsForm = client.getEngine().optionsForm

    $(document).ready(function () {
        client.init()
    })
} catch (e: any) {
    alert("Claude add-on failed to load:\n" + (e?.stack ?? e))
}
