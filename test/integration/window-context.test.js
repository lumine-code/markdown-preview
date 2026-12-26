const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const temp = require("@lumine-code/fs-temp").track();

describe("Markdown preview window presentation", () => {
  let main;
  beforeEach(async (t) => {
    window.attachToDOM(lumine.workspace.getElement());
    t.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    await lumine.packages.activatePackage("language-gfm");
    main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("markdown-preview");
    await lumine.workspace.discardEditorWindows();
  });

  it("tracks the draft across splits and switches the indexed URI only when its source changes", async (t) => {
    const workspace = lumine.workspace;
    const directory = temp.mkdirSync("markdown-source-handoff");
    const first = path.join(directory, "first.md");
    const second = path.join(directory, "second.md");
    await fs.writeFile(second, "# Saved");
    const editor = await workspace.open(first);
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    editor.setText("# Draft");
    const pane = workspace.paneForItem(editor);
    const split = editor.copy();
    pane.splitRight({ items: [split] });
    const preview = main.createMarkdownPreviewView({ editorId: editor.id });
    pane.addItem(preview);
    const uri = main.uriForEditor(editor);
    const next = main.uriForEditor(split);
    const changed = t.mock.fn();
    const moved = t.mock.fn();
    preview.onDidChangeURI(changed);
    preview.onDidChangePath(moved);
    editor.getBuffer().setPath(second);
    assert.deepEqual(
      moved.mock.calls.map((call) => call.arguments),
      [[second]],
    );
    assert.equal(changed.mock.callCount(), 0);
    assert.equal(workspace.getPaneItemForURI(uri), preview);

    editor.destroy();
    assert.equal(preview.editor, split);
    assert.equal(await preview.getMarkdownSource(), "# Draft");
    assert.equal(workspace.getPaneItemForURI(uri), undefined);
    assert.equal(workspace.getPaneItemForURI(next), preview);

    split.destroy();
    assert.equal(workspace.getPaneItemForURI(next), undefined);
    assert.equal(workspace.getPaneItemForURI(`markdown-preview://${second}`), preview);
    assert.equal(await preview.getMarkdownSource(), "# Saved");
    assert.equal(preview.serialize().editorId, null);
    preview.setPath(first);
    assert.equal(workspace.getPaneItemForURI(`markdown-preview://${second}`), undefined);
    assert.equal(workspace.getPaneItemForURI(`markdown-preview://${first}`), preview);
    assert.deepEqual(
      changed.mock.calls.map((call) => call.arguments),
      [[next], [`markdown-preview://${second}`], [`markdown-preview://${first}`]],
    );
  });

  it("toggles the matching preview in the invoking window without walking other panes", async (t) => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    const original = main.createMarkdownPreviewView({ editorId: editor.id });
    workspace.paneForItem(editor).addItem(original);
    const extra = await workspace.detachItem(editor);
    const pane = workspace.paneForItem(editor);
    const local = original.copy();
    pane.splitRight({ items: [local], activate: false });
    const event = { context: { editor, item: editor, pane, window: extra } };
    const scan = t.mock.method(workspace, "paneForURI");
    const lookup = t.mock.method(workspace, "getPaneItemsForURI");
    assert.equal(main.activePreview(event).view, local);
    await main.toggle(event);
    assert.equal(local.destroyed, true);
    assert.equal(original.destroyed, false);
    assert.ok(
      lookup.mock.calls.some((call) =>
        require("node:util").isDeepStrictEqual(call.arguments, [main.uriForEditor(editor)]),
      ),
    );
    assert.equal(scan.mock.callCount(), 0);
  });

  it("cancels PDF export when the preview source changes during the dialog", async (t) => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    const view = main.createMarkdownPreviewView({ editorId: editor.id });
    await workspace.open(view);
    const dialog = Promise.withResolvers();
    t.mock.method(workspace.getMainWindow(), "showSaveDialog", () => dialog.promise);
    const print = t.mock.method(view, "exportToPDF", async () => {});
    const exporting = main.exportToPDF();
    editor.getBuffer().setPath(path.join(temp.mkdirSync("markdown-renamed"), "source.md"));
    editor.getBuffer().setPath(null);
    dialog.resolve({ filePath: "obsolete.pdf" });
    await exporting;
    assert.equal(print.mock.callCount(), 0);
  });

  it("uses the requested pane's source and keeps live Markdown when only another window has it", async (t) => {
    const workspace = lumine.workspace;
    const filePath = path.join(temp.mkdirSync("markdown-window-source"), "document.md");
    const original = await workspace.open(filePath);
    const grammar = lumine.grammars.grammarForScopeName("source.gfm");
    original.setGrammar(grammar);
    original.setText("# Main window draft");
    const extra = await workspace.openEditorWindow({ show: false });
    const pane = extra.getEditorContainer().getActivePane();
    const other = workspace.buildTextEditor();
    other.getBuffer().setPath(filePath);
    other.setGrammar(grammar);
    other.setText("# Detached window draft");
    pane.activateItem(other, { activatePane: true });
    assert.notEqual(other.getBuffer(), original.getBuffer());

    const paths = t.mock.method(workspace, "getTextEditorForPath");
    const ids = t.mock.method(workspace, "getTextEditorForId");
    const options = { pane, opener: "markdown-preview", pathKind: "file" };
    const local = await workspace.createItemForURI(filePath, options);
    try {
      assert.equal(local.editor, other);
      assert.ok(
        paths.mock.calls.some((call) =>
          require("node:util").isDeepStrictEqual(call.arguments, [filePath, { pane }]),
        ),
      );
      assert.ok(
        ids.mock.calls.some((call) =>
          require("node:util").isDeepStrictEqual(call.arguments, [other.id]),
        ),
      );
    } finally {
      local.destroy();
    }

    const explicit = await workspace.createItemForURI(`markdown-preview://editor/${original.id}`, {
      pane,
    });
    try {
      assert.equal(explicit.editor, original);
      assert.ok(
        ids.mock.calls.some((call) =>
          require("node:util").isDeepStrictEqual(call.arguments, [String(original.id)]),
        ),
      );
    } finally {
      explicit.destroy();
    }

    other.destroy();
    const remote = await workspace.createItemForURI(filePath, options);
    try {
      assert.equal(remote.editor, original);
      assert.equal(remote.getPath(), filePath);
    } finally {
      remote.destroy();
    }
  });

  it("keeps preview styles, selection, scrolling and commands with their window", async (t) => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    editor.setText("# First\n" + "A paragraph.\n\n".repeat(80));
    const preview = main.createMarkdownPreviewView({ editorId: editor.id });
    await workspace.open(preview);
    await preview.renderMarkdown();
    const extra = await workspace.detachItem(preview);
    const document = extra.getDocument();
    assert.notEqual(main.stylesByWindow.get(extra), main.style);
    assert.ok(document.adoptedStyleSheets.includes(main.stylesByWindow.get(extra)));
    assert.equal(preview.presentationDocument, document);
    preview.element.style.maxHeight = "100px";
    preview.element.scrollTop = 120;
    const scrollTop = preview.element.scrollTop;
    assert.ok(scrollTop > 0);
    await extra.focus();
    preview.element.focus();
    preview.selectAll();
    assert.ok(document.defaultView.getSelection().toString().includes("First"));
    document.dispatchEvent(new document.defaultView.Event("selectionchange"));
    assert.equal(preview.element.classList.contains("has-selection"), true);
    assert.equal(preview.serialize().scrollTop, scrollTop);
    const dialog = t.mock.method(extra, "showSaveDialog", async () => ({ canceled: true }));
    await lumine.commands.dispatch(preview.element, "markdown-preview:export-to-pdf");
    assert.ok(dialog.mock.callCount() > 0);
    await workspace.attachWindow(extra);
    assert.equal(preview.presentationDocument, workspace.getMainWindow().getDocument());
    assert.equal(preview.element.scrollTop, scrollTop);
    assert.equal(main.stylesByWindow.has(extra), false);
  });

  it("exports from the detached preview without navigating after the main window takes focus", async (t) => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    editor.setText("# Exported Markdown\n");
    const preview = main.createMarkdownPreviewView({ editorId: editor.id });
    await workspace.open(preview);
    await preview.renderMarkdown();
    const extra = await workspace.detachItem(preview);
    const mainWindow = workspace.getMainWindow();
    await extra.focus();
    preview.element.focus();

    const filePath = path.join(temp.mkdirSync("markdown-html-export"), "document.html");
    const dialog = t.mock.method(extra, "showSaveDialog", async () => ({ filePath }));
    const unexpectedDialog = t.mock.method(mainWindow, "showSaveDialog", () => {});
    const notify = t.mock.method(lumine.notifications, "addError");
    const renderGate = Promise.withResolvers();
    const render = t.mock.method(preview, "getHTML", () => renderGate.promise);
    const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
    try {
      await conditionPromise(
        () => render.mock.callCount() > 0,
        "detached HTML export entering rendering",
      );
      await mainWindow.focus();
      editor.getElement().focus();
    } finally {
      renderGate.resolve("<h1>Exported Markdown</h1>");
      await exporting;
    }

    assert.equal(dialog.mock.callCount(), 1);
    assert.equal(unexpectedDialog.mock.callCount(), 0);
    assert.deepEqual(
      notify.mock.calls.map((call) => call.arguments),
      [],
    );
    assert.ok((await fs.readFile(filePath, "utf8")).includes("<h1>Exported Markdown</h1>"));
    assert.equal(workspace.paneForURI(filePath), undefined);
    assert.equal(workspace.paneForItem(preview).getActiveItem(), preview);
    assert.equal(workspace.paneForItem(editor).getActiveItem(), editor);
  });
});
