/* ediprocessing.org — page enhancements */
(function () {
  "use strict";

  document.addEventListener("DOMContentLoaded", function () {
    wrapTables();
    addCopyButtons();
    renderMermaid();
    renderMath();
    setupTaskLists();
    setupFaqAccordions();
  });

  /* ---------- tables ---------- */
  function wrapTables() {
    document.querySelectorAll(".prose table").forEach(function (table) {
      if (table.parentElement && table.parentElement.classList.contains("table-scroll")) return;
      var wrap = document.createElement("div");
      wrap.className = "table-scroll";
      table.parentNode.insertBefore(wrap, table);
      wrap.appendChild(table);
    });
  }

  /* ---------- copy buttons on code blocks ---------- */
  function addCopyButtons() {
    document.querySelectorAll(".prose pre").forEach(function (pre) {
      if (pre.querySelector(":scope > .copy-btn")) return;
      var code = pre.querySelector("code");
      if (!code) return;
      // Skip mermaid blocks — they will be replaced.
      if (/\blanguage-mermaid\b/.test(code.className)) return;

      var btn = document.createElement("button");
      btn.type = "button";
      btn.className = "copy-btn";
      btn.setAttribute("aria-label", "Copy code to clipboard");
      btn.textContent = "Copy";
      btn.addEventListener("click", function () {
        var text = code.innerText;
        var done = function () {
          btn.textContent = "Copied";
          btn.classList.add("is-copied");
          setTimeout(function () {
            btn.textContent = "Copy";
            btn.classList.remove("is-copied");
          }, 1600);
        };
        if (navigator.clipboard && navigator.clipboard.writeText) {
          navigator.clipboard.writeText(text).then(done).catch(legacy);
        } else {
          legacy();
        }
        function legacy() {
          var ta = document.createElement("textarea");
          ta.value = text;
          ta.setAttribute("readonly", "");
          ta.style.position = "absolute";
          ta.style.left = "-9999px";
          document.body.appendChild(ta);
          ta.select();
          try { document.execCommand("copy"); done(); } catch (e) {}
          document.body.removeChild(ta);
        }
      });
      pre.appendChild(btn);
    });
  }

  /* ---------- mermaid lazy render ---------- */
  function renderMermaid() {
    var blocks = document.querySelectorAll(".prose pre > code.language-mermaid");
    if (!blocks.length) return;

    var divs = [];
    blocks.forEach(function (code) {
      var src = code.textContent;
      var pre = code.parentElement;
      var div = document.createElement("div");
      div.className = "mermaid";
      div.textContent = src;
      pre.parentNode.replaceChild(div, pre);
      divs.push(div);
    });

    loadScript("https://cdn.jsdelivr.net/npm/mermaid@10/dist/mermaid.min.js", function () {
      if (!window.mermaid) return;
      window.mermaid.initialize({
        startOnLoad: false,
        theme: "base",
        themeVariables: {
          primaryColor: "#e0f2fe",
          primaryTextColor: "#0f172a",
          primaryBorderColor: "#0ea5e9",
          lineColor: "#0f766e",
          secondaryColor: "#eef2ff",
          tertiaryColor: "#f1f5f9",
          fontFamily: "ui-sans-serif, system-ui, sans-serif"
        },
        securityLevel: "loose"
      });
      try {
        window.mermaid.run({ nodes: divs });
      } catch (e) { /* silent */ }
    });
  }

  /* ---------- KaTeX lazy render ---------- */
  function renderMath() {
    var root = document.querySelector(".prose");
    if (!root) return;
    var text = root.textContent || "";
    // Detect $$...$$ or single-line $...$ (with non-space neighbors)
    var hasBlock = /\$\$[\s\S]+?\$\$/.test(text);
    var hasInline = /(^|[^\\$])\$[^\s$][^$\n]*[^\s$]\$/.test(text);
    if (!hasBlock && !hasInline) return;

    loadStylesheet("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.css");
    loadScript("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/katex.min.js", function () {
      loadScript("https://cdn.jsdelivr.net/npm/katex@0.16.11/dist/contrib/auto-render.min.js", function () {
        if (window.renderMathInElement) {
          window.renderMathInElement(root, {
            delimiters: [
              { left: "$$", right: "$$", display: true },
              { left: "\\(", right: "\\)", display: false },
              { left: "\\[", right: "\\]", display: true },
              { left: "$",  right: "$",  display: false }
            ],
            throwOnError: false,
            ignoredTags: ["script","noscript","style","textarea","pre","code"]
          });
        }
      });
    });
  }

  /* ---------- task list persistence + line-through ---------- */
  function setupTaskLists() {
    var key = "tasks:" + location.pathname;
    var saved = {};
    try { saved = JSON.parse(localStorage.getItem(key) || "{}"); } catch (e) {}

    var inputs = document.querySelectorAll('.prose input.task-list-item-checkbox, .prose input[type="checkbox"]');
    inputs.forEach(function (input, index) {
      // Free the original disabled attr applied by markdown-it
      input.removeAttribute("disabled");
      input.dataset.idx = index;
      if (saved[index] === true) input.checked = true;
      reflectChecked(input);

      input.addEventListener("change", function () {
        reflectChecked(input);
        try {
          var snap = JSON.parse(localStorage.getItem(key) || "{}");
          snap[input.dataset.idx] = input.checked;
          localStorage.setItem(key, JSON.stringify(snap));
        } catch (e) {}
      });
    });

    function reflectChecked(input) {
      var li = input.closest("li");
      if (!li) return;
      li.classList.toggle("is-checked", input.checked);
    }
  }

  /* ---------- FAQ accordions ---------- */
  function setupFaqAccordions() {
    var prose = document.querySelector(".prose");
    if (!prose) return;
    var headings = prose.querySelectorAll("h2, h3");
    var faqRoots = [];

    headings.forEach(function (h) {
      var txt = h.textContent.trim().toLowerCase();
      if (/^(faq|frequently asked questions?|q&a|questions?)\b/.test(txt)) {
        faqRoots.push(h);
      }
    });

    faqRoots.forEach(function (root) {
      var stopTag = root.tagName; // section ends at next same-level heading
      var qTag = stopTag === "H2" ? "H3" : "H4";

      var section = document.createElement("div");
      section.className = "faq-accordion";

      // Walk subsequent siblings until next same-level heading
      var node = root.nextElementSibling;
      var items = []; // {question: H, body: [els]}
      var current = null;
      while (node && node.tagName !== stopTag) {
        var next = node.nextElementSibling;
        if (node.tagName === qTag) {
          current = { question: node, body: [] };
          items.push(current);
        } else if (current) {
          current.body.push(node);
        }
        node = next;
      }

      if (!items.length) return;

      items.forEach(function (item) {
        var details = document.createElement("details");
        var summary = document.createElement("summary");
        summary.textContent = item.question.textContent.replace(/\s*[¶§#]\s*$/, "").trim();
        details.appendChild(summary);

        var body = document.createElement("div");
        body.className = "faq-body";
        item.body.forEach(function (b) { body.appendChild(b); });
        details.appendChild(body);

        section.appendChild(details);
        // Remove original question heading
        item.question.parentNode.removeChild(item.question);
      });

      root.parentNode.insertBefore(section, root.nextSibling);
    });
  }

  /* ---------- loaders ---------- */
  function loadScript(src, cb) {
    var s = document.createElement("script");
    s.src = src;
    s.async = true;
    s.onload = cb || null;
    document.head.appendChild(s);
  }
  function loadStylesheet(href) {
    var l = document.createElement("link");
    l.rel = "stylesheet";
    l.href = href;
    document.head.appendChild(l);
  }
})();
