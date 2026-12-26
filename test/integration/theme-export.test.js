const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const MarkdownPreviewView = require("../../lib/markdown-preview-view");

describe("Markdown export theme snapshots", () => {
  let preview;
  let host;

  beforeEach(() => {
    preview = Object.create(MarkdownPreviewView.prototype);
    preview.element = document.createElement("div");
    preview.element.className = "markdown-preview";
    host = document.createElement("div");
    host.appendChild(preview.element);
    window.attachToDOM(host);
  });

  afterEach(() => host.remove());

  it("reads scoped editor styles in cascade order without installing a live collector", (t) => {
    const first = "lumine-text-editor { color: rgb(10,20,30); }";
    const last = "lumine-text-editor { color: rgb(20,30,40); }";
    const unrelated = "lumine-workspace { color: red; }";
    const styles = [
      lumine.styles.addStyleSheet(last, { context: "lumine-text-editor", priority: 2 }),
      lumine.styles.addStyleSheet(unrelated, { context: "lumine-workspace", priority: 1 }),
      lumine.styles.addStyleSheet(first, { context: "lumine-text-editor", priority: 0 }),
    ];
    const observe = t.mock.method(lumine.styles, "observeStyleElements");
    const collectorCount = document.querySelectorAll("lumine-styles").length;
    try {
      for (let i = 0; i < 3; i++) {
        const snapshot = preview.getTextEditorStyles();
        assert.ok(snapshot.includes(first));
        assert.ok(snapshot.includes(last));
        assert.ok(snapshot.indexOf(first) < snapshot.indexOf(last));
        assert.ok(!snapshot.includes(unrelated));
        assert.equal(document.querySelectorAll("lumine-styles").length, collectorCount);
      }
      assert.equal(observe.mock.callCount(), 0);
    } finally {
      for (const style of styles) style.dispose();
    }
  });

  it("preserves transitive relative colors, quoted font families, percentages and em spacing", async (t) => {
    host.style.cssText =
      'font-size:20px; line-height:1.6; --export-base:rgb(10,20,30); --export-mix:color-mix(in srgb,var(--export-base) 60%,white); --export-relative:rgb(from var(--export-mix) r g b / 50%); --export-family:"Uninstalled; Family",monospace; --export-font:var(--export-family); --export-scale:125%; --export-width:40%; --export-space:1.5em;';
    const css =
      ".markdown-preview { width:400px; margin:0; padding:0; font-size:1.2em; font-family:var(--export-font); } .markdown-preview .export-probe { color:var(--export-relative); font-size:var(--export-scale); width:var(--export-width); margin-left:var(--export-space); } .markdown-preview .small-probe { font-size:14px; } .markdown-preview .rem-probe { font-size:1rem; }";
    const stylesheet = lumine.styles.addStyleSheet(css, { priority: 2 });
    preview.element.innerHTML =
      '<p class="export-probe">Exported content</p><p class="small-probe">Small text</p><p class="rem-probe">Root-scaled text</p>';
    preview.loading = false;
    preview.getHTML = async () => preview.element.innerHTML;
    t.mock.method(preview, "getMarkdownPreviewCSS", () => css);
    const iframe = document.createElement("iframe");
    try {
      const exported = await preview.buildStandaloneDocument();
      assert.ok(exported.includes('--export-font: "Uninstalled; Family",monospace;'));
      assert.ok(exported.includes("--export-scale: 125%;"));
      await new Promise((resolve) => {
        iframe.onload = resolve;
        iframe.srcdoc = exported;
        document.body.appendChild(iframe);
      });
      const source = getComputedStyle(preview.element.querySelector(".export-probe"));
      const target = iframe.contentWindow.getComputedStyle(
        iframe.contentDocument.querySelector(".export-probe"),
      );
      for (const property of [
        "color",
        "fontFamily",
        "fontSize",
        "width",
        "marginLeft",
        "lineHeight",
      ]) {
        assert.equal(target[property], source[property], property);
      }
      for (const selector of [".small-probe", ".rem-probe"]) {
        const source = getComputedStyle(preview.element.querySelector(selector));
        const target = iframe.contentWindow.getComputedStyle(
          iframe.contentDocument.querySelector(selector),
        );
        assert.equal(target.fontSize, source.fontSize, selector);
        assert.equal(target.lineHeight, source.lineHeight, selector);
      }
    } finally {
      iframe.remove();
      stylesheet.dispose();
    }
  });
});
