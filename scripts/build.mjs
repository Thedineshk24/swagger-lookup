#!/usr/bin/env node
// validate the package before a publish: tests + a dry-run pack
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, { cwd: root, stdio: "inherit", shell: process.platform === "win32", ...opts });
  if (r.status !== 0) process.exit(r.status ?? 1);
  return r;
}

console.log(`building ${pkg.name}@${pkg.version}`);

if (!pkg.bin?.["swagger-lookup"]) {
  console.error("error: package.json is missing bin.swagger-lookup");
  process.exit(1);
}
const bin = path.join(root, pkg.bin["swagger-lookup"]);
if (!existsSync(bin)) {
  console.error(`error: bin entry points at a missing file: ${pkg.bin["swagger-lookup"]}`);
  process.exit(1);
}

for (const name of pkg.files || []) {
  if (!existsSync(path.join(root, name))) {
    console.error(`error: files entry is missing: ${name}`);
    process.exit(1);
  }
}

run("npx", ["vitest", "run"]);
run("npm", ["pack", "--dry-run"]);

console.log(`✓ build ok  ${pkg.name}@${pkg.version}`);
