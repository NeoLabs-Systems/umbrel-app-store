#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const VALID_CATEGORIES = new Set([
  "ai",
  "automation",
  "bitcoin",
  "crypto",
  "developer",
  "files",
  "finance",
  "media",
  "networking",
  "social",
]);

const RESERVED_PORTS = new Set([80, 443, 2000]);

const REQUIRED_MANIFEST_KEYS = [
  "manifestVersion",
  "id",
  "category",
  "name",
  "version",
  "tagline",
  "description",
  "developer",
  "website",
  "dependencies",
  "repo",
  "support",
  "port",
  "gallery",
  "path",
  "defaultUsername",
  "defaultPassword",
  "submitter",
  "submission",
];

const errors = [];
function error(msg) {
  errors.push(msg);
  console.error(`ERROR: ${msg}`);
}

function readTopLevelScalar(yaml, key) {
  const re = new RegExp(`^${key}:\\s*(.*)$`, "m");
  const m = yaml.match(re);
  if (!m) return null;
  return m[1].trim().replace(/^["']|["']$/g, "");
}

function validateStoreManifest() {
  const storePath = path.join(ROOT, "umbrel-app-store.yml");
  if (!fs.existsSync(storePath)) {
    error("Missing umbrel-app-store.yml at repository root");
    return null;
  }
  const content = fs.readFileSync(storePath, "utf8");
  const id = readTopLevelScalar(content, "id");
  const name = readTopLevelScalar(content, "name");
  if (!id || !/^[a-z-]+$/.test(id)) {
    error(`Invalid store id "${id}" in umbrel-app-store.yml`);
  }
  if (!name) {
    error("Missing store name in umbrel-app-store.yml");
  }
  return id;
}

function hasDockerCompose() {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}

function main() {
  const storeId = validateStoreManifest();
  if (!storeId) process.exit(1);

  const entries = fs.readdirSync(ROOT, { withFileTypes: true });
  const appDirs = entries
    .filter((e) => e.isDirectory() && e.name.startsWith(`${storeId}-`))
    .map((e) => e.name)
    .sort();

  if (appDirs.length === 0) {
    error(`No app directories found matching prefix "${storeId}-"`);
  }

  const seenPorts = new Map();
  const canRunDockerCompose = hasDockerCompose();

  for (const appDir of appDirs) {
    const fullDir = path.join(ROOT, appDir);
    const manifestPath = path.join(fullDir, "umbrel-app.yml");
    const composePath = path.join(fullDir, "docker-compose.yml");
    const gitkeepPath = path.join(fullDir, "data", ".gitkeep");

    if (!fs.existsSync(manifestPath)) {
      error(`${appDir}: missing umbrel-app.yml`);
      continue;
    }
    if (!fs.existsSync(composePath)) {
      error(`${appDir}: missing docker-compose.yml`);
      continue;
    }
    if (!fs.existsSync(gitkeepPath)) {
      error(`${appDir}: missing data/.gitkeep`);
    }

    const manifest = fs.readFileSync(manifestPath, "utf8");
    const compose = fs.readFileSync(composePath, "utf8");

    for (const key of REQUIRED_MANIFEST_KEYS) {
      if (!new RegExp(`^${key}:`, "m").test(manifest)) {
        error(`${appDir}/umbrel-app.yml: missing required key "${key}"`);
      }
    }

    const id = readTopLevelScalar(manifest, "id");
    if (id !== appDir) {
      error(`${appDir}/umbrel-app.yml: id "${id}" does not match directory name "${appDir}"`);
    }

    const category = readTopLevelScalar(manifest, "category");
    if (!VALID_CATEGORIES.has(category)) {
      error(`${appDir}/umbrel-app.yml: invalid category "${category}"`);
    }

    const version = readTopLevelScalar(manifest, "version");
    if (!version || version === "latest") {
      error(`${appDir}/umbrel-app.yml: invalid version "${version}"`);
    }

    const portStr = readTopLevelScalar(manifest, "port");
    const port = Number(portStr);
    if (!Number.isInteger(port) || port < 1024 || port > 65535) {
      error(`${appDir}/umbrel-app.yml: invalid port "${portStr}"`);
    } else if (RESERVED_PORTS.has(port) || (port >= 40000 && port <= 49999)) {
      error(`${appDir}/umbrel-app.yml: port ${port} is in a reserved range`);
    } else if (seenPorts.has(port)) {
      error(`${appDir}/umbrel-app.yml: port ${port} collides with ${seenPorts.get(port)}`);
    } else {
      seenPorts.set(port, appDir);
    }

    if (!/^\s+dataRoot:\s*data\s*$/m.test(manifest)) {
      error(`${appDir}/umbrel-app.yml: missing storage.dataRoot: data`);
    }

    const icon = readTopLevelScalar(manifest, "icon");
    if (icon) {
      const repoAssetMatch = icon.match(
        /^https:\/\/raw\.githubusercontent\.com\/NeoLabs-Systems\/umbrel-app-store\/main\/(.+)$/,
      );
      if (repoAssetMatch) {
        const localAsset = path.join(ROOT, repoAssetMatch[1]);
        if (!fs.existsSync(localAsset)) {
          error(`${appDir}/umbrel-app.yml: icon asset "${repoAssetMatch[1]}" does not exist`);
        }
      }
    }

    // Compose validations
    const expectedAppHost = `${appDir}_server_1`;
    if (!new RegExp(`APP_HOST:\\s*${expectedAppHost}\\b`).test(compose)) {
      error(`${appDir}/docker-compose.yml: expected APP_HOST: ${expectedAppHost}`);
    }
    if (!/APP_PORT:\s*\d+/.test(compose)) {
      error(`${appDir}/docker-compose.yml: missing APP_PORT`);
    }
    if (/^\s+ports:/m.test(compose)) {
      error(`${appDir}/docker-compose.yml: must not publish raw host ports when using app_proxy`);
    }
    if (/^\s+build:/m.test(compose)) {
      error(`${appDir}/docker-compose.yml: must not use build:`);
    }
    if (/privileged:\s*true/i.test(compose)) {
      error(`${appDir}/docker-compose.yml: must not use privileged: true`);
    }
    if (!/\$\{APP_DATA_DIR\}\/data:\/data/.test(compose)) {
      error(`${appDir}/docker-compose.yml: expected \${APP_DATA_DIR}/data:/data bind mount`);
    }

    const imageMatches = [...compose.matchAll(/^\s*image:\s*(\S+)/gm)];
    if (imageMatches.length === 0) {
      error(`${appDir}/docker-compose.yml: no image: defined`);
    }
    for (const m of imageMatches) {
      const img = m[1];
      if (!/:[^@]+@sha256:[0-9a-f]{64}$/.test(img)) {
        error(`${appDir}/docker-compose.yml: image "${img}" must be pinned with <tag>@sha256:<digest>`);
      }
    }

    if (canRunDockerCompose) {
      const overridePath = path.join(os.tmpdir(), `umbrel-app-proxy-override-${process.pid}.yml`);
      fs.writeFileSync(
        overridePath,
        "services:\n  app_proxy:\n    image: ghcr.io/getumbrel/app-proxy:1.0.0\n",
        "utf8",
      );
      try {
        execFileSync("docker", ["compose", "-f", composePath, "-f", overridePath, "config", "-q"], {
          env: {
            ...process.env,
            APP_DATA_DIR: `/tmp/umbrel-validate/${appDir}`,
            DEVICE_DOMAIN_NAME: "umbrel.local",
            APP_PROXY_PORT: String(port),
          },
          stdio: "pipe",
        });
      } catch (e) {
        error(
          `${appDir}/docker-compose.yml: docker compose config failed: ${e.stderr?.toString().trim() || e.message}`,
        );
      } finally {
        fs.rmSync(overridePath, { force: true });
      }
    }

    console.log(`OK: ${appDir} (v${version}, port ${port})`);
  }

  if (errors.length > 0) {
    console.error(`\nValidation failed with ${errors.length} error(s).`);
    process.exit(1);
  }
  console.log(`\nValidated ${appDirs.length} app(s) successfully.`);
}

main();
