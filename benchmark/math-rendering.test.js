// From lumine/ run node script/test-renderer.js ../markdown-preview/benchmark/math-rendering.test.js
// The control uses the same source and parser with equation rendering disabled.
// Set LUMINE_MATH_CYCLES=20 to collect 20 samples per edit type.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { realpathSync } = require("node:fs");
const path = require("node:path");

const sections = 96;
const cycles = Number(process.env.LUMINE_MATH_CYCLES ?? 5);
const firstLine = "Case 0: $a^2$.";
const frame = () => new Promise(requestAnimationFrame);
const round = (n) => Math.round(n * 100) / 100;

function documentSource() {
  // The heading can be read before the first equation is ready.
  const paragraphs = ["# Calculations", firstLine];
  for (let section = 0; section < sections; section++) {
    paragraphs.push(`## Verification ${section + 1}`);
    // Repeat the inline expressions halfway through the document. Each
    // display equation has its own explicit tag and no implicit numbering.
    for (let row = section ? 0 : 1; row < 9; row++) {
      const index = (section % (sections / 2)) * 9 + row;
      paragraphs.push(`The coefficient $x_{${index}} + y^2$ applies to this combination.`);
    }
    paragraphs.push(`$$\n\\frac{F_{${section}}}{A} \\tag{${section + 1}}\n$$`);
  }
  return paragraphs.join("\n\n");
}

function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const percentile = (q) => round(sorted[Math.ceil(sorted.length * q) - 1]);
  return { median: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}

async function cadence() {
  let last = await frame();
  const gaps = [];
  for (let i = 0; i < 24; i++) {
    const now = await frame();
    gaps.push(now - last);
    last = now;
  }
  return stats(gaps).median;
}

// Intersection timestamps include the browser's layout of a visible block.
// Reobserve just two landmarks after appends, without forcing a layout in
// the mutation callback or sampling geometry on every animation frame.
function observeOpening(root, math, start) {
  const lead = {};
  const equation = {};
  let maxDriftPx = 0;
  function record(entries) {
    for (const { target, time, boundingClientRect, intersectionRect } of entries) {
      if (!intersectionRect.width || !intersectionRect.height) continue;
      const landmark = target.localName === "h1" ? lead : equation;
      landmark.ms ??= time - start;
      landmark.top ??= boundingClientRect.top;
      maxDriftPx = Math.max(maxDriftPx, Math.abs(boundingClientRect.top - landmark.top));
    }
  }
  const visible = new IntersectionObserver(record, { root });
  const changes = new MutationObserver(sample);
  function sample() {
    record(visible.takeRecords());
    visible.disconnect();
    const heading = root.firstElementChild;
    if (heading?.localName !== "h1") return;
    visible.observe(heading);
    const paragraph = heading.nextElementSibling;
    if (!math || !paragraph) return;
    const svg = paragraph.querySelector(".lumine-math-inline > svg");
    if (svg?.querySelector("path[d]")) visible.observe(svg);
    else changes.observe(paragraph, { childList: true, subtree: true });
  }
  changes.observe(root, { childList: true });
  sample();
  return {
    dispose() {
      changes.disconnect();
      visible.disconnect();
    },
    result() {
      record(visible.takeRecords());
      // Include the settled boxes even if the last append did not resize
      // the observed blocks or the observer callback is still queued.
      function check(landmark, element) {
        assert.ok(landmark.ms != null, "The opening landmark should enter the viewport");
        const { top } = element.getBoundingClientRect();
        maxDriftPx = Math.max(maxDriftPx, Math.abs(top - landmark.top));
      }
      check(lead, root.firstElementChild);
      if (math) check(equation, root.querySelector(".lumine-math-inline > svg"));
      assert.ok(maxDriftPx < 1, `Opening content moved by ${maxDriftPx}px during append`);
      return {
        firstReadableMs: round(lead.ms),
        firstEquationMs: math ? round(equation.ms) : null,
        maxDriftPx: round(maxDriftPx),
      };
    },
  };
}

async function measure(operation, interval) {
  let previous = await frame();
  let worstGap = 0;
  let missed = 0;
  function tick(now) {
    const gap = now - previous;
    worstGap = Math.max(worstGap, gap);
    missed += Math.max(0, Math.round(gap / interval) - 1);
    previous = now;
    pending = requestAnimationFrame(tick);
  }
  let pending = requestAnimationFrame(tick);
  try {
    const start = performance.now();
    await operation(start);
    const publishedMs = performance.now() - start;
    await frame();
    const firstFrameMs = performance.now() - start;
    await frame();
    return { publishedMs, firstFrameMs, worstGapMs: worstGap, missed };
  } finally {
    cancelAnimationFrame(pending);
  }
}

