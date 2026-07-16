const fs = require("fs");

function stripMd(text) {
  return text
    .replace(/`([^`]+)`/g, "$1")            // inline code
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1") // links -> label
    .replace(/[*_~]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function readMarkdownMeta(inputPath) {
  let raw = "";
  try { raw = fs.readFileSync(inputPath, "utf-8"); } catch { return {}; }

  // Strip a YAML front-matter block if present
  raw = raw.replace(/^---[\s\S]*?---\s*/m, "");

  const lines = raw.split(/\r?\n/);
  let h1 = "";
  let leadParts = [];
  let inCode = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^```/.test(line)) { inCode = !inCode; continue; }
    if (inCode) continue;
    if (!h1) {
      const m = line.match(/^#\s+(.+)$/);
      if (m) { h1 = stripMd(m[1]); }
      continue;
    }
    // After H1: skip blanks and any subsequent headings (H2/H3/H4)
    // until we find prose; once we start collecting, stop at next heading or blank.
    if (line.trim() === "") {
      if (leadParts.length) break;
      continue;
    }
    if (/^#+\s/.test(line)) {
      if (leadParts.length) break;
      continue;
    }
    // Also skip list items / fenced quotes as lead — prefer the first true paragraph
    if (/^([->*+]|\d+\.)\s/.test(line)) {
      if (leadParts.length) break;
      continue;
    }
    leadParts.push(stripMd(line));
  }

  let description = leadParts.join(" ").trim();
  if (description.length > 160) {
    description = description.slice(0, 157).replace(/\s+\S*$/, "") + "…";
  }
  return { h1, description };
}

module.exports = {
  layout: "page.njk",
  tags: ["content"],
  eleventyComputed: {
    permalink: (data) => {
      const stem = data.page.filePathStem || "";
      const trimmed = stem.replace(/^\/content/, "").replace(/\/index$/, "");
      const clean = trimmed === "" ? "/" : trimmed + "/";
      return clean + "index.html";
    },
    title: (data) => {
      if (data.title) return data.title;
      const { h1 } = readMarkdownMeta(data.page.inputPath);
      return h1 || "";
    },
    description: (data) => {
      if (data.description) return data.description;
      const { description } = readMarkdownMeta(data.page.inputPath);
      return description || "";
    },
    lastModified: (data) => {
      try {
        const st = fs.statSync(data.page.inputPath);
        return st.mtime.toISOString();
      } catch {
        return new Date().toISOString();
      }
    },
  },
};
