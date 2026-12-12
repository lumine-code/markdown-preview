const fs = require("node:fs/promises");
const path = require("node:path");
const temp = require("@lumine-code/fs-temp").track();

describe("Markdown preview window presentation", () => {
  let main;
  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
    await lumine.packages.activatePackage("language-gfm");
    main = (await lumine.packages.activatePackage("markdown-preview")).mainModule;
  });
  afterEach(async () => {
    await lumine.packages.deactivatePackage("markdown-preview");
    await lumine.workspace.discardEditorWindows();
  });

  it("tracks the draft across splits and switches the indexed URI only when its source changes", async () => {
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
    const changed = jasmine.createSpy("preview URI");
    const moved = jasmine.createSpy("source path");
    preview.onDidChangeURI(changed);
    preview.onDidChangePath(moved);
    editor.getBuffer().setPath(second);
    expect(moved).toHaveBeenCalledOnceWith(second);
    expect(changed).not.toHaveBeenCalled();
    expect(workspace.getPaneItemForURI(uri)).toBe(preview);

    editor.destroy();
    expect(preview.editor).toBe(split);
    expect(await preview.getMarkdownSource()).toBe("# Draft");
    expect(workspace.getPaneItemForURI(uri)).toBeUndefined();
    expect(workspace.getPaneItemForURI(next)).toBe(preview);

    split.destroy();
    expect(workspace.getPaneItemForURI(next)).toBeUndefined();
    expect(workspace.getPaneItemForURI(`markdown-preview://${second}`)).toBe(preview);
    expect(await preview.getMarkdownSource()).toBe("# Saved");
    expect(preview.serialize().editorId).toBeNull();
    preview.setPath(first);
    expect(workspace.getPaneItemForURI(`markdown-preview://${second}`)).toBeUndefined();
    expect(workspace.getPaneItemForURI(`markdown-preview://${first}`)).toBe(preview);
    expect(changed.calls.allArgs()).toEqual([
      [next],
      [`markdown-preview://${second}`],
      [`markdown-preview://${first}`],
    ]);
  });

  it("toggles the matching preview in the invoking window without walking other panes", async () => {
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
    const scan = spyOn(workspace, "paneForURI").and.callThrough();
    const lookup = spyOn(workspace, "getPaneItemsForURI").and.callThrough();
    expect(main.activePreview(event).view).toBe(local);
    await main.toggle(event);
    expect(local.destroyed).toBeTrue();
    expect(original.destroyed).toBeFalse();
    expect(lookup).toHaveBeenCalledWith(main.uriForEditor(editor));
    expect(scan).not.toHaveBeenCalled();
  });

  it("cancels PDF export when the preview source changes during the dialog", async () => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    const view = main.createMarkdownPreviewView({ editorId: editor.id });
    await workspace.open(view);
    const dialog = Promise.withResolvers();
    spyOn(workspace.getMainWindow(), "showSaveDialog").and.returnValue(dialog.promise);
    const print = spyOn(view, "exportToPDF").and.resolveTo();
    const exporting = main.exportToPDF();
    editor.getBuffer().setPath(path.join(temp.mkdirSync("markdown-renamed"), "source.md"));
    editor.getBuffer().setPath(null);
    dialog.resolve({ filePath: "obsolete.pdf" });
    await exporting;
    expect(print).not.toHaveBeenCalled();
  });

  it("uses the requested pane's source and keeps live Markdown when only another window has it", async () => {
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
    expect(other.getBuffer()).not.toBe(original.getBuffer());

    const paths = spyOn(workspace, "getTextEditorForPath").and.callThrough();
    const ids = spyOn(workspace, "getTextEditorForId").and.callThrough();
    const options = { pane, opener: "markdown-preview", pathKind: "file" };
    const local = await workspace.createItemForURI(filePath, options);
    try {
      expect(local.editor).toBe(other);
      expect(paths).toHaveBeenCalledWith(filePath, { pane });
      expect(ids).toHaveBeenCalledWith(other.id);
    } finally {
      local.destroy();
    }

    const explicit = await workspace.createItemForURI(`markdown-preview://editor/${original.id}`, {
      pane,
    });
    try {
      expect(explicit.editor).toBe(original);
      expect(ids).toHaveBeenCalledWith(String(original.id));
    } finally {
      explicit.destroy();
    }

    other.destroy();
    const remote = await workspace.createItemForURI(filePath, options);
    try {
      expect(remote.editor).toBe(original);
      expect(remote.getPath()).toBe(filePath);
    } finally {
      remote.destroy();
    }
  });

  it("keeps preview styles, selection, scrolling and commands with their window", async () => {
    const workspace = lumine.workspace;
    const editor = await workspace.open();
    editor.setGrammar(lumine.grammars.grammarForScopeName("source.gfm"));
    editor.setText("# First\n" + "A paragraph.\n\n".repeat(80));
    const preview = main.createMarkdownPreviewView({ editorId: editor.id });
    await workspace.open(preview);
    await preview.renderMarkdown();
    const extra = await workspace.detachItem(preview);
    const document = extra.getDocument();
    expect(main.stylesByWindow.get(extra)).not.toBe(main.style);
    expect(document.adoptedStyleSheets).toContain(main.stylesByWindow.get(extra));
    expect(preview.presentationDocument).toBe(document);
    preview.element.style.maxHeight = "100px";
    preview.element.scrollTop = 120;
    const scrollTop = preview.element.scrollTop;
    expect(scrollTop).toBeGreaterThan(0);
    await extra.focus();
    preview.element.focus();
    preview.selectAll();
    expect(document.defaultView.getSelection().toString()).toContain("First");
    document.dispatchEvent(new document.defaultView.Event("selectionchange"));
    expect(preview.element.classList.contains("has-selection")).toBe(true);
    expect(preview.serialize().scrollTop).toBe(scrollTop);
    const dialog = spyOn(extra, "showSaveDialog").and.resolveTo({ canceled: true });
    await lumine.commands.dispatch(preview.element, "markdown-preview:export-to-pdf");
    expect(dialog).toHaveBeenCalled();
    await workspace.attachWindow(extra);
    expect(preview.presentationDocument).toBe(workspace.getMainWindow().getDocument());
    expect(preview.element.scrollTop).toBe(scrollTop);
    expect(main.stylesByWindow.has(extra)).toBe(false);
  });

  it("exports from the detached preview without navigating after the main window takes focus", async () => {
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
    const dialog = spyOn(extra, "showSaveDialog").and.resolveTo({ filePath });
    const unexpectedDialog = spyOn(mainWindow, "showSaveDialog");
    const notify = spyOn(lumine.notifications, "addError").and.callThrough();
    const renderGate = Promise.withResolvers();
    const render = spyOn(preview, "getHTML").and.returnValue(renderGate.promise);
    const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
    try {
      await conditionPromise(() => render.calls.any(), "detached HTML export entering rendering");
      await mainWindow.focus();
      editor.getElement().focus();
    } finally {
      renderGate.resolve("<h1>Exported Markdown</h1>");
      await exporting;
    }

    expect(dialog).toHaveBeenCalledTimes(1);
    expect(unexpectedDialog).not.toHaveBeenCalled();
    expect(notify.calls.allArgs()).toEqual([]);
    expect(await fs.readFile(filePath, "utf8")).toContain("<h1>Exported Markdown</h1>");
    expect(workspace.paneForURI(filePath)).toBeUndefined();
    expect(workspace.paneForItem(preview).getActiveItem()).toBe(preview);
    expect(workspace.paneForItem(editor).getActiveItem()).toBe(editor);
  });
});
