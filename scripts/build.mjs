import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import { dirname, join, resolve } from "node:path"
import { fileURLToPath, pathToFileURL } from "node:url"

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const dist = join(root, "dist")
const guiDir = join(root, "gui")
const sourcePackage = JSON.parse(readFileSync(join(root, "package.json"), "utf8"))

rmSync(dist, { recursive: true, force: true })
mkdirSync(dist, { recursive: true })

const tsc = join(root, "node_modules", "typescript", "bin", "tsc")
execFileSync(process.execPath, [tsc, "-p", join(root, "tsconfig.build.json")], {
  cwd: root,
  stdio: "inherit",
})

const guiRuntimeFiles = readdirSync(guiDir)
  .filter(
    (name) => name === "plugin.toml" || name === "package.json" || name.endsWith(".js"),
  )
  .sort()
for (const required of ["plugin.toml", "init.js"]) {
  if (!guiRuntimeFiles.includes(required)) {
    throw new Error(`Missing GUI runtime file: gui/${required}`)
  }
}

mkdirSync(join(dist, "gui"), { recursive: true })
for (const file of guiRuntimeFiles) {
  const destination = join(dist, "gui", file)
  cpSync(join(guiDir, file), destination)
  if (file.endsWith(".js")) {
    execFileSync(process.execPath, ["--check", destination], { stdio: "inherit" })
  }
}

const {
  scripts: _scripts,
  devDependencies: _devDependencies,
  packageManager: _packageManager,
  exports: _exports,
  files: _files,
  ...runtimeManifest
} = sourcePackage
const builtManifest = {
  ...runtimeManifest,
  exports: {
    ".": "./server.js",
    "./server": "./server.js",
    "./gui-experimental": "./gui/plugin.toml",
  },
  files: ["server.js", "server.d.ts", "gui", "README.md", "LICENSE"],
}
writeFileSync(join(dist, "package.json"), `${JSON.stringify(builtManifest, null, 2)}\n`)
cpSync(join(root, "README.md"), join(dist, "README.md"))
cpSync(join(root, "LICENSE"), join(dist, "LICENSE"))

for (const target of Object.values(builtManifest.exports)) {
  const relative = target.replace(/^\.\//, "")
  if (!existsSync(join(dist, relative))) {
    throw new Error(`Built export target is missing: ${target}`)
  }
}
for (const required of ["server.js", "server.d.ts"]) {
  if (!existsSync(join(dist, required))) {
    throw new Error(`Build did not produce dist/${required}`)
  }
}

const built = await import(pathToFileURL(join(dist, "server.js")).href)
if (
  !built.default ||
  built.default.id !== "session-overview" ||
  typeof built.default.setup !== "function"
) {
  throw new Error("Built server plugin did not export the expected session-overview plugin")
}

console.log(`Built ${sourcePackage.name} ${sourcePackage.version} into dist/`)
