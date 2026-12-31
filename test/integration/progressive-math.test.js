const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const count = 160;
const expression = (i) => "x_{" + i + "}";
const line = (i) => "Sample " + i + " $" + expression(i) + "$ here.";
const rows = (start, length) => Array.from({ length }, (_, i) => line(start + i));

// Boundaries after 32 and 48 expressions fall halfway through a list and a
// table. Neither container can safely grow after its columns have been laid out.
const source = [
  ...rows(0, 30),
  rows(30, 4)
    .map((text) => "- " + text)
    .join("\n"),
  ...rows(34, 12),
  "| Value |\n| --- |\n" +
    rows(46, 4)
      .map((text) => "| " + text + " |")
      .join("\n"),
  ...rows(50, count - 50),
  "## End",
].join("\n\n");

function result({ tex, display }) {
  return {
    kind: "math",
    tex,
    display,
    svg: '<svg width="2ex" height="2ex" viewBox="0 0 6 6"><path d="M0 0L6 6Z"></path></svg>',
  };
}

// A controlled transport still exercises the package parser, core SVG
// validation, the live pane and its render lifetime. It deliberately sends
// late progress after an edit or destruction, ignoring its own abort signal.
function controlledBatches(t, stops = []) {
  const calls = [];
  const gates = stops.map(() => ({
    reached: Promise.withResolvers(),
    release: Promise.withResolvers(),
  }));
  t.after(() => {
    for (const gate of gates) gate.release.resolve();
  });
  const finished = Promise.withResolvers();
  t.mock.method(lumine.tools.math, "renderBatch", async (input, { signal, onProgress }) => {
    const runs = input.map(result);
    calls.push({ signal, progress: typeof onProgress === "function", length: runs.length });
    if (calls.length > 1 || !onProgress) return runs;
    try {
      let offset = 0;
      for (const [index, end] of stops.entries()) {
        await onProgress(runs.slice(offset, end), offset);
        gates[index].reached.resolve(true);
        const error = await gates[index].release.promise;
        if (error) throw error;
        offset = end;
      }
      return runs;
    } finally {
      finished.resolve();
    }
  });
  return {
    calls,
    finished: finished.promise,
    async wait(index, complete) {
      const shown = await Promise.race([gates[index].reached.promise, complete.then(() => false)]);
      assert.ok(shown, "Expected progress through expression " + stops[index]);
    },
    release(index, error) {
      gates[index].release.resolve(error);
    },
  };
}

