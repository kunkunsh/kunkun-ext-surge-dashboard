#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

const rootDir = path.resolve(import.meta.dirname, "..");
const failures = [];

function fail(message) {
  failures.push(message);
}

function readUtf8(relPath) {
  return readFileSync(path.join(rootDir, relPath), "utf8");
}

function collectTsFiles(relDir) {
  const absDir = path.join(rootDir, relDir);
  if (!existsSync(absDir)) {
    fail(`Missing directory: ${relDir}`);
    return [];
  }
  const out = [];
  const walk = (dir) => {
    for (const entry of readdirSync(dir)) {
      const full = path.join(dir, entry);
      const stat = statSync(full);
      if (stat.isDirectory()) {
        walk(full);
      } else if (full.endsWith(".ts") || full.endsWith(".tsx")) {
        out.push(path.relative(rootDir, full));
      }
    }
  };
  walk(absDir);
  return out;
}

// 1. Verify LICENSE and NOTICE
if (!existsSync(path.join(rootDir, "LICENSE"))) {
  fail("Missing root LICENSE file");
} else {
  const licenseText = readUtf8("LICENSE");
  if (!licenseText.includes("Apache License") || !licenseText.includes("Version 2.0")) {
    fail("Root LICENSE is not Apache-2.0");
  }
}

if (!existsSync(path.join(rootDir, "NOTICE"))) {
  fail("Missing root NOTICE file");
} else if (readUtf8("NOTICE").trim().length === 0) {
  fail("Root NOTICE file is empty");
}

// 2. Verify license & private metadata across root and all workspace packages
const packagePaths = [
  "package.json",
  "packages/contract/package.json",
  "packages/core/package.json",
  "packages/client/package.json",
  "packages/web-ui/package.json",
  "apps/web/package.json",
  "integrations/kunkun/package.json",
];

for (const pkgRel of packagePaths) {
  const fullPath = path.join(rootDir, pkgRel);
  if (!existsSync(fullPath)) {
    fail(`Missing package manifest: ${pkgRel}`);
    continue;
  }
  const pkg = JSON.parse(readUtf8(pkgRel));
  if (pkg.license !== "Apache-2.0") {
    fail(`${pkgRel}: expected "license": "Apache-2.0", got ${JSON.stringify(pkg.license)}`);
  }
  if (pkg.private !== true) {
    fail(`${pkgRel}: expected "private": true, got ${JSON.stringify(pkg.private)}`);
  }
}

// 3. Scan all tracked files for private symbols and owner local paths
const forbiddenPatterns = [
  { label: "private-repo-ref", regex: new RegExp(["\\bx", "ross", "dev\\b"].join("[-_]?"), "i") },
  { label: "private-daemon-ref", regex: new RegExp(["\\bx", "ross", "d\\b"].join(""), "i") },
  { label: "private-project-ref", regex: new RegExp(["\\bx", "ross\\b"].join(""), "i") },
  { label: "legacy-repo-ref", regex: new RegExp(["\\bcross", "copy\\b"].join(""), "i") },
  { label: "private-feature-ref", regex: new RegExp(["\\bcross", "flow\\b"].join(""), "i") },
  { label: "private-source-ref", regex: new RegExp(["x", "net", "-source-surge"].join(""), "i") },
  { label: "private-net-ref", regex: new RegExp(["\\bkk", "net\\b"].join(""), "i") },
  { label: "macOS user home path", regex: new RegExp(["", "Users", "hk\\b"].join("\\/")) },
  { label: "external volume path", regex: new RegExp(["", "Volumes", "Portable2TB"].join("\\/")) },
  { label: "Linux user home path", regex: new RegExp(["", "home", "hk\\b"].join("\\/")) },
];

const trackedOutput = execFileSync("git", ["ls-files", "-z"], {
  cwd: rootDir,
  encoding: "utf8",
});
const trackedFiles = trackedOutput.split("\0").filter(Boolean);

for (const relPath of trackedFiles) {
  if (relPath === "pnpm-lock.yaml") continue;
  const absPath = path.join(rootDir, relPath);
  if (!existsSync(absPath)) continue;
  const content = readFileSync(absPath, "utf8");
  for (const { label, regex } of forbiddenPatterns) {
    if (regex.test(content)) {
      fail(`Clean-room IP/path violation (${label}) in tracked file: ${relPath}`);
    }
  }
}

