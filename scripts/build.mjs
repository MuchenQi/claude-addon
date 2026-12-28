// Builds the drop-in add-on:
//   dist/www/addons/<name>/{package.json, icon.png, main.js, engine.js}
// Extract (or copy) dist/www over the Translator++ folder's www/.
// `--zip` also writes release/<name>-v<version>.zip.
import * as esbuild from "esbuild"
import fs from "node:fs"
import path from "node:path"
import { execFileSync } from "node:child_process"

const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"))
const outDir = path.join("dist", "www", "addons", pkg.name)

fs.rmSync("dist", { recursive: true, force: true })
fs.mkdirSync(outDir, { recursive: true })

const common = {
    target: "es2021",
    platform: "browser", // Translator++ is NW.js: the SDK runs on the page's fetch
    legalComments: "inline",
    logLevel: "info",
}

// Engine + Anthropic SDK in one CommonJS file, required by main.js.
await esbuild.build({
    ...common,
    entryPoints: ["src/Engine/claude.ts"],
    outfile: path.join(outDir, "engine.js"),
    bundle: true,
    format: "cjs",
    keepNames: true,
    minify: false,
})

// main.js is a plain script: Translator++ runs it with `this` = the add-on.
// No bundling and no module format, so `this` survives.
await esbuild.build({
    ...common,
    entryPoints: ["src/main.ts"],
    outfile: path.join(outDir, "main.js"),
    bundle: false,
})

// Translator++ reads the add-on's package.json; ship only the manifest fields.
const manifestKeys = ["name", "title", "description", "icon", "author", "version", "main", "autoload", "load", "license"]
const manifest = Object.fromEntries(manifestKeys.filter(k => k in pkg).map(k => [k, pkg[k]]))
fs.writeFileSync(path.join(outDir, "package.json"), JSON.stringify(manifest, null, 2) + "\n")
fs.copyFileSync("icon.png", path.join(outDir, "icon.png"))
fs.copyFileSync("LICENSE", path.join(outDir, "LICENSE"))

const mainJs = fs.readFileSync(path.join(outDir, "main.js"), "utf8")
if (!/\bthis\b/.test(mainJs)) throw new Error("main.js lost its top-level `this`; Translator++ would not get the add-on object")

console.log(`\nBuilt ${outDir}`)

if (process.argv.includes("--zip")) {
    fs.mkdirSync("release", { recursive: true })
    const zip = path.resolve("release", `${pkg.name}-v${pkg.version}.zip`)
    fs.rmSync(zip, { force: true })
    if (process.platform === "win32") {
        // Windows' own bsdtar (10+) writes zip with -a; call it by path so Git Bash's GNU tar doesn't shadow it
        const tar = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe")
        execFileSync(tar, ["-a", "-c", "-f", zip, "www"], { cwd: "dist", stdio: "inherit" })
    } else {
        execFileSync("zip", ["-r", "-q", zip, "www"], { cwd: "dist", stdio: "inherit" })
    }
    console.log(`Packaged ${zip}`)
}