for (const original of [true, false]) {
  describe("Progressive math with " + (original ? "marked" : "markdown-it"), () => {
    let main, editor, view;

    beforeEach(async (t) => {
      const workspace = lumine.workspace.getElement();
      globalThis.attachToDOM(workspace);
      const style = workspace.style.cssText;
      workspace.style.cssText = "position:fixed;inset:0;width:800px;height:340px";
      t.after(() => {
        workspace.style.cssText = style;
      });
      t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
      main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
      await lumine.packages.activatePackage("language-gfm");
      lumine.config.set("markdown-preview.useOriginalParser", original);
      lumine.config.set("markdown-preview.liveUpdate", false);
      editor = await lumine.workspace.open("progress.md", { opener: "text-editor" });
      await editor.whenGrammarSettled();
      editor.setText(source);
    });

    afterEach(() => {
      document.getSelection().removeAllRanges();
      view?.destroy();
      editor?.destroy();
      view = editor = main = null;
      lumine.config.unset("markdown-preview.useOriginalParser");
      lumine.config.unset("markdown-preview.liveUpdate");
    });

    async function open(state = {}) {
      view = main.createMarkdownPreviewView({ editorId: editor.id, ...state });
      await lumine.workspace.open(view, { split: "right", activatePane: false });
      await view.currentRender.promise;
    }

    it("starts the worker early only after the parser finds math in a large preview", async (t) => {
      const prefix = ("Introductory text. ".repeat(20) + "\n\n").repeat(180);
      const warm = t.mock.method(lumine.tools.math, "warm", async () => {});
      const batch = controlledBatches(t);
      editor.setText(prefix + "`$x$`");
      await open();
      assert.equal(warm.mock.callCount(), 0);
      assert.equal(batch.calls.length, 0);
      await lumine.workspace.paneForItem(view).destroyItem(view);
      editor.setText(prefix + source);
      await open();
      assert.equal(warm.mock.callCount(), 1);
      assert.equal(batch.calls.length, 1);
      assert.ok(warm.mock.calls[0].arguments[0].signal === batch.calls[0].signal);
      assert.equal(view.element.querySelectorAll(".lumine-math").length, count);
    });

    it("keeps the first page, reversed selection and scroll position stable across batches", async (t) => {
      const batch = controlledBatches(t, [16, 32, 48]);
      const complete = open();
      await batch.wait(0, complete);
      const port = view.element;
      assert.equal(batch.calls[0].length, count);
      assert.ok(view.loading && !view.loaded);
      assert.equal(port.getAttribute("aria-busy"), "true");
      assert.equal(port.querySelectorAll(".lumine-math > svg").length, 16);
      assert.ok(!port.querySelector("ul, table, h2"), "Only the ready prefix is mounted");
      await globalThis.waitForFrames(
        () =>
          port.clientWidth > 0 && port.clientHeight > 0 && port.scrollHeight > port.clientHeight,
        { description: "the first typeset batch to have a scrollable viewport" },
      );
      const row = port.querySelectorAll("p")[4];
      const svg = row.querySelector("svg");
      const selection = port.ownerDocument.getSelection();
      selection.setBaseAndExtent(row.firstChild, 6, row.firstChild, 1);
      const selected = selection.toString();
      assert.equal(selected, "ample");
      port.scrollTop = 90;
      const top = port.scrollTop;
      assert.ok(top > 0);
      const bounds = () => {
        const rect = svg.getBoundingClientRect();
        return [rect.left, rect.top, rect.width, rect.height];
      };
      const box = bounds();
      assert.ok(box[2] > 0 && box[3] > 0, "The first formula has a real box");

      function checkReadingPosition() {
        assert.ok(port.querySelectorAll("p")[4] === row, "The original paragraph stays mounted");
        assert.ok(row.querySelector("svg") === svg, "The first page keeps its SVG");
        assert.equal(port.scrollTop, top);
        assert.deepEqual(bounds(), box);
        assert.ok(
          selection.anchorNode === row.firstChild,
          "The selection still starts in the paragraph",
        );
        assert.ok(
          selection.focusNode === row.firstChild,
          "The selection still ends in the paragraph",
        );
        assert.equal(selection.anchorOffset, 6);
        assert.equal(selection.focusOffset, 1);
        assert.equal(selection.toString(), selected);
      }

      batch.release(0);
      await batch.wait(1, complete);
      checkReadingPosition();
      await view.currentRender.opening.pending;
      checkReadingPosition();
      assert.equal(port.querySelectorAll(".lumine-math").length, 30);
      assert.ok(!port.querySelector("ul"), "The incomplete list is withheld");
      batch.release(1);
      await batch.wait(2, complete);
      checkReadingPosition();
      await view.currentRender.opening.pending;
      checkReadingPosition();
      assert.equal(port.querySelectorAll("ul li .lumine-math svg").length, 4);
      assert.ok(!port.querySelector("table"), "The incomplete table is withheld");
      batch.release(2);
      await complete;
      checkReadingPosition();
      await new Promise((resolve) => port.ownerDocument.defaultView.requestAnimationFrame(resolve));
      checkReadingPosition();
      assert.ok(view.loaded && !view.loading && view.currentRender.completed);
      assert.equal(port.hasAttribute("aria-busy"), false);
      assert.equal(port.querySelectorAll("tbody .lumine-math svg").length, 4);
      assert.deepEqual(
        Array.from(port.querySelectorAll(".lumine-math"), (node) => node.dataset.tex),
        Array.from({ length: count }, (_, i) => expression(i)),
      );
    });

    it("preserves equation boxes and paints their paths after distant jumps", async () => {
      const term = "Value $x^2 + y$ follows.";
      const display = "$$\n\\frac{F}{A} \\tag{3}\n$$";
      editor.setText((term + "\n\n" + display + "\n\n").repeat(85));
      await open();
      const port = view.element;
      const all = Array.from(port.querySelectorAll(".lumine-math > svg"));
      assert.equal(all.length, 170);
      assert.ok(port.clientHeight > 0 && port.scrollHeight > 8 * port.clientHeight);
      const frame = () => new Promise(requestAnimationFrame);
      await frame();
      await frame();
      const height = port.scrollHeight;
      const last = all.at(-1);
      const bounds = (svg) => {
        const { left, top, width, height } = svg.getBoundingClientRect();
        return [left, top + port.scrollTop, width, height];
      };
      const reference = [all[0], all[1], all.at(-2), last].map(bounds);
      assert.ok(reference.every((box) => box[2] > 0 && box[3] > 0));
      const style = getComputedStyle(last);
      assert.equal(style.contentVisibility, "auto");
      assert.equal(getComputedStyle(all.at(-2)).contentVisibility, "visible");
      assert.ok(parseFloat(style.overflowClipMargin) > 0, "Allow ink outside the SVG viewport");
      for (const index of [168, 0, 168]) {
        port.scrollTop = index ? height : 0;
        const inline = all[index];
        const block = all[index + 1];
        await globalThis.waitForFrames(
          () =>
            [inline, block].every((svg) =>
              svg.querySelector("path")?.checkVisibility({ contentVisibilityAuto: true }),
            ),
          { description: "visible equation paths at pair " + index },
        );
        const viewport = port.getBoundingClientRect();
        for (const svg of [inline, block]) {
          const box = svg.getBoundingClientRect();
          assert.ok(box.bottom > viewport.top && box.top < viewport.bottom);
        }
        assert.equal(port.scrollHeight, height);
        assert.deepEqual([all[0], all[1], all.at(-2), last].map(bounds), reference);
      }
      // Compare against a fully laid out document, not another skipped box.
      for (const svg of all) svg.style.contentVisibility = "visible";
      await frame();
      assert.equal(port.scrollHeight, height);
      assert.deepEqual([all[0], all[1], all.at(-2), last].map(bounds), reference);
      // Standalone HTML and PDF must not depend on a scrollable preview pane.
      const saved = new DOMParser().parseFromString(
        await view.buildStandaloneDocument(),
        "text/html",
      );
      assert.equal(saved.querySelectorAll(".lumine-math > svg").length, 170);
      assert.ok(!saved.querySelector(".markdown-preview-pane"));
    });

    it("keeps a short first line in place and catches up after a hidden batch", async (t) => {
      const batch = controlledBatches(t, [1, 16, 32]);
      const complete = open();
      await batch.wait(0, complete);
      const port = view.element;
      const svg = port.querySelector("svg");
      const box = () => {
        const { left, top, width, height } = svg.getBoundingClientRect();
        return [left, top, width, height, port.clientWidth];
      };
      const start = box();
      assert.ok(start[2] > 0 && start[4] > 0 && port.scrollHeight === port.clientHeight);
      const pane = lumine.workspace.paneForItem(view);
      const other = editor.copy();
      t.after(() => other.destroy());
      pane.addItem(other);
      pane.activateItem(other);
      assert.ok(view.isPaneInactive());
      batch.release(0);
      await batch.wait(1, complete);
      assert.equal(port.querySelectorAll(".lumine-math").length, 1);
      pane.activateItem(view);
      batch.release(1);
      await batch.wait(2, complete);
      assert.equal(port.querySelectorAll(".lumine-math").length, 30);
      assert.ok(port.scrollHeight > port.clientHeight);
      assert.deepEqual(box(), start);
      batch.release(2);
      await complete;
      assert.deepEqual(box(), start);
      assert.equal(port.querySelectorAll(".lumine-math").length, count);
    });

    async function holdPublication(t) {
      const batch = controlledBatches(t, [80, 110, 140]);
      const complete = open();
      await batch.wait(0, complete);
      const port = view.element;
      await view.currentRender.opening.pending;
      assert.ok(port.scrollHeight > 3 * port.clientHeight + 90);
      port.scrollTop = 90;
      const scheduler = globalThis.scheduler;
      const post = scheduler.postTask.bind(scheduler);
      const gate = Promise.withResolvers();
      t.after(() => gate.resolve());
      let waits = 0;
      t.mock.method(scheduler, "postTask", (task, options) => {
        if (options?.signal !== batch.calls[0].signal || !options.delay) return post(task, options);
        waits++;
        // Replay even after cancellation to check ownership at execution time.
        return gate.promise.then(task);
      });

      batch.release(0);
      await batch.wait(1, complete);
      batch.release(1);
      await batch.wait(2, complete);
      assert.equal(waits, 1, "Only one task should wait while conversion continues");
      assert.equal(port.querySelectorAll(".lumine-math").length, 80);
      const publication = view.currentRender.opening.pending;
      assert.ok(publication);
      return { port, batch, complete, publication, resume: gate.resolve, waits: () => waits };
    }

    it("converts ahead during motion and catches up near the temporary end", async (t) => {
      const { port, batch, complete, publication, resume, waits } = await holdPublication(t);
      port.scrollTop = port.scrollHeight;
      const top = port.scrollTop;
      batch.release(2);
      await batch.finished;
      assert.ok(view.loading && !view.loaded, "The final pass waits for earlier blocks");
      resume();
      await publication;
      await complete;
      assert.equal(waits(), 1);
      assert.equal(port.scrollTop, top);
      assert.equal(port.querySelector("h2").textContent, "End");
      assert.deepEqual(
        Array.from(port.querySelectorAll(".lumine-math"), (node) => node.dataset.tex),
        Array.from({ length: count }, (_, i) => expression(i)),
      );
    });

    it("restores queued blocks to the fragment when a tab becomes hidden", async (t) => {
      const { port, batch, complete, publication, resume } = await holdPublication(t);
      const pane = lumine.workspace.paneForItem(view);
      const other = editor.copy();
      t.after(() => other.destroy());
      pane.addItem(other);
      pane.activateItem(other);
      assert.ok(view.isPaneInactive());
      resume();
      await publication;
      assert.equal(port.querySelectorAll(".lumine-math").length, 80);
      batch.release(2);
      await complete;
      pane.activateItem(view);
      assert.deepEqual(
        Array.from(port.querySelectorAll(".lumine-math"), (node) => node.dataset.tex),
        Array.from({ length: count }, (_, i) => expression(i)),
      );
    });

    it("discards queued publication after a replacement", async (t) => {
      const { port, batch, complete, publication, resume } = await holdPublication(t);
      batch.release(2);
      await batch.finished;
      editor.setText("# Replacement");
      await view.renderMarkdown();
      assert.ok(batch.calls[0].signal.aborted);
      resume();
      await publication;
      await complete;
      assert.equal(port.textContent.trim(), "Replacement");
      assert.equal(port.hasAttribute("aria-busy"), false);
    });

    it("reverts mounted and queued equations together after a late failure", async (t) => {
      const { port, batch, complete, resume } = await holdPublication(t);
      batch.release(2, Object.assign(new RangeError("limit"), { code: "ERR_MATH_OUTPUT_LIMIT" }));
      await batch.finished;
      resume();
      await complete;
      assert.ok(!port.querySelector(".lumine-math"));
      assert.deepEqual(
        port.textContent.match(/\$x_\{\d+\}\$/g),
        Array.from({ length: count }, (_, i) => "$" + expression(i) + "$"),
      );
    });

    for (const action of ["edit", "destroy"]) {
      it("rejects late batches after " + action, async (t) => {
        const batch = controlledBatches(t, [16, 32]);
        const complete = open();
        await batch.wait(0, complete);
        const port = view.element;
        assert.ok(port.querySelector(".lumine-math svg"), "An actual batch was published");
        if (action === "destroy") view.destroy();
        else {
          editor.setText("# Replacement\n\n$new$");
          await view.renderMarkdown();
        }
        assert.ok(batch.calls[0].signal.aborted);
        batch.release(0);
        batch.release(1);
        await batch.finished;
        await complete;
        await globalThis.flushMicrotasks(3);
        assert.equal(port.hasAttribute("aria-busy"), false);
        assert.ok(!port.textContent.includes("Sample"), "The retired opening cannot be appended");
        if (action === "destroy") assert.ok(!port.isConnected);
        else {
          assert.equal(port.querySelector("h1").textContent, "Replacement");
          assert.equal(port.querySelectorAll(".lumine-math").length, 1);
          assert.equal(port.querySelector(".lumine-math").dataset.tex, "new");
        }
      });
    }

    it("falls back to every literal exactly once when a later batch exceeds the limit", async (t) => {
      const batch = controlledBatches(t, [16]);
      const complete = open();
      await batch.wait(0, complete);
      const port = view.element;
      assert.ok(port.querySelector("svg"), "The worker already supplied the first page");
      batch.release(0, Object.assign(new RangeError("limit"), { code: "ERR_MATH_OUTPUT_LIMIT" }));
      await complete;
      assert.equal(port.hasAttribute("aria-busy"), false);
      assert.ok(!port.querySelector(".lumine-math, svg"));
      assert.deepEqual(
        port.textContent.match(/\$x_\{\d+\}\$/g),
        Array.from({ length: count }, (_, i) => "$" + expression(i) + "$"),
      );
      assert.equal(port.querySelector("h2").textContent, "End");
    });

    it("restores a saved offset and keeps refreshes and exports atomic", async (t) => {
      const batch = controlledBatches(t);
      await open({ scrollTop: 140 });
      const port = view.element;
      assert.equal(port.scrollTop, 140);
      editor.getBuffer().insert([0, 0], "Changed ");
      await view.renderMarkdown();
      assert.ok(port.firstElementChild.textContent.startsWith("Changed "));
      assert.equal(port.scrollTop, 140);
      const html = await view.buildStandaloneDocument();
      const saved = new DOMParser().parseFromString(html, "text/html");
      assert.equal(saved.querySelectorAll(".lumine-math > svg").length, count);
      assert.ok(!saved.querySelector("[aria-busy=true]"));
      assert.ok(batch.calls.length >= 3, "The test covers opening, refresh and export");
      assert.ok(
        batch.calls.every((call) => !call.progress),
        "None may publish partial results",
      );
    });
  });
}
