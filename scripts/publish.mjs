#!/usr/bin/env node
// publish the current package.json version to npm, then tag it in git
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const version = pkg.version;
const tag = `v${version}`;

function run(cmd, args, opts = {}) {
  const r = spawnSync(cmd, args, {
    cwd: root,
    stdio: opts.capture ? "pipe" : "inherit",
    encoding: "utf8",
    shell: process.platform === "win32",
    ...opts,
  });
  if (r.status !== 0) {
    if (opts.capture && r.stderr) process.stderr.write(r.stderr);
    process.exit(r.status ?? 1);
  }
  return (r.stdout || "").trim();
}

function tryRun(cmd, args) {
  return spawnSync(cmd, args, { cwd: root, encoding: "utf8", shell: process.platform === "win32" });
}

const who = tryRun("npm", ["whoami"]);
if (who.status !== 0) {
  console.error("error: not logged in to npm. run: npm login");
  process.exit(1);
}
const user = who.stdout.trim();
console.log(`publishing ${pkg.name}@${version} as ${user}`);

const existing = tryRun("npm", ["view", `${pkg.name}@${version}`, "version"]);
if (existing.status === 0 && existing.stdout.trim() === version) {
  console.error(`error: ${pkg.name}@${version} is already on npm. bump the version first (npm version patch|minor|major).`);
  process.exit(1);
}

const dirty = run("git", ["status", "--porcelain"], { capture: true });
if (dirty) {
  console.error("error: working tree is not clean. commit or stash before publishing.");
  console.error(dirty);
  process.exit(1);
}

run("node", [path.join("scripts", "build.mjs")]);

const pub = tryRun("npm", ["publish", "--access", "public"]);
if (pub.status !== 0) {
  const err = `${pub.stderr || ""}${pub.stdout || ""}`;
  process.stderr.write(err);
  if (/Two-factor authentication|bypass 2fa|granular access token/i.test(err)) {
    console.error(`
npm refused the publish because this account needs 2FA (or a granular token that can publish).

1. turn on 2FA:  https://www.npmjs.com/settings/${user}/tfa
2. or create a granular access token with "Bypass two-factor authentication" and "Read and write",
   then:  npm config set //registry.npmjs.org/:_authToken YOUR_TOKEN
3. run again:  npm run publish:npm
`);
  }
  process.exit(pub.status ?? 1);
}

const hasTag = tryRun("git", ["rev-parse", tag]);
if (hasTag.status !== 0) {
  run("git", ["tag", "-a", tag, "-m", `${pkg.name} ${version}`]);
  console.log(`tagged ${tag}`);
} else {
  console.log(`tag ${tag} already exists`);
}

console.log(`✓ published https://www.npmjs.com/package/${pkg.name}/v/${version}`);
console.log(`  push the tag with:  git push origin main --tags`);
