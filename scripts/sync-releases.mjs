#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const APPS_CONFIG_PATH = path.join(__dirname, "apps.json");

const REQUIRED_ARCHES = ["amd64", "arm64"];
const MAX_RELEASE_NOTES_LEN = 800;

function parseArgs(argv) {
  const args = { dryRun: false, channel: null, app: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") {
      args.dryRun = true;
    } else if (a === "--channel" && argv[i + 1]) {
      args.channel = argv[++i];
    } else if (a === "--app" && argv[i + 1]) {
      args.app = argv[++i];
    }
  }
  if (args.channel && !["stable", "beta"].includes(args.channel)) {
    throw new Error(`Invalid --channel "${args.channel}" (expected "stable" or "beta")`);
  }
  return args;
}

function githubHeaders() {
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "neolabs-umbrel-app-store-sync",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  const token = process.env.GITHUB_TOKEN || process.env.GH_TOKEN;
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

async function fetchLatestRelease(repo, channel) {
  if (channel === "stable") {
    const res = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, {
      headers: githubHeaders(),
    });
    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`GitHub API ${repo} releases/latest failed: HTTP ${res.status}`);
    }
    return res.json();
  }

  // beta channel: pick newest non-draft release (stable or pre-release)
  const res = await fetch(`https://api.github.com/repos/${repo}/releases?per_page=10`, {
    headers: githubHeaders(),
  });
  if (!res.ok) {
    throw new Error(`GitHub API ${repo} releases failed: HTTP ${res.status}`);
  }
  const releases = await res.json();
  return releases.find((r) => !r.draft) || null;
}

