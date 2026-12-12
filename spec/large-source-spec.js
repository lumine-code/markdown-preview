const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Markdown source and presentation budgets", () => {
  let editor, preview, renderer;
  beforeEach(async () => {
    jasmine.useRealClock();
    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
    await lumine.packages.activatePackage("language-gfm");
    await lumine.packages.activatePackage("markdown-preview");
    renderer = require("../lib/renderer");
    editor = await lumine.workspace.open("source-budget.md");
    editor.setText("# Before");
    const View = require("../lib/markdown-preview-view");
    preview = new View({ editorId: editor.id });
    await preview.renderMarkdown();
  });
  afterEach(() => {
    preview?.destroy();
    editor?.destroy();
  });

  it("rejects oversized editor input before reading and resumes after shrinking", async () => {
    const length = spyOn(editor.getBuffer(), "getLength").and.returnValue(537602502);
    const read = spyOn(editor, "getText").and.throwError("Whole-source read");
    await preview.renderMarkdown();
    expect(read).not.toHaveBeenCalled();
    expect(preview.element.textContent).toContain("2 Mi UTF-16");
    expect(preview.editorCache.editorsByPre.size).toBe(0);
    expect(preview.loading).toBe(false);
    length.and.callThrough();
    read.and.callThrough();
    editor.setText("# After");
    await preview.renderMarkdown();
    expect(preview.element.querySelector("h1").textContent).toBe("After");
  });

  it("checks a multiline selection before reading it and never falls back to the full file on overflow", async () => {
    const budget = require("../lib/source-budget");
    const source = "alpha 😀\r\nbeta";
    editor.setText(source + "\r\nnot selected");
    editor.setSelectedBufferRange([
      [0, 0],
      [1, 4],
    ]);
    const buffer = editor.getBuffer();
    const length = spyOn(buffer, "getTextLengthInRange").and.callThrough();
    const read = spyOn(buffer, "getTextInRange").and.callThrough();
    const full = spyOn(editor, "getText").and.throwError("whole-source read");
    const render = spyOn(renderer, "toHTML").and.resolveTo("<p>selected</p>");
    const copy = spyOn(lumine.clipboard, "write");
    const error = spyOn(lumine.notifications, "addError");
    await lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
    expect(render.calls.first().args[0]).toBe(source);
    expect(copy).toHaveBeenCalledOnceWith("<p>selected</p>");

    read.calls.reset();
    length.and.returnValue(budget.MAX_SOURCE_UNITS + 1);
    await lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
    expect(read).not.toHaveBeenCalled();
    expect(full).not.toHaveBeenCalled();
    expect(render).toHaveBeenCalledTimes(1);
    expect(copy).toHaveBeenCalledTimes(1);
    expect(error.calls.first().args[1].detail).toContain("2 Mi UTF-16");
  });

  it("abandons HTML copy when the path changes while a renderer is still working", async () => {
    const pending = Promise.withResolvers();
    const render = spyOn(renderer, "toHTML").and.returnValue(pending.promise);
    const copy = spyOn(lumine.clipboard, "write");
    const request = lumine.commands.dispatch(editor.getElement(), "markdown-preview:copy-html");
    const { signal } = render.calls.first().args[3];
    editor.getBuffer().setPath(path.join(path.dirname(editor.getPath()), "renamed.md"));
    expect(signal.aborted).toBeTrue();
    await request;
    pending.resolve("<p>old</p>");
    await flushMicrotasks();
    expect(copy).not.toHaveBeenCalled();
  });

  it("reuses read-only code editors without flattening or rewriting unchanged code", async () => {
    const prefix = "abc".repeat(16000);
    const block = (suffix) => "```text\n" + prefix + suffix + "\n```";
    editor.setText(block("A"));
    await preview.renderMarkdown();
    const code = preview.element.querySelector("lumine-text-editor").getModel();
    const read = spyOn(code, "getText").and.callThrough();
    const write = spyOn(code, "setText").and.callThrough();
    const mode = spyOn(code, "setReadOnly").and.callThrough();
    await preview.renderMarkdown();
    expect(write).not.toHaveBeenCalled();
    editor.setText(block("B"));
    await preview.renderMarkdown();
    expect(preview.element.querySelector("lumine-text-editor").getModel()).toBe(code);
    expect(read).not.toHaveBeenCalled();
    expect(write).toHaveBeenCalledTimes(1);
    expect(mode).not.toHaveBeenCalledWith(false);
    expect(code.isReadOnly()).toBeTrue();
    expect(code.getText()).toBe(prefix + "B");
  });

  for (const change of ["rename", "close editor", "close preview"]) {
    it(`releases a pending preview copy on ${change} even when the renderer ignores cancellation`, async () => {
      const held = Promise.withResolvers();
      const render = spyOn(renderer, "toHTML").and.returnValue(held.promise);
      const copy = spyOn(lumine.clipboard, "write");
      const error = spyOn(lumine.notifications, "addError");
      const pending = preview.copyToClipboard();
      try {
        await conditionPromise(() => render.calls.any(), "preview copy waiting on HTML");
        if (change === "rename") {
          editor.getBuffer().setPath(path.join(path.dirname(editor.getPath()), "renamed.md"));
        } else if (change === "close editor") editor.destroy();
        else preview.destroy();
        expect(render.calls.first().args[3].signal.aborted).toBeTrue();
        await pending;
      } finally {
        held.reject(new Error("Late renderer failure"));
        await flushMicrotasks();
      }
      expect(copy).not.toHaveBeenCalled();
      expect(error).not.toHaveBeenCalled();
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
      expect(container.querySelector("pre").textContent.trimEnd()).toBe(text);
      expect(cache.editorsByPre.size).toBe(0);
      expect(container.querySelector("lumine-text-editor")).toBeNull();
    } finally {
      cache.destroy();
    }
  });

  it("bounds direct render calls before invoking a parser", async () => {
    const parse = spyOn(lumine.tools.markdown, "render").and.throwError("Parser called");
    await expectAsync(renderer.toHTML("x".repeat(2 * 1024 * 1024 + 1))).toBeRejectedWithError(
      /2 Mi UTF-16/,
    );
    expect(parse).not.toHaveBeenCalled();
  });

  it("reads file sources incrementally with decode and cancellation budgets", async () => {
    const budget = require("../lib/source-budget");
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "markdown-source-budget-"));
    const file = path.join(directory, "source.md");
    try {
      const text = "x".repeat(65535) + "😀\r\n# Heading";
      fs.writeFileSync(file, text);
      expect(await budget.readFile(file)).toBe(text);
      fs.writeFileSync(file, "x".repeat(budget.MAX_SOURCE_UNITS + 1));
      await expectAsync(budget.readFile(file)).toBeRejectedWithError(/2 Mi UTF-16/);
      const controller = new AbortController();
      controller.abort();
      await expectAsync(budget.readFile(file, { signal: controller.signal })).toBeRejected();
    } finally {
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
});
