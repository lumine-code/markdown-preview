const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { TextEditor } = require("lumine");

describe("Markdown renderer grammar settlement", () => {
  const codeLines = ["const first = 1;", "const second = 2;", "const third = 3;"];
  const codeSource = codeLines.join("\n");
  const markdown = ["```js", ...codeLines, "```"].join("\n");
  let MarkdownPreviewView;
  let renderer;

  beforeEach(async () => {
    await lumine.packages.activatePackage("language-javascript");
    await lumine.packages.activatePackage("language-text");
    MarkdownPreviewView = require("../../lib/markdown-preview-view");
    renderer = require("../../lib/renderer");
  });

  function codeBlockLineCount(html) {
    const element = document.createElement("div");
    element.innerHTML = html;
    return element.querySelectorAll("pre.editor-colors .line").length;
  }

  function codeBlockSource(html) {
    const element = document.createElement("div");
    element.innerHTML = html;
    return element.querySelector("pre.editor-colors").textContent.trimEnd();
  }

  it("serializes a code block after the real grammar settles", async () => {
    const html = await renderer.toHTML(markdown);

    assert.equal(codeBlockLineCount(html), 3);
  });

  it("waits for a delayed grammar before serializing a code block", async (t) => {
    let codeEditor;
    let releaseGrammar;
    let grammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      codeEditor = this;
      grammarSignal = signal;
      return new Promise((resolve) => {
        releaseGrammar = () => resolve(true);
      });
    });

    let renderFinished = false;
    const renderPromise = renderer.toHTML(markdown).then((html) => {
      renderFinished = true;
      return html;
    });
    await conditionPromise(() => Boolean(releaseGrammar));
    await Promise.resolve();

    assert.equal(renderFinished, false);
    assert.equal(grammarSignal?.aborted, false);

    releaseGrammar();
    const html = await renderPromise;

    assert.equal(codeBlockLineCount(html), 3);
    assert.equal(codeEditor.isDestroyed(), true);
  });

  it("waits for a delayed grammar before completing a live preview render", async (t) => {
    let codeEditor;
    let releaseGrammar;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function () {
      codeEditor = this;
      return new Promise((resolve) => {
        releaseGrammar = () => resolve(true);
      });
    });
    const cache = new renderer.EditorCache();
    const [fragment, finishRender] = await renderer.toDOMFragment(
      markdown,
      undefined,
      undefined,
      cache,
    );
    const host = document.createElement("div");
    host.appendChild(fragment);
    document.body.appendChild(host);

    try {
      let renderFinished = false;
      const renderPromise = finishRender(host).then(() => (renderFinished = true));
      await conditionPromise(() => Boolean(releaseGrammar));
      await Promise.resolve();

      assert.equal(renderFinished, false);

      releaseGrammar();
      await renderPromise;

      assert.equal(renderFinished, true);
      assert.equal(host.querySelectorAll("lumine-text-editor").length, 1);
      assert.equal(codeEditor.isDestroyed(), false);
    } finally {
      cache.destroy();
      host.remove();
    }
  });

  it("destroys a live render's owned cache while grammar settlement is pending", async (t) => {
    let codeEditor;
    let finishGrammarWait;
    let grammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      codeEditor = this;
      grammarSignal = signal;
      return new Promise((resolve) => {
        finishGrammarWait = resolve;
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
    });
    const cache = new renderer.EditorCache();
    const controller = new AbortController();
    const [fragment, finishRender] = await renderer.toDOMFragment(
      markdown,
      undefined,
      undefined,
      cache,
      { signal: controller.signal },
    );
    const host = document.createElement("div");
    host.appendChild(fragment);
    document.body.appendChild(host);

    try {
      const renderPromise = finishRender(host);
      await conditionPromise(() => Boolean(codeEditor));
      assert.equal(cache.editorsByPre.size, 1);

      controller.abort();
      cache.destroy();
      await renderPromise;

      assert.equal(grammarSignal.aborted, true);
      assert.equal(codeEditor.isDestroyed(), true);
      assert.equal(cache.editorsByPre.size, 0);

      finishGrammarWait(true);
      await Promise.resolve();
      assert.equal(cache.editorsByPre.size, 0);
    } finally {
      cache.destroy();
      host.remove();
    }
  });

  it("destroys the view-owned cache and ignores a stale live-render completion", async (t) => {
    let codeEditor;
    let finishGrammarWait;
    let grammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      codeEditor = this;
      grammarSignal = signal;
      return new Promise((resolve) => {
        finishGrammarWait = resolve;
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
    });
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    const filePath = lumine.project.getDirectories()[0].resolve("subdir/code-block.md");
    const view = new MarkdownPreviewView({ filePath });
    const changed = t.mock.fn();
    view.onDidChangeMarkdown(changed);
    document.body.appendChild(view.element);

    await conditionPromise(() => Boolean(codeEditor));
    const ownedCache = view.editorCache;
    assert.equal(ownedCache.editorsByPre.size, 1);

    view.destroy();

    assert.equal(grammarSignal.aborted, true);
    assert.equal(codeEditor.isDestroyed(), true);
    assert.equal(ownedCache.editorsByPre.size, 0);

    finishGrammarWait(true);
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(changed.mock.callCount(), 0);
    assert.equal(view.element.isConnected, false);
  });

  it("does not publish a stale render whose source resolves after a newer render", async (t) => {
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => false);
    const view = new MarkdownPreviewView({
      filePath: lumine.project.getDirectories()[0].resolve("subdir/code-block.md"),
    });
    view.loaded = true;
    document.body.appendChild(view.element);
    const changed = t.mock.fn();
    view.onDidChangeMarkdown(changed);

    let releaseOldSource;
    const responses = [
      new Promise((resolve) => {
        releaseOldSource = resolve;
      }),
      Promise.resolve("## New render"),
    ];
    t.mock.method(view, "getMarkdownSource", () => responses.shift());

    try {
      const oldRender = view.renderMarkdown();
      const newRender = view.renderMarkdown();
      await newRender;

      const htmlAfterNewRender = view.element.innerHTML;
      assert.equal(view.element.querySelector("h2").textContent, "New render");
      assert.equal(changed.mock.callCount(), 1);

      releaseOldSource("## Old render");
      await oldRender;

      assert.equal(view.element.innerHTML, htmlAfterNewRender);
      assert.equal(changed.mock.callCount(), 1);
      assert.equal(view.editorCache.editorsByPre.size, 0);
    } finally {
      view.destroy();
    }
  });

  it("does not publish an error from a stale source request", async (t) => {
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => false);
    const view = new MarkdownPreviewView({
      filePath: lumine.project.getDirectories()[0].resolve("subdir/code-block.md"),
    });
    view.loaded = true;
    document.body.appendChild(view.element);
    const showError = t.mock.method(view, "showError");

    let rejectOldSource;
    const responses = [
      new Promise((_resolve, reject) => {
        rejectOldSource = reject;
      }),
      Promise.resolve("## New render"),
    ];
    t.mock.method(view, "getMarkdownSource", () => responses.shift());

    try {
      const oldRender = view.renderMarkdown();
      await view.renderMarkdown();
      const htmlAfterNewRender = view.element.innerHTML;

      rejectOldSource(new Error("stale read failed"));
      await oldRender;

      assert.equal(showError.mock.callCount(), 0);
      assert.equal(view.element.innerHTML, htmlAfterNewRender);
      assert.equal(view.element.querySelector("h2").textContent, "New render");
    } finally {
      view.destroy();
    }
  });

  it("keeps a newer live render authoritative when an older grammar wait finishes late", async (t) => {
    let releaseOldGrammar;
    let oldGrammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      if (this.getText().includes("oldValue")) {
        oldGrammarSignal = signal;
        return new Promise((resolve) => {
          releaseOldGrammar = resolve;
        });
      }
      return Promise.resolve(true);
    });
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => false);
    const view = new MarkdownPreviewView({
      filePath: lumine.project.getDirectories()[0].resolve("subdir/code-block.md"),
    });
    view.loaded = true;
    let scrollTop = 0;
    Object.defineProperty(view.element, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set(value) {
        scrollTop = value;
      },
    });
    document.body.appendChild(view.element);
    const changed = t.mock.fn();
    view.onDidChangeMarkdown(changed);
    const oldSource = "## Old render\n\n```js\nconst oldValue = 1;\n```";
    const newSource = [
      "## New render",
      "",
      "```js",
      "const newValue = 2;",
      "```",
      "",
      ...Array.from({ length: 20 }, (_, index) => `- row ${index}`),
    ].join("\n");
    const responses = [Promise.resolve(oldSource), Promise.resolve(newSource)];
    t.mock.method(view, "getMarkdownSource", () => responses.shift());

    try {
      const oldRender = view.renderMarkdown();
      await conditionPromise(() => Boolean(releaseOldGrammar));
      view.element.scrollTop = 24;

      const newRender = view.renderMarkdown();
      await newRender;

      const htmlAfterNewRender = view.element.innerHTML;
      const scrollAfterNewRender = view.element.scrollTop;
      const cacheEntriesAfterNewRender = [...view.editorCache.editorsByPre.entries()];
      assert.equal(oldGrammarSignal.aborted, true);
      assert.equal(view.element.querySelector("h2").textContent, "New render");
      assert.equal(changed.mock.callCount(), 1);
      assert.equal(cacheEntriesAfterNewRender.length, 1);
      assert.equal(cacheEntriesAfterNewRender[0][1].isDestroyed(), false);

      releaseOldGrammar(true);
      await oldRender;

      assert.equal(view.element.innerHTML, htmlAfterNewRender);
      assert.equal(view.element.scrollTop, scrollAfterNewRender);
      assert.equal(changed.mock.callCount(), 1);
      assert.deepEqual([...view.editorCache.editorsByPre.entries()], cacheEntriesAfterNewRender);
      assert.equal(cacheEntriesAfterNewRender[0][1].isDestroyed(), false);
    } finally {
      view.destroy();
    }
  });

  it("aborts an in-flight export when its view is destroyed", async (t) => {
    let codeEditor;
    let grammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      if (this.getText() !== codeSource || codeEditor) return Promise.resolve(true);
      codeEditor = this;
      grammarSignal = signal;
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
    });
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => false);
    const view = new MarkdownPreviewView({
      filePath: lumine.project.getDirectories()[0].resolve("subdir/code-block.md"),
    });
    t.mock.method(view, "getMarkdownSource", async () => markdown);

    const exportPromise = view.getHTML();
    await conditionPromise(() => Boolean(grammarSignal));
    view.destroy();
    const html = await exportPromise;

    assert.equal(grammarSignal.aborted, true);
    assert.equal(codeBlockLineCount(html), 3);
    assert.equal(codeEditor.isDestroyed(), true);
  });

  it("does not restore stale scroll after an event handler starts another render", async (t) => {
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => false);
    const view = new MarkdownPreviewView({
      filePath: lumine.project.getDirectories()[0].resolve("subdir/code-block.md"),
    });
    view.loaded = true;
    let scrollTop = 0;
    Object.defineProperty(view.element, "scrollTop", {
      configurable: true,
      get: () => scrollTop,
      set(value) {
        scrollTop = value;
      },
    });
    document.body.appendChild(view.element);
    const longList = Array.from({ length: 20 }, (_, index) => `- row ${index}`).join("\n");
    const responses = [
      Promise.resolve(`## First render\n\n${longList}`),
      Promise.resolve(`## Event render\n\n${longList}`),
    ];
    t.mock.method(view, "getMarkdownSource", () => responses.shift());
    let eventRender;
    let changeCount = 0;
    view.onDidChangeMarkdown(() => {
      changeCount++;
      if (changeCount === 1) {
        view.element.scrollTop = 24;
        eventRender = view.renderMarkdown();
      }
    });

    try {
      await view.renderMarkdown();
      await eventRender;

      assert.equal(changeCount, 2);
      assert.equal(view.element.querySelector("h2").textContent, "Event render");
      assert.equal(view.element.scrollTop, 24);
    } finally {
      view.destroy();
    }
  });

  it("does not let an older cache session destroy an editor claimed by a newer one", (t) => {
    const cache = new renderer.EditorCache();
    const pre = document.createElement("pre");
    const editorElement = document.createElement("lumine-text-editor");
    const editor = {
      destroy: t.mock.fn(),
      getElement: () => editorElement,
    };
    const seedSession = cache.beginRender();
    cache.addEditor(pre, editor, seedSession);
    cache.endRender(seedSession);
    const oldSession = cache.beginRender();
    const newSession = cache.beginRender();

    assert.equal(cache.getEditor(pre, newSession), editor);
    cache.endRender(newSession);

    assert.equal(cache.editorsByPre.get(pre), editor);
    assert.equal(editor.destroy.mock.callCount(), 0);

    cache.endRender(oldSession);
    assert.equal(cache.editorsByPre.get(pre), editor);
    assert.equal(editor.destroy.mock.callCount(), 0);

    cache.destroy();
    assert.equal(editor.destroy.mock.callCount(), 1);
  });

  it("lets the next cache session clean up after an abandoned render", (t) => {
    const cache = new renderer.EditorCache();
    const pre = document.createElement("pre");
    const editor = {
      destroy: t.mock.fn(),
      getElement: () => document.createElement("lumine-text-editor"),
    };
    const seedSession = cache.beginRender();
    cache.addEditor(pre, editor, seedSession);
    cache.endRender(seedSession);
    cache.beginRender();
    const currentSession = cache.beginRender();

    cache.endRender(currentSession);
    assert.equal(cache.editorsByPre.has(pre), false);
    assert.equal(editor.destroy.mock.callCount(), 1);
  });

  it("lets a newer cache session discard an editor still claimed by an older one", (t) => {
    const cache = new renderer.EditorCache();
    const pre = document.createElement("pre");
    const editor = {
      destroy: t.mock.fn(),
      getElement: () => document.createElement("lumine-text-editor"),
    };
    const seedSession = cache.beginRender();
    cache.addEditor(pre, editor, seedSession);
    cache.endRender(seedSession);
    const oldSession = cache.beginRender();
    assert.equal(cache.getEditor(pre, oldSession), editor);
    const newSession = cache.beginRender();

    cache.endRender(newSession);
    assert.equal(cache.editorsByPre.has(pre), false);
    assert.equal(editor.destroy.mock.callCount(), 1);

    cache.endRender(oldSession);
    assert.equal(editor.destroy.mock.callCount(), 1);
  });

  it("finishes once when the grammar changes during the wait", async (t) => {
    let codeEditor;
    let finishGrammarWait;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function () {
      codeEditor = this;
      return new Promise((resolve) => {
        finishGrammarWait = resolve;
      });
    });

    const renderPromise = renderer.toHTML(markdown);
    await conditionPromise(() => Boolean(finishGrammarWait));
    assert.equal(codeEditor.getGrammar().scopeName, "source.js");

    assert.equal(lumine.grammars.assignLanguageMode(codeEditor, null), true);
    finishGrammarWait(false);
    const html = await renderPromise;

    assert.equal(codeBlockLineCount(html), 3);
    assert.equal(codeEditor.isDestroyed(), true);
  });

  it("falls back to the current rendering when grammar settlement reports a parse failure", async (t) => {
    const waitForGrammar = t.mock.method(
      TextEditor.prototype,
      "whenGrammarSettled",
      async () => false,
    );

    const html = await renderer.toHTML(markdown);

    assert.equal(waitForGrammar.mock.callCount(), 1);
    const [{ signal }] = waitForGrammar.mock.calls[0].arguments;
    assert.equal(typeof signal?.addEventListener, "function");
    assert.equal(signal.aborted, false);
    assert.equal(codeBlockLineCount(html), 3);
  });

  it("falls back to the current rendering when grammar settlement rejects", async (t) => {
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", async () => {
      throw new Error("parser load failed");
    });

    const html = await renderer.toHTML(markdown);

    assert.equal(codeBlockLineCount(html), 3);
  });

  it("preserves source code when the component update promise rejects", async (t) => {
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function () {
      t.mock.method(this.component, "getNextUpdatePromise", async () => {
        throw new Error("component update failed");
      });
      return Promise.resolve(true);
    });

    const html = await renderer.toHTML(markdown);

    assert.equal(codeBlockLineCount(html), 0);
    assert.equal(codeBlockSource(html), codeSource);
  });

  it("preserves nonempty source when the component has no rendered lines", async (t) => {
    let codeEditor;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function () {
      codeEditor = this;
      const editorElement = this.getElement();
      const querySelectorAll = editorElement.querySelectorAll.bind(editorElement);
      t.mock.method(editorElement, "querySelectorAll", (selector) => {
        if (selector === ".line:not(.dummy)") return [];
        return querySelectorAll(selector);
      });
      return Promise.resolve(true);
    });

    const html = await renderer.toHTML(markdown);

    assert.equal(codeBlockLineCount(html), 0);
    assert.equal(codeBlockSource(html), codeSource);
    assert.equal(codeEditor.isDestroyed(), true);
  });

  it("preserves source and cleans up when copying rendered lines fails", async (t) => {
    let codeEditor;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function () {
      codeEditor = this;
      const editorElement = this.getElement();
      const querySelectorAll = editorElement.querySelectorAll.bind(editorElement);
      t.mock.method(editorElement, "querySelectorAll", (selector) => {
        if (selector === ".line:not(.dummy)") return [{ firstChild: null }];
        return querySelectorAll(selector);
      });
      return Promise.resolve(true);
    });

    const html = await renderer.toHTML(markdown);

    assert.equal(codeBlockLineCount(html), 0);
    assert.equal(codeBlockSource(html), codeSource);
    assert.equal(codeEditor.isDestroyed(), true);
  });

  it("settles once when the caller aborts grammar waiting", async (t) => {
    let grammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      grammarSignal = signal;
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
    });
    const controller = new AbortController();

    const renderPromise = renderer.toHTML(markdown, undefined, undefined, {
      signal: controller.signal,
    });
    await conditionPromise(() => Boolean(grammarSignal));
    controller.abort();
    const html = await renderPromise;

    assert.equal(grammarSignal.aborted, true);
    assert.equal(codeBlockLineCount(html), 3);
  });

  it("aborts and settles conversion when its temporary editor is destroyed", async (t) => {
    let codeEditor;
    let grammarSignal;
    t.mock.method(TextEditor.prototype, "whenGrammarSettled", function ({ signal } = {}) {
      codeEditor = this;
      grammarSignal = signal;
      return new Promise((resolve) => {
        signal.addEventListener("abort", () => resolve(false), { once: true });
      });
    });

    const renderPromise = renderer.toHTML(markdown);
    await conditionPromise(() => Boolean(codeEditor));
    codeEditor.destroy();
    const html = await renderPromise;

    assert.equal(grammarSignal.aborted, true);
    assert.equal(codeBlockLineCount(html), 0);
    assert.equal(codeBlockSource(html), codeSource);
  });
});