async function resolveMultiArchDigest(image, tag) {
  const match = image.match(/^ghcr\.io\/(.+)$/);
  if (!match) {
    throw new Error(`Unsupported registry in image "${image}" (expected ghcr.io/...)`);
  }
  const repository = match[1].toLowerCase();

  const tokenRes = await fetch(
    `https://ghcr.io/token?scope=repository:${encodeURIComponent(repository)}:pull`,
  );
  if (!tokenRes.ok) {
    throw new Error(`GHCR token request for ${repository} failed: HTTP ${tokenRes.status}`);
  }
  const { token } = await tokenRes.json();

  const manifestRes = await fetch(
    `https://ghcr.io/v2/${repository}/manifests/${encodeURIComponent(tag)}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: [
          "application/vnd.oci.image.index.v1+json",
          "application/vnd.docker.distribution.manifest.list.v2+json",
        ].join(", "),
      },
    },
  );

  if (manifestRes.status === 404) {
    return null;
  }
  if (!manifestRes.ok) {
    throw new Error(`GHCR manifest request for ${image}:${tag} failed: HTTP ${manifestRes.status}`);
  }

  const digest = manifestRes.headers.get("docker-content-digest");
  if (!digest || !/^sha256:[0-9a-f]{64}$/.test(digest)) {
    return null;
  }

  const body = await manifestRes.json();
  const manifests = Array.isArray(body.manifests) ? body.manifests : [];
  const arches = new Set(
    manifests
      .filter((m) => m.platform && m.platform.os === "linux")
      .map((m) => m.platform.architecture),
  );

  const missing = REQUIRED_ARCHES.filter((arch) => !arches.has(arch));
  if (missing.length > 0) {
    console.log(
      `  Skipping ${image}:${tag} — missing architectures: ${missing.join(", ")} (found: ${[...arches].join(", ") || "none"})`,
    );
    return null;
  }

  return digest;
}

function formatReleaseNotes(rawBody, releaseUrl) {
  const cleaned = (rawBody || "")
    .replace(/\r\n/g, "\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, "")
    .replace(/^#{1,6}\s+/gm, "")
    .trim();

  if (!cleaned) {
    return releaseUrl ? `Full release notes: ${releaseUrl}` : "";
  }

  let text = cleaned;
  if (text.length > MAX_RELEASE_NOTES_LEN) {
    text = text.slice(0, MAX_RELEASE_NOTES_LEN).trimEnd() + "...";
    if (releaseUrl) {
      text += `\n\nFull release notes: ${releaseUrl}`;
    }
  }

  // Convert into Umbrel-compatible folded YAML block (>-) preserving paragraph breaks & bullets
  const lines = text.split("\n");
  const yamlLines = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === "") {
      if (yamlLines.length > 0 && yamlLines[yamlLines.length - 1] !== "") {
        yamlLines.push("", "");
      }
      continue;
    }
    if (/^[-*]\s+/.test(line) && yamlLines.length > 0 && yamlLines[yamlLines.length - 1] !== "") {
      yamlLines.push("");
    }
    yamlLines.push(`  ${line}`);
  }
  while (yamlLines.length > 0 && yamlLines[yamlLines.length - 1] === "") {
    yamlLines.pop();
  }
  return yamlLines.length > 0 ? `>-\n${yamlLines.join("\n")}` : '""';
}

function updateManifest(manifestPath, version, formattedNotes) {
  const lines = fs.readFileSync(manifestPath, "utf8").split("\n");
  const out = [];
  let foundVersion = false;
  let foundNotes = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^version:\s*/.test(line)) {
      out.push(`version: "${version}"`);
      foundVersion = true;
      continue;
    }
    if (/^releaseNotes:/.test(line)) {
      foundNotes = true;
      const replacement = formattedNotes.startsWith(">-")
        ? `releaseNotes: ${formattedNotes}`
        : `releaseNotes: ${formattedNotes || '""'}`;
      out.push(...replacement.split("\n"));
      let j = i + 1;
      while (j < lines.length) {
        if (/^  /.test(lines[j])) {
          j++;
        } else if (
          lines[j] === "" &&
          j + 1 < lines.length &&
          (/^  /.test(lines[j + 1]) || lines[j + 1] === "")
        ) {
          j++;
        } else {
          break;
        }
      }
      i = j - 1;
      continue;
    }
    out.push(line);
  }

  if (!foundVersion) {
    throw new Error(`Could not find version field in ${manifestPath}`);
  }
  if (!foundNotes) {
    throw new Error(`Could not find releaseNotes field in ${manifestPath}`);
  }
  return out.join("\n");
}

function updateCompose(composePath, image, version, digest) {
  let content = fs.readFileSync(composePath, "utf8");
  const escapedImage = image.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const imageRe = new RegExp(`^(\\s*image:\\s*)${escapedImage}:[^\\s]+$`, "m");
  if (!imageRe.test(content)) {
    throw new Error(`Could not find image line for ${image} in ${composePath}`);
  }
  const target = `${image}:${version}@${digest}`;
  return content.replace(imageRe, `$1${target}`);
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const apps = JSON.parse(fs.readFileSync(APPS_CONFIG_PATH, "utf8"));
  const updates = [];

  for (const app of apps) {
    if (args.app && app.id !== args.app) continue;

    const channel = args.channel || app.channel || "stable";
    console.log(`Checking ${app.id} (${app.repo}, channel=${channel})...`);

    const release = await fetchLatestRelease(app.repo, channel);
    if (!release) {
      console.log(`  No release found for ${app.repo} on channel ${channel}.`);
      continue;
    }

    const version = release.tag_name.replace(/^v/, "");
    const manifestPath = path.join(ROOT, app.id, "umbrel-app.yml");
    const composePath = path.join(ROOT, app.id, "docker-compose.yml");

    const currentManifest = fs.readFileSync(manifestPath, "utf8");
    const currentCompose = fs.readFileSync(composePath, "utf8");

    const currentVersionMatch = currentManifest.match(/^version:\s*["']?([^"'\n]+)["']?/m);
    const currentVersion = currentVersionMatch ? currentVersionMatch[1].trim() : "";

    const digest = await resolveMultiArchDigest(app.image, version);
    if (!digest) {
      console.log(
        `  Image ${app.image}:${version} is not yet available as a multi-arch index; keeping ${currentVersion}.`,
      );
      continue;
    }

    const targetImageRef = `${app.image}:${version}@${digest}`;
    if (currentVersion === version && currentCompose.includes(targetImageRef)) {
      console.log(`  Already up to date (${version}).`);
      continue;
    }

    const formattedNotes = formatReleaseNotes(release.body, release.html_url);
    const nextManifest = updateManifest(manifestPath, version, formattedNotes);
    const nextCompose = updateCompose(composePath, app.image, version, digest);

    if (args.dryRun) {
      console.log(`  [dry-run] Would update ${app.id}: ${currentVersion} -> ${version} (${digest})`);
    } else {
      fs.writeFileSync(manifestPath, nextManifest, "utf8");
      fs.writeFileSync(composePath, nextCompose, "utf8");
      console.log(`  Updated ${app.id}: ${currentVersion} -> ${version} (${digest})`);
    }
    updates.push({ id: app.id, from: currentVersion, to: version });
  }

  if (updates.length === 0) {
    console.log("\nAll apps are up to date.");
  } else {
    const summary = updates.map((u) => `${u.id} (${u.from} -> ${u.to})`).join(", ");
    console.log(`\nSummary: ${summary}`);
    if (process.env.GITHUB_OUTPUT) {
      fs.appendFileSync(
        process.env.GITHUB_OUTPUT,
        `updated=true\nsummary=${summary}\n`,
        "utf8",
      );
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
