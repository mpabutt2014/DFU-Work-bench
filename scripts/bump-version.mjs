#!/usr/bin/env node
/**
 * Automatic Version Manager for AppleDFU & Serial Workbench
 *
 * Reads the current version from version.json and inspects all existing Git
 * `v*` tags to guarantee the newly assigned version is strictly higher than
 * every previous release and never collides with an existing version number.
 *
 * Usage:
 *   node scripts/bump-version.mjs               # Auto-bump minor (2.8.0 -> 2.9.0 -> 2.10.0)
 *   node scripts/bump-version.mjs patch         # Bump patch (2.8.0 -> 2.8.1)
 *   node scripts/bump-version.mjs major         # Bump major (2.8.0 -> 3.0.0)
 *   node scripts/bump-version.mjs 2.9.0         # Assign explicit version (must be unused)
 *   node scripts/bump-version.mjs --sync-only   # Sync version.json to all app files without bumping
 *   node scripts/bump-version.mjs --dry-run     # Print next version without writing files
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)$/;

function parseSemver(raw) {
  const cleaned = String(raw || '').trim().replace(/^v/i, '');
  const parts = cleaned.split('.');
  if (parts.length === 2 && /^\d+$/.test(parts[0]) && /^\d+$/.test(parts[1])) {
    return [Number(parts[0]), Number(parts[1]), 0];
  }
  const match = SEMVER_RE.exec(cleaned);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function formatSemver([major, minor, patch]) {
  return `${major}.${minor}.${patch}`;
}

function compareSemver(a, b) {
  for (let i = 0; i < 3; i++) {
    if (a[i] > b[i]) return 1;
    if (a[i] < b[i]) return -1;
  }
  return 0;
}

function computeBuildNumber([major, minor, patch], previousBuild = 0) {
  const calculated = major * 10000 + minor * 100 + patch;
  return Math.max(calculated, previousBuild + 1);
}

function getExistingGitVersions() {
  const versions = [];
  try {
    const output = execFileSync('git', ['tag', '-l', 'v*'], {
      cwd: ROOT_DIR,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    for (const line of output.split(/\r?\n/)) {
      const parsed = parseSemver(line);
      if (parsed) versions.push(parsed);
    }
  } catch {
    // Git not initialized or no tags yet
  }
  return versions;
}

function bumpTuple(base, mode) {
  const [major, minor, patch] = base;
  if (mode === 'major') return [major + 1, 0, 0];
  if (mode === 'patch') return [major, minor, patch + 1];
  return [major, minor + 1, 0]; // default: minor
}

function readVersionJson() {
  const filePath = path.join(ROOT_DIR, 'version.json');
  if (!fs.existsSync(filePath)) {
    throw new Error(`Missing required version manifest: ${filePath}`);
  }
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  const parsed = parseSemver(data.version);
  if (!parsed) {
    throw new Error(`Invalid semver "${data.version}" in ${filePath}`);
  }
  const build =
    typeof data.build === 'number' && Number.isFinite(data.build)
      ? data.build
      : computeBuildNumber(parsed, 0);
  return {
    version: formatSemver(parsed),
    build,
  };
}

function writeJsonVersion(relPath, nextVersion, extraFields = {}) {
  const filePath = path.join(ROOT_DIR, relPath);
  if (!fs.existsSync(filePath)) return;
  const obj = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  obj.version = nextVersion;
  Object.assign(obj, extraFields);
  fs.writeFileSync(filePath, `${JSON.stringify(obj, null, 2)}\n`, 'utf8');
}

function syncAllFiles(nextVersion, nextBuild) {
  // 1. version.json
  writeJsonVersion('version.json', nextVersion, { build: nextBuild });

  // 2. package.json
  writeJsonVersion('package.json', nextVersion);

  // 3. src-tauri/tauri.conf.json (version + bundle.macOS.bundleVersion)
  const tauriConfPath = path.join(ROOT_DIR, 'src-tauri/tauri.conf.json');
  if (fs.existsSync(tauriConfPath)) {
    const tauriConf = JSON.parse(fs.readFileSync(tauriConfPath, 'utf8'));
    tauriConf.version = nextVersion;
    tauriConf.bundle = tauriConf.bundle || {};
    tauriConf.bundle.macOS = tauriConf.bundle.macOS || {};
    tauriConf.bundle.macOS.bundleVersion = String(nextBuild);
    fs.writeFileSync(tauriConfPath, `${JSON.stringify(tauriConf, null, 2)}\n`, 'utf8');
  }

  // 4. src/version.ts
  const tsPath = path.join(ROOT_DIR, 'src/version.ts');
  fs.writeFileSync(
    tsPath,
    `// Auto-synced by scripts/bump-version.mjs on every GitHub push.\n` +
      `// Do not edit manually; update version.json or run \`npm run version:bump\`.\n` +
      `export const APP_VERSION = '${nextVersion}';\n` +
      `export const APP_BUILD = ${nextBuild};\n`,
    'utf8'
  );

  // 5. src-tauri/Cargo.toml (only update [package] version line)
  const cargoPath = path.join(ROOT_DIR, 'src-tauri/Cargo.toml');
  if (fs.existsSync(cargoPath)) {
    const cargoContent = fs.readFileSync(cargoPath, 'utf8');
    const updatedCargo = cargoContent.replace(
      /^version\s*=\s*"[^"]+"/m,
      `version = "${nextVersion}"`
    );
    fs.writeFileSync(cargoPath, updatedCargo, 'utf8');
  }

  // 6. xcode-macos/Info.plist
  const plistPath = path.join(ROOT_DIR, 'xcode-macos/Info.plist');
  if (fs.existsSync(plistPath)) {
    let plistContent = fs.readFileSync(plistPath, 'utf8');
    plistContent = plistContent.replace(
      /(<key>CFBundleShortVersionString<\/key>\s*<string>)[^<]+(<\/string>)/,
      `$1${nextVersion}$2`
    );
    plistContent = plistContent.replace(
      /(<key>CFBundleVersion<\/key>\s*<string>)[^<]+(<\/string>)/,
      `$1${nextBuild}$2`
    );
    fs.writeFileSync(plistPath, plistContent, 'utf8');
  }
}

function main() {
  const args = process.argv.slice(2);
  const dryRun = args.includes('--dry-run');
  const syncOnly = args.includes('--sync-only');
  const positional = args.filter((a) => !a.startsWith('--'));
  const requested = positional[0] || 'minor';

  const currentMeta = readVersionJson();
  const currentTuple = parseSemver(currentMeta.version);
  if (!currentTuple) {
    console.error(`Invalid current version "${currentMeta.version}" in version.json.`);
    process.exit(1);
  }

  if (syncOnly) {
    const versionStr = formatSemver(currentTuple);
    if (!dryRun) {
      syncAllFiles(versionStr, currentMeta.build);
    }
    console.log(versionStr);
    return;
  }

  const existingGitVersions = getExistingGitVersions();
  const usedSet = new Set(existingGitVersions.map(formatSemver));
  usedSet.add(formatSemver(currentTuple));

  // Establish the highest known version across version.json and all Git tags
  let highestTuple = currentTuple;
  for (const tagTuple of existingGitVersions) {
    if (compareSemver(tagTuple, highestTuple) > 0) {
      highestTuple = tagTuple;
    }
  }

  let candidateTuple;
  if (requested === 'major' || requested === 'minor' || requested === 'patch') {
    candidateTuple = bumpTuple(highestTuple, requested);
  } else {
    const parsedExplicit = parseSemver(requested);
    if (!parsedExplicit) {
      console.error(
        `Invalid version or bump mode "${requested}". Use major, minor, patch, or X.Y.Z (e.g. 2.9.0).`
      );
      process.exit(1);
    }
    candidateTuple = parsedExplicit;
  }

  // Guarantee the chosen version is strictly higher than all previous versions and unused
  const bumpFallbackMode = requested === 'patch' ? 'patch' : 'minor';
  while (
    usedSet.has(formatSemver(candidateTuple)) ||
    compareSemver(candidateTuple, highestTuple) <= 0
  ) {
    candidateTuple = bumpTuple(candidateTuple, bumpFallbackMode);
  }

  const nextVersion = formatSemver(candidateTuple);
  const nextBuild = computeBuildNumber(candidateTuple, currentMeta.build);

  if (!dryRun) {
    syncAllFiles(nextVersion, nextBuild);
  }

  console.log(nextVersion);
}

main();
