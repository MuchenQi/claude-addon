// Bundles test/*.test.ts with esbuild and runs them with node:test.
import * as esbuild from "esbuild"
import fs from "node:fs"
import path from "node:path"
import os from "node:os"
import { spawnSync } from "node:child_process"

const outDir = path.join(os.tmpdir(), "claude-addon-tests") // node --test ignores files under node_modules
fs.rmSync(outDir, { recursive: true, force: true })

const entryPoints = fs.readdirSync("test").filter(f => f.endsWith(".test.ts")).map(f => path.join("test", f))
await esbuild.build({
    entryPoints,
    outdir: outDir,
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node20",
    logLevel: "warning",
})

const files = fs.readdirSync(outDir).filter(f => f.endsWith(".js")).map(f => path.join(outDir, f).replaceAll("\\", "/")) // node --test reads globs: no backslashes
const result = spawnSync(process.execPath, ["--test", ...files], { stdio: "inherit" })
process.exit(result.status ?? 1)
