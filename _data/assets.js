// Content-hash first-party CSS/JS so deploys bust stale service-worker / browser caches.
// Exposes `assets['/assets/css/site.css']` -> 10-char sha1 of the file's content
// (including any @import-ed partials). Append as `?v=` in templates.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.join(__dirname, "..");
const ASSET_DIRS = ["assets/css", "assets/js"];

function walk(dir) {
  const out = [];
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(full));
    else if (/\.(css|js)$/i.test(e.name)) out.push(full);
  }
  return out;
}

// Return combined content of a CSS file plus any (recursively) @import-ed local partials.
function readWithImports(file, seen = new Set()) {
  const abs = path.resolve(file);
  if (seen.has(abs)) return "";
  seen.add(abs);
  let content;
  try {
    content = fs.readFileSync(abs, "utf8");
  } catch {
    return "";
  }
  if (!/\.css$/i.test(abs)) return content;
  const importRe = /@import\s+(?:url\()?\s*["']?([^"')]+)["']?\s*\)?[^;]*;/g;
  let combined = content;
  let m;
  while ((m = importRe.exec(content)) !== null) {
    const spec = m[1].trim();
    if (/^(https?:)?\/\//i.test(spec) || spec.startsWith("data:")) continue; // remote — leave alone
    const resolved = path.resolve(path.dirname(abs), spec);
    combined += "\n" + readWithImports(resolved, seen);
  }
  return combined;
}

function hash(content) {
  return crypto.createHash("sha1").update(content).digest("hex").slice(0, 10);
}

const map = {};
for (const rel of ASSET_DIRS) {
  const dir = path.join(ROOT, rel);
  for (const file of walk(dir)) {
    const urlPath = "/" + path.relative(ROOT, file).split(path.sep).join("/");
    map[urlPath] = hash(readWithImports(file));
  }
}

module.exports = map;
