import { readFileSync, writeFileSync } from "fs";

// Target version comes from `npm version <x>` (which sets npm_package_version)
// or an explicit CLI arg for manual runs: `node version-bump.mjs 0.2.0`.
const targetVersion = process.argv[2] || process.env.npm_package_version;
if (!targetVersion) {
  console.error(
    "No target version. Run via `npm version <x>` or pass it explicitly: node version-bump.mjs 0.2.0"
  );
  process.exit(1);
}

// Bump manifest.json version, keeping its minAppVersion.
const manifest = JSON.parse(readFileSync("manifest.json", "utf8"));
const { minAppVersion } = manifest;
manifest.version = targetVersion;
writeFileSync("manifest.json", `${JSON.stringify(manifest, null, 2)}\n`);

// Record which minAppVersion this release requires, so Obsidian can serve the
// right version to older clients.
const versions = JSON.parse(readFileSync("versions.json", "utf8"));
versions[targetVersion] = minAppVersion;
writeFileSync("versions.json", `${JSON.stringify(versions, null, 2)}\n`);

console.log(`Bumped to ${targetVersion} (minAppVersion ${minAppVersion}).`);
