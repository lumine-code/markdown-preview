const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Markdown source and presentation budgets", () => {
  let editor, preview, renderer;
  beforeEach(async (t) => {
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("language-gfm");
    await lumine.packages.activatePackage("markdown-preview");
    renderer = require("../../lib/renderer");
    editor = await lumine.workspace.open("source-budget.md");
    editor.setText("# Before");
    const View = require("../../lib/markdown-preview-view");
    preview = new View({ editorId: editor.id });
    await preview.renderMarkdown();
  });
  afterEach(() => {
    preview?.destroy();
    editor?.destroy();
  });

  it("rejects oversized editor input before reading and resumes after shrinking", async (t) => {
    const length = t.mock.method(editor.getBuffer(), "getLength", () => 537602502);
    const read = t.mock.method(editor, "getText", () => {
      throw new Error("Whole-source read");
    });
    await preview.renderMarkdown();
    assert.equal(read.mock.callCount(), 0);
    assert.ok(preview.element.textContent.includes("2 Mi UTF-16"));
    assert.equal(preview.editorCache.editorsByPre.size, 0);
    assert.equal(preview.loading, false);
    length.mock.restore();
    read.mock.restore();
    editor.setText("# After");
    await preview.renderMarkdown();
    assert.equal(preview.element.querySelector("h1").textContent, "After");
  });

  it("checks a multiline selection before reading it and never falls back to the full file on overflow", async (t) => {
    const budget = require("../../lib/source-budget");
    const source = "alpha 😀\r\nbeta";
    editor.setText(source + "\r\nnot selected");
    editor.setSelectedBufferRange([
      [0, 0],
      [1, 4],
    ]);
    const buffer = editor.getBuffer();
    const length = t.mock.method(buffer, "getTextLengthInRange");
    const read = t.mock.method(buffer, "getTextInRange");
    const full = t.mock.method(editor, "getText", () => {
      throw new Error("whole-source read");
    });
    const render = t.mock.method(renderer, "toHTML", async () => "<p>selected</p>");
    const copy = t.mock.method(lumine.clipboard, "write", () => {});
    const error = t.mock.method(lumine.notifications, "addError", () => {});
    await lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
    assert.equal(render.mock.calls.at(0).arguments[0], source);
    assert.deepEqual(globalThis.callArgs(copy), [["<p>selected</p>"]]);

    read.mock.resetCalls();
    length.mock.mockImplementation(() => budget.MAX_SOURCE_UNITS + 1);
    await lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
    assert.equal(read.mock.callCount(), 0);
    assert.equal(full.mock.callCount(), 0);
    assert.equal(render.mock.callCount(), 1);
    assert.equal(copy.mock.callCount(), 1);
    assert.ok(error.mock.calls.at(0).arguments[1].detail.includes("2 Mi UTF-16"));
  });

  it("abandons HTML copy when the path changes while a renderer is still working", async (t) => {
    const pending = Promise.withResolvers();
    const render = t.mock.method(renderer, "toHTML", () => pending.promise);
    const copy = t.mock.method(lumine.clipboard, "write", () => {});
    const request = lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
    const { signal } = render.mock.calls.at(0).arguments[3];
    editor.getBuffer().setPath(path.join(path.dirname(editor.getPath()), "renamed.md"));
    assert.equal(signal.aborted, true);
    await request;
    pending.resolve("<p>old</p>");
    await flushMicrotasks();
    assert.equal(copy.mock.callCount(), 0);
  });

  it("reuses read-only code editors without flattening or rewriting unchanged code", async (t) => {
    const prefix = "abc".repeat(16000);
    const block = (suffix) => "```text\n" + prefix + suffix + "\n```";
    editor.setText(block("A"));
    await preview.renderMarkdown();
    const code = preview.element.querySelector("lumine-text-editor").getModel();
    const read = t.mock.method(code, "getText");
    const write = t.mock.method(code, "setText");
    const mode = t.mock.method(code, "setReadOnly");
    await preview.renderMarkdown();
    assert.equal(write.mock.callCount(), 0);
    editor.setText(block("B"));
    await preview.renderMarkdown();
    assert.equal(preview.element.querySelector("lumine-text-editor").getModel(), code);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(write.mock.callCount(), 1);
    assert.ok(
      !mode.mock.calls.some((call) =>
        require("node:util").isDeepStrictEqual(call.arguments, [false]),
      ),
    );
    assert.equal(code.isReadOnly(), true);
    assert.equal(code.getText(), prefix + "B");
  });

  for (const change of ["rename", "close editor", "close preview"]) {
    it(`releases a pending preview copy on ${change} even when the renderer ignores cancellation`, async (t) => {
      const held = Promise.withResolvers();
      const render = t.mock.method(renderer, "toHTML", () => held.promise);
      const copy = t.mock.method(lumine.clipboard, "write", () => {});
      const error = t.mock.method(lumine.notifications, "addError", () => {});
      const pending = preview.copyToClipboard();
      try {
        await conditionPromise(() => render.mock.callCount() > 0, "preview copy waiting on HTML");
        if (change === "rename") {
          editor.getBuffer().setPath(path.join(path.dirname(editor.getPath()), "renamed.md"));
        } else if (change === "close editor") editor.destroy();
        else preview.destroy();
        assert.equal(render.mock.calls.at(0).arguments[3].signal.aborted, true);
        await pending;
      } finally {
        held.reject(new Error("Late renderer failure"));
        await flushMicrotasks();
      }
      assert.equal(copy.mock.callCount(), 0);
      assert.equal(error.mock.callCount(), 0);
    });
  }

  it("keeps complete large code blocks as plain PRE content without constructing a code editor", async () => {
    const text = "x".repeat(70000);
    const cache = new renderer.EditorCache();
    const [fragment, done] = await renderer.toDOMFragment(
      "```text\n" + text + "\n```",
      null,
      editor.getGrammar(),
      cache,
    );
    const container = document.createElement("div");
    container.appendChild(fragment);
    try {
      await done(container);
      assert.equal(container.querySelector("pre").textContent.trimEnd(), text);
      assert.equal(cache.editorsByPre.size, 0);
      assert.equal(container.querySelector("lumine-text-editor"), null);
    } finally {
      cache.destroy();
    }
  });

  it("bounds direct render calls before invoking a parser", async (t) => {
    const parse = t.mock.method(lumine.tools.markdown, "render", () => {
      throw new Error("Parser called");
    });
    await assert.rejects(renderer.toHTML("x".repeat(2 * 1024 * 1024 + 1)), /2 Mi UTF-16/);
    assert.equal(parse.mock.callCount(), 0);
  });

  it("counts formula markup and authored HTML together before publishing a preview", async (t) => {
    const markdown = lumine.tools.markdown;
    const create = markdown.createMathRenderer;
    t.mock.method(markdown, "createMathRenderer", () => ({
      ...create(),
      apply(fragment, { checkHTML }) {
        const glyphs = "<path/>".repeat(50000);
        checkHTML(glyphs);
        checkHTML(glyphs);
        return fragment;
      },
    }));
    editor.setText("# Equations\n\n$x$ and $y$");
    await preview.renderMarkdown();
    assert.ok(preview.element.textContent.includes("100,000 markup-token budget"));
    assert.equal(preview.loaded, false);
    editor.setText("# Recovered");
    await preview.renderMarkdown();
    assert.equal(preview.element.querySelector("h1").textContent, "Recovered");
  });

  it("reads file sources incrementally with decode and cancellation budgets", async () => {
    const budget = require("../../lib/source-budget");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-source-budget-"));
    const file = path.join(directory, "source.md");
    try {
      const text = "x".repeat(65535) + "😀\r\n# Heading";
      fs.writeFileSync(file, text);
      assert.equal(await budget.readFile(file), text);
      fs.writeFileSync(file, "x".repeat(budget.MAX_SOURCE_UNITS + 1));
      await assert.rejects(budget.readFile(file), /2 Mi UTF-16/);
      const controller = new AbortController();
      controller.abort();
      await assert.rejects(budget.readFile(file, { signal: controller.signal }));
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