for (const original of [true, false]) {
  const parser = original ? "marked" : "markdown-it";
  for (const math of [true, false]) {
    test(`${parser} preview with math ${math ? "on" : "off"}`, { timeout: 240000 }, async (t) => {
      assert.ok(Number.isInteger(cycles) && cycles > 0, "LUMINE_MATH_CYCLES must be positive");
      const workspace = lumine.workspace.getElement();
      const style = workspace.style.cssText;
      let editor, view;
      t.after(() => {
        view?.destroy();
        editor?.destroy();
        workspace.style.cssText = style;
      });
      workspace.style.cssText = "position:fixed;inset:0;width:990px;height:660px";
      globalThis.attachToDOM(workspace);
      t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
      const pack = await lumine.packages.activatePackage("markdown-preview");
      assert.equal(realpathSync(pack.path), realpathSync(path.resolve(__dirname, "..")));
      await (
        await lumine.packages.activatePackage("language-gfm")
      ).resourceLoadPromise;
      lumine.config.set("markdown-preview.useOriginalParser", original);
      lumine.config.set("markdown-preview.renderMath", math);
      lumine.config.set("markdown-preview.useGitHubStyle", true);
      editor = await lumine.workspace.open();
      editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
      editor.setText(documentSource());
      await editor.whenGrammarSettled();
      const buffer = editor.getBuffer();
      const interval = await cadence();
      assert.ok(interval > 0, "The benchmark requires browser frames");

      let progress;
      const opening = await measure(async (start) => {
        view = pack.mainModule.createMarkdownPreviewView({ editorId: editor.id });
        progress = observeOpening(view.element, math, start);
        t.after(() => progress.dispose());
        await lumine.workspace.open(view, { split: "right", activatePane: false });
        await view.currentRender.promise;
      }, interval);
      const root = view.element;
      assert.ok(root.isConnected && root.checkVisibility(), "Preview should be visible");
      assert.ok(root.clientWidth > 0 && root.clientHeight > 0, "Preview needs a viewport");
      const milestones = progress.result();
      progress.dispose();

      // Geometry, content checks and SVG inspection stay outside the timing.
      function check(number, letter) {
        assert.ok(view.currentRender.completed, "The latest render should be complete");
        assert.ok(!root.querySelector("[data-mjx-error]"), "Unexpected TeX error");
        assert.equal(root.querySelectorAll(".lumine-math").length, math ? sections * 10 : 0);
        const paragraph = root.querySelector("p");
        const prefix = `Case ${number}: `;
        if (!math) {
          assert.equal(paragraph.textContent, prefix + `$${letter}^2$.`);
          return;
        }
        assert.equal(paragraph.firstChild.data, prefix);
        const equation = paragraph.querySelector(".lumine-math-inline");
        assert.equal(equation.dataset.tex, letter + "^2");
        const glyph = equation.querySelector("svg path[d]")?.getAttribute("d");
        assert.ok(glyph, "The edited equation should contain visible glyphs");
        const displays = root.querySelectorAll(".lumine-math-display");
        assert.equal(displays.length, sections);
        assert.ok(displays[0].dataset.tex.includes("\\tag{1}"));
        assert.ok(displays[sections - 1].querySelector("svg path[d]"));
        return glyph;
      }

      const samples = { prose: [], expression: [], undo: [], redo: [] };
      async function change(name, edit, number, letter) {
        samples[name].push(
          await measure(async () => {
            edit();
            // Request the actual live preview immediately, excluding the typing debounce.
            await view.renderMarkdown();
          }, interval),
        );
        return check(number, letter);
      }
      function replace(character, replacement) {
        const column = firstLine.lastIndexOf(character);
        // The editable paragraph follows the heading and a blank line.
        return () =>
          buffer.setTextInRange(
            [
              [2, column],
              [2, column + 1],
            ],
            replacement,
          );
      }

      let glyph = check(0, "a");
      for (let i = 1; i <= cycles; i++) {
        const number = i % 10;
        const old = String.fromCharCode(97 + ((i - 1) % 26));
        const next = String.fromCharCode(97 + (i % 26));
        assert.equal(await change("prose", replace("0", String(number)), number, old), glyph);
        const edited = await change("expression", replace("a", next), number, next);
        if (math) assert.notEqual(edited, glyph);
        assert.equal(await change("undo", () => buffer.undo(), number, old), glyph);
        assert.equal(await change("redo", () => buffer.redo(), number, next), edited);
        glyph = edited;
      }

      const report = {
        parser,
        math,
        cycles,
        expressions: sections * 10,
        electron: process.versions.electron,
        focused: document.hasFocus(),
        themes: lumine.themes.getActiveThemes().map((theme) => theme.name),
        softWrap: editor.isSoftWrapped(),
        viewport: [root.clientWidth, root.clientHeight],
        cadenceMs: interval,
        opening: {
          ...milestones,
          ...Object.fromEntries(Object.entries(opening).map(([key, n]) => [key, round(n)])),
        },
      };
      for (const [name, series] of Object.entries(samples)) {
        report[name] = Object.fromEntries(
          Object.keys(opening).map((key) => [key, stats(series.map((sample) => sample[key]))]),
        );
      }
      console.log("MARKDOWN_MATH", JSON.stringify(report));
    });
  }
}
