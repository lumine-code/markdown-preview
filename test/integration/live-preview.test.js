const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { TextEditor } = require("lumine");

describe("live Markdown preview", () => {
  let editor, view, renderer, main;
  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("language-text");
    main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
    renderer = require("../../lib/renderer");
    lumine.config.set("markdown-preview.liveUpdate", false);
    editor = await lumine.workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("text.plain"));
    editor.setText("# Accepted\n\n[Local file](relative.md)");
    view = main.createMarkdownPreviewView({ editorId: editor.id });
    await lumine.workspace.open(view, { split: "right", activatePane: false });
    await view.currentRender.promise;
  });

  afterEach(() => {
    view.destroy();
    if (!editor.isDestroyed()) editor.destroy();
  });

  for (const original of [true, false]) {
    it(`reveals nested anchors and preserves user disclosure state with ${original ? "marked" : "markdown-it"}`, async () => {
      lumine.config.set("markdown-preview.useOriginalParser", original);
      const markdown = [
        "[Inside](#section-anchor)",
        "",
        "<details><summary>Outside</summary>",
        '<details><summary>Inside</summary><div id="section-anchor">Target</div></details>',
        "</details>",
      ].join("\n");
      editor.setText(markdown);
      await view.renderMarkdown();
      const state = () => [...view.element.querySelectorAll("details")].map((node) => node.open);
      assert.deepEqual(state(), [false, false]);
      view.element.querySelector("a").click();
      assert.deepEqual(state(), [true, true]);
      editor.getBuffer().append("\n\nAn unrelated edit.");
      await view.renderMarkdown();
      assert.deepEqual(state(), [true, true]);
      view.element.querySelector("details").open = false;
      editor.setText(markdown.replace("<details>", "<details open>"));
      await view.renderMarkdown();
      assert.deepEqual(state(), [true, true]);
      editor.setText(markdown.replace("Inside</summary>", "Another</summary>"));
      await view.renderMarkdown();
      assert.deepEqual(state(), [false, false]);
    });
  }

  it("does not parse an already rendered revision again when live updates settle", async (t) => {
    lumine.config.set("markdown-preview.liveUpdate", true);
    const parse = t.mock.method(renderer, "toDOMFragment");
    editor.setText("# New\n\n" + "An ordinary paragraph.\n\n".repeat(3000));
    await view.renderMarkdown();
    editor.getBuffer().emitDidStopChangingEvent();
    await view.currentRender.promise;
    assert.equal(parse.mock.callCount(), 1);
    assert.equal(view.element.querySelectorAll("p").length, 3000);
    editor.getBuffer().append("\n\nLast edit");
    editor.getBuffer().emitDidStopChangingEvent();
    await view.currentRender.promise;
    assert.equal(parse.mock.callCount(), 2);
    assert.equal(view.element.lastElementChild.textContent, "Last edit");
  });

  it("aborts pending formulas and ignores their result after a newer edit", async (t) => {
    const started = Promise.withResolvers();
    const held = Promise.withResolvers();
    const previous = view.element.firstElementChild;
    const requests = t.mock.method(lumine.tools.math, "renderBatch", (_batch, { signal }) => {
      started.resolve(signal);
      return held.promise;
    });
    try {
      editor.setText("# Pending $x$");
      const rendering = view.renderMarkdown();
      const signal = await Promise.race([started.promise, rendering]);
      assert.equal(signal?.aborted, false);
      assert.equal(view.element.firstElementChild, previous);
      editor.setText("# Current");
      assert.equal(signal.aborted, true);
      await view.renderMarkdown();
      assert.equal(requests.mock.callCount(), 1);
      held.resolve([{ kind: "math", display: false, svg: "<svg><text>Late</text></svg>" }]);
      await rendering;
      await flushMicrotasks();
      assert.equal(view.element.querySelector("h1").textContent, "Current");
    } finally {
      held.resolve();
    }
  });

  it("keeps the accepted preview while preparing the first fence and aborts on the next edit", async (t) => {
    const started = Promise.withResolvers();
    const held = Promise.withResolvers();
    const previous = view.element.firstElementChild;
    const settle = TextEditor.prototype.whenGrammarSettled;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function (options) {
      if (this === editor || this.getText() !== "pending") return settle.call(this, options);
      started.resolve({ signal: options.signal, code: this });
      return held.promise;
    });
    try {
      editor.setText("# Pending\n\n~~~text\npending\n~~~");
      const rendering = view.renderMarkdown();
      const { signal, code } = await started.promise;
      assert.equal(view.element.firstElementChild, previous);
      assert.equal(previous.textContent, "Accepted");
      assert.equal(view.element.classList.contains("loading"), false);
      editor.setText("# Current");
      assert.equal(signal.aborted, true);
      await rendering;
      assert.equal(code.isDestroyed(), true);
      await view.renderMarkdown();
      assert.equal(view.element.querySelector("h1").textContent, "Current");
    } finally {
      held.resolve(true);
    }
  });

  it("drops a late reply when the last unsaved source editor closes", async (t) => {
    const held = Promise.withResolvers();
    const read = t.mock.method(view, "getMarkdownSource", () => held.promise);
    const rendering = view.renderMarkdown();
    editor.destroy();
    held.resolve("# Obsolete");
    await rendering;
    assert.equal(read.mock.calls[0].arguments[0].signal.aborted, true);
    assert.equal(view.element.querySelector("h1").textContent, "Accepted");
  });

  it("blocks old links and exports during a path change and exposes the current read error", async (t) => {
    const held = Promise.withResolvers();
    t.mock.method(view, "getMarkdownSource", () => held.promise);
    const open = t.mock.method(view, "openLinkedFile", async () => {});
    const link = view.element.querySelector("a");
    editor.getBuffer().setPath(path.join(globalThis.createTempDirectory("preview"), "other.txt"));
    assert.equal(view.element.contains(link), true);
    assert.equal(view.element.inert, true);
    link.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    assert.equal(open.mock.callCount(), 0);
    const pane = lumine.workspace.paneForItem(view);
    const context = { item: view, pane };
    const dialog = t.mock.method(pane.getContainer().getWindow(), "showSaveDialog", async () => ({
      canceled: true,
    }));
    await main.saveAsHTML({ context });
    await main.exportToPDF({ context });
    assert.equal(dialog.mock.callCount(), 0);
    held.reject(new Error("Cannot read replacement"));
    await view.currentRender.promise;
    assert.match(view.element.textContent, /Cannot read replacement/);
    assert.equal(view.element.inert, false);
  });

  it("keeps the previous file and its code intact until replacement fences are ready", async (t) => {
    editor.setText("# Original\n\n~~~text\nfirst code\n~~~");
    await view.renderMarkdown();
    const original = view.element.querySelector("lumine-text-editor").getModel();
    const mounted = Promise.withResolvers();
    const gate = Promise.withResolvers();
    const settle = TextEditor.prototype.whenGrammarSettled;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function (options) {
      if (this === editor || this.getText() !== "replacement code")
        return settle.call(this, options);
      mounted.resolve(this);
      return gate.promise;
    });
    const file = path.join(globalThis.createTempDirectory("preview"), "next.md");
    await require("node:fs/promises").writeFile(
      file,
      "# Replacement\n\n~~~text\nreplacement code\n~~~",
    );
    view.setPath(file);
    try {
      const prepared = await mounted.promise;
      assert.equal(view.element.querySelector("h1").textContent, "Original");
      assert.equal(view.element.inert, true);
      assert.equal(original.getText(), "first code");
      assert.equal(original.isDestroyed(), false);
      gate.resolve(true);
      await view.currentRender.promise;
      assert.equal(view.element.querySelector("h1").textContent, "Replacement");
      assert.equal(view.element.querySelector("lumine-text-editor").getModel(), prepared);
      assert.equal(original.isDestroyed(), true);
      assert.equal(view.element.inert, false);
    } finally {
      gate.resolve(true);
    }
  });

  it("does not displace a newer tab choice while a hidden preview is refreshing", async (t) => {
    const pane = lumine.workspace.paneForItem(view);
    const source = lumine.workspace.paneForItem(editor);
    const first = await lumine.workspace.open(undefined, { pane });
    const second = await lumine.workspace.open(undefined, { pane });
    pane.activateItem(first);
    source.activate();
    const held = Promise.withResolvers();
    t.mock.method(view, "getMarkdownSource", () => held.promise);
    lumine.config.set("markdown-preview.liveUpdate", true);
    editor.getBuffer().append("\n\nEdited");
    editor.getBuffer().emitDidStopChangingEvent();
    const refreshing = view.currentRender.promise;
    assert.equal(pane.getActiveItem(), first);
    pane.activateItem(second);
    held.resolve("# Updated");
    await refreshing;
    assert.equal(pane.getActiveItem(), second);
    assert.equal(view.element.querySelector("h1").textContent, "Updated");
  });

  for (const change of ["preview tabs", "source tabs", "active panes"]) {
    it(`respects the newer choice after switching away and back between ${change}`, async (t) => {
      const workspace = lumine.workspace;
      const pane = workspace.paneForItem(view);
      const source = workspace.paneForItem(editor);
      const other = await workspace.open(undefined, {
        pane: change === "preview tabs" ? pane : source,
      });
      const selected = await workspace.open(undefined, { pane });
      source.activateItem(editor);
      source.activate();
      editor.getElement().focus();
      const held = Promise.withResolvers();
      t.mock.method(view, "getMarkdownSource", () => held.promise);
      const edited = t.mock.method(view, "sourceEdited");
      lumine.config.set("markdown-preview.liveUpdate", true);
      editor.getBuffer().append("\n\nEdited");
      editor.getBuffer().emitDidStopChangingEvent();
      const rendering = view.currentRender.promise;
      try {
        assert.equal(pane.getActiveItem(), selected);
        if (change === "preview tabs") {
          pane.activateItem(other);
          pane.activateItem(selected);
        } else if (change === "source tabs") {
          source.activateItem(other);
          source.activateItem(editor);
        } else {
          pane.activate();
          source.activate();
        }
        editor.getElement().focus();
      } finally {
        held.resolve("# Updated");
        await rendering;
        await edited.mock.calls.at(-1).result;
      }
      assert.equal(view.element.querySelector("h1").textContent, "Updated");
      assert.ok(pane.getActiveItem() === selected);
      assert.ok(source.isActive());
      assert.ok(editor.getElement().contains(document.activeElement));
    });
  }

  it("copies both scroll offsets from a hidden preview, including a return to the origin", async () => {
    editor.setText(
      '# Scroll\n\n<div style="width: 10000px">Wide</div>\n\n' +
        "Scrolled paragraph.\n\n".repeat(300),
    );
    await view.renderMarkdown();
    const pane = lumine.workspace.paneForItem(view);
    const other = await lumine.workspace.open(undefined, { pane });
    const offsets = ({ scrollLeft, scrollTop }) => [scrollLeft, scrollTop];
    for (const position of [
      [80, 500],
      [0, 0],
    ]) {
      pane.activateItem(view);
      assert.notDeepEqual(offsets(view.element), position);
      const scrolled = Promise.withResolvers();
      view.element.addEventListener("scroll", scrolled.resolve, { once: true });
      view.element.scrollTo(...position);
      assert.deepEqual(offsets(view.element), position);
      await scrolled.promise;
      pane.activateItem(other);
      assert.deepEqual(offsets(view.serialize()), position);
      const copy = view.copy();
      try {
        assert.deepEqual(offsets(copy.serialize()), position);
        await lumine.workspace.open(copy, { pane });
        await copy.currentRender.promise;
        assert.deepEqual(offsets(copy.element), position);
      } finally {
        copy.destroy();
      }
    }
  });

  it("restores a copied viewport only after its tab acquires a layout box", async () => {
    editor.setText("# Scroll\n\n" + "Scrolled paragraph.\n\n".repeat(300));
    await view.renderMarkdown();
    view.element.scrollTop = 500;
    const top = view.element.scrollTop;
    assert.ok(top > 0);
    const copy = view.copy();
    copy.element.style.cssText = "display:none; height:100px; overflow:auto";
    globalThis.attachToDOM(copy.element);
    try {
      await copy.currentRender.promise;
      assert.equal(copy.serialize().scrollTop, top);
      copy.element.style.display = "";
      await globalThis.waitForFrames(() => copy.element.scrollTop === top, {
        description: "the first visible layout of the copied tab",
      });
    } finally {
      copy.destroy();
    }
  });
});
