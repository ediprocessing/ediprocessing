const syntaxHighlight = require("@11ty/eleventy-plugin-syntaxhighlight");
const eleventyNavigation = require("@11ty/eleventy-navigation");
const markdownIt = require("markdown-it");
const markdownItAnchor = require("markdown-it-anchor");
const markdownItAttrs = require("markdown-it-attrs");
const markdownItTaskLists = require("markdown-it-task-lists");
const markdownItFootnote = require("markdown-it-footnote");

module.exports = function (eleventyConfig) {
  eleventyConfig.addPlugin(syntaxHighlight);
  eleventyConfig.addPlugin(eleventyNavigation);

  eleventyConfig.addPassthroughCopy({ "assets": "assets" });
  eleventyConfig.addPassthroughCopy({ "static": "/" });

  const md = markdownIt({
    html: true,
    linkify: true,
    typographer: true,
  })
    .use(markdownItAnchor, {
      permalink: markdownItAnchor.permalink.headerLink({
        safariReaderFix: true,
      }),
      level: [2, 3, 4],
      slugify: (s) =>
        String(s)
          .trim()
          .toLowerCase()
          .replace(/[^\w\s-]/g, "")
          .replace(/\s+/g, "-"),
    })
    .use(markdownItAttrs)
    .use(markdownItTaskLists, { enabled: true, label: true, lineNumber: false })
    .use(markdownItFootnote);

  // Wrap every rendered table in a horizontally-scrollable container so wide tables
  // never push the page sideways on narrow (mobile) viewports.
  md.renderer.rules.table_open = () => '<div class="table-scroll">\n<table>\n';
  md.renderer.rules.table_close = () => '</table>\n</div>\n';

  eleventyConfig.setLibrary("md", md);

  // ---- Filters ----
  eleventyConfig.addFilter("readableTitle", (slug) => {
    if (!slug) return "";
    let s = String(slug).replace(/-/g, " ");
    // Pre-split fused tokens like "x12code" -> "x12 code"
    s = s.replace(/\bx12code\b/gi, "x12 code");
    // Title-case each word
    s = s.replace(/\b([a-z])/g, (m) => m.toUpperCase());
    // Domain acronyms / capitalizations
    const acronyms = [
      "X12","EDI","ICD","CPT","HCPCS","OCR","SFTP","HIPAA","QA","API",
      "ISA","GS","SE","ST","CLM","CLP","SVC","SV1","CAS","HI","DTP","PER","NM1","REF","HL","SBR","PAT","DMG","BK","BF",
      "NCCI","LCD","NCD","HHS","CMS","HTTP","HTTPS","AS2","TLS","DME","DMEPOS","NPI","ERA","CARC","RARC","PHI",
      "CMS","CFR","SHA","SQL","UB","ID","IDS","UI","UX","CI","CD","I/O","IO","NACHA","NPM","PDF","SIEM",
      "CM","PCS","PII","RCM","MAC","MACS","MCO","MCOS","XML","JSON","YAML","UTF","RBAC"
    ];
    acronyms.forEach((a) => {
      const re = new RegExp("\\b" + a + "\\b", "gi");
      s = s.replace(re, a);
    });
    // Brand casing
    s = s.replace(/\bPydantic\b/gi, "Pydantic").replace(/\bAsyncio\b/gi, "Asyncio").replace(/\bTesseract\b/gi, "Tesseract");
    // "837p" / "835p" / "5010" tokens — uppercase trailing letter
    s = s.replace(/\b(\d+)([a-z])\b/g, (_, n, l) => n + l.toUpperCase());
    // "Icd 10" -> "ICD-10"
    s = s.replace(/\bICD\s+10\b/g, "ICD-10");
    return s;
  });

  eleventyConfig.addFilter("crumbs", (url) => {
    if (!url || url === "/") return [];
    const parts = url.split("/").filter(Boolean);
    const crumbs = [];
    let acc = "";
    for (const p of parts) {
      acc += "/" + p;
      crumbs.push({ slug: p, href: acc + "/" });
    }
    return crumbs;
  });

  eleventyConfig.addFilter("dateIso", (d) =>
    (d instanceof Date ? d : new Date()).toISOString()
  );

  eleventyConfig.addFilter("year", () => new Date().getFullYear());

  // Rewrite root-relative anchor links (nav, footer, breadcrumbs, related blocks,
  // homepage cards) to absolute canonical www URLs in the built HTML. Asset
  // references (stylesheets, scripts, images) stay root-relative so the build
  // remains portable across hosts.
  const SITE_ORIGIN = "https://www.ediprocessing.org";
  eleventyConfig.addTransform("absoluteAnchors", function (content) {
    const out = this.page && this.page.outputPath;
    if (out && out.endsWith(".html")) {
      return content.replace(/(<a\b[^>]*?\bhref=")\/(?!\/)/g, `$1${SITE_ORIGIN}/`);
    }
    return content;
  });

  return {
    dir: {
      input: ".",
      includes: "_includes",
      layouts: "_includes/layouts",
      data: "_data",
      output: "_site",
    },
    templateFormats: ["md", "njk", "html"],
    markdownTemplateEngine: "njk",
    htmlTemplateEngine: "njk",
    pathPrefix: "/",
  };
};