// 4. Verify packages/core purity invariants
const coreFiles = collectTsFiles("packages/core/src");
if (coreFiles.length === 0) fail("packages/core/src has no TypeScript files");
for (const relPath of coreFiles) {
  const content = readUtf8(relPath);
  if (/from\s+["']node:/.test(content)) fail(`packages/core purity violation (node: import) in ${relPath}`);
  if (/from\s+["']@kunkunsh\//.test(content)) fail(`packages/core purity violation (@kunkunsh import) in ${relPath}`);
  if (/\bfetch\s*\(/.test(content)) fail(`packages/core purity violation (fetch) in ${relPath}`);
  if (/\b(?:localStorage|sessionStorage|indexedDB)\b/i.test(content)) {
    fail(`packages/core purity violation (Web Storage/IndexedDB) in ${relPath}`);
  }
  if (/\b(?:window|document)\b/.test(content)) {
    fail(`packages/core purity violation (DOM global) in ${relPath}`);
  }
}

// 5. Verify packages/web-ui purity invariants
const webUiFiles = collectTsFiles("packages/web-ui/src");
if (webUiFiles.length === 0) fail("packages/web-ui/src has no TypeScript files");
for (const relPath of webUiFiles) {
  const content = readUtf8(relPath);
  if (/\bfetch\s*\(/.test(content)) fail(`packages/web-ui purity violation (fetch) in ${relPath}`);
  if (/from\s+["']@kunkunsh\//.test(content)) fail(`packages/web-ui purity violation (@kunkunsh import) in ${relPath}`);
  if (/from\s+["']node:/.test(content)) fail(`packages/web-ui purity violation (node: import) in ${relPath}`);
  if (/\bsessionStorage\b/.test(content)) fail(`packages/web-ui purity violation (sessionStorage) in ${relPath}`);
  if (/\bindexedDB\b/i.test(content)) fail(`packages/web-ui purity violation (indexedDB) in ${relPath}`);
  if (/document\.cookie/.test(content)) fail(`packages/web-ui purity violation (document.cookie) in ${relPath}`);
}

// 6. Verify integrations/kunkun purity invariants & manifest
const kunkunPkg = JSON.parse(readUtf8("integrations/kunkun/package.json"));
if (JSON.stringify(kunkunPkg.kunkun?.permissions) !== JSON.stringify(["network:profile-request"])) {
  fail("integrations/kunkun/package.json: permissions must be strictly [\"network:profile-request\"]");
}
const hasFrameCmd = Array.isArray(kunkunPkg.kunkun?.commands)
  && kunkunPkg.kunkun.commands.some((c) => c?.mode === "frame" && c?.main === "dist/index.html");
if (!hasFrameCmd) {
  fail("integrations/kunkun/package.json: missing frame command with main dist/index.html");
}

const kunkunFiles = collectTsFiles("integrations/kunkun/src");
if (kunkunFiles.length === 0) fail("integrations/kunkun/src has no TypeScript files");
const glueRel = "integrations/kunkun/src/host-transport.ts";
if (!existsSync(path.join(rootDir, glueRel))) {
  fail(`Missing ${glueRel}`);
} else {
  const glueLines = readUtf8(glueRel).split("\n").length;
  if (glueLines >= 300) {
    fail(`${glueRel}: expected < 300 lines, got ${glueLines}`);
  }
}

for (const relPath of kunkunFiles) {
  const content = readUtf8(relPath);
  if (/addEventListener\s*\(\s*["']message["']/.test(content)) fail(`integrations/kunkun purity violation (message listener) in ${relPath}`);
  if (/targetOrigin\s*:\s*["']\*["']/.test(content)) fail(`integrations/kunkun purity violation (wildcard targetOrigin) in ${relPath}`);
  if (/\bfetch\s*\(/.test(content)) fail(`integrations/kunkun purity violation (fetch) in ${relPath}`);
  if (/from\s+["']node:/.test(content)) fail(`integrations/kunkun purity violation (node: import) in ${relPath}`);
  if (/companion-proxy/.test(content)) fail(`integrations/kunkun purity violation (companion-proxy) in ${relPath}`);
  if (/node-transport/.test(content)) fail(`integrations/kunkun purity violation (node-transport) in ${relPath}`);
  if (/host\.storage/.test(content)) fail(`integrations/kunkun purity violation (host.storage) in ${relPath}`);
  if (/\bsessionStorage\b/.test(content)) fail(`integrations/kunkun purity violation (sessionStorage) in ${relPath}`);
  if (/\bindexedDB\b/i.test(content)) fail(`integrations/kunkun purity violation (indexedDB) in ${relPath}`);
}

if (failures.length > 0) {
  console.error("Clean-room audit FAILED:");
  for (const item of failures) {
    console.error(`  - ${item}`);
  }
  process.exit(1);
}

console.log(
  `Clean-room audit PASSED (${trackedFiles.length} tracked files scanned, ${packagePaths.length} package manifests verified, core/web-ui/kunkun purity invariants verified).`,
);
