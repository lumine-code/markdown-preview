const isFile = require("./is-file");
const path = require("node:path");
const { CompositeDisposable, Disposable, SourceRequest } = require("lumine");

let MarkdownPreviewView = null;
let renderer = null;

const isMarkdownPreviewView = function (object) {
  if (MarkdownPreviewView == null) {
    MarkdownPreviewView = require("./markdown-preview-view");
  }
  return object instanceof MarkdownPreviewView;
};

// File choices use extensions; the editor commands use configured grammars.
const PREVIEWABLE_EXTENSIONS = ["markdown", "md", "mdown", "mkd", "mkdown", "ron", "txt"];

module.exports = {
  provideNavigationAdapter() {
    return {
      handlesItem: (item) =>
        !!MarkdownPreviewView && item instanceof MarkdownPreviewView && !item.destroyed,
      observeHeaders: (item, callback) => require("./navigation").observeHeaders(item, callback),
      navigateTo: (item, header, options) =>
        require("./navigation").navigateTo(item, header, options),
    };
  },

  provideBackgroundTips() {
    return {
      packageName: "markdown-preview",
      tips: [
        "You can open a live preview of the Markdown file you are editing with {{ 'markdown-preview:toggle' | keystroke }}",
      ],
    };
  },

  activate() {
    this.disposables = new CompositeDisposable();
    this.outputServices = new Set();

    this.stylesByWindow = new Map();
    this.styleText = "";
    this.disposables.add(
      lumine.workspace.observeWindows((window) => {
        const document = window.getDocument();
        const style = new document.defaultView.CSSStyleSheet();
        style.replaceSync(this.styleText);
        document.adoptedStyleSheets = [...document.adoptedStyleSheets, style];
        this.stylesByWindow.set(window, style);
        if (window.isMain()) this.style = style;
        const lease = new CompositeDisposable(
          new Disposable(() => {
            document.adoptedStyleSheets = document.adoptedStyleSheets.filter(
              (sheet) => sheet !== style,
            );
            this.stylesByWindow.delete(window);
            if (this.style === style) this.style = null;
          }),
        );
        lease.add(
          window.onWillDestroy(() => {
            lease.dispose();
            this.disposables.remove(lease);
          }),
        );
        this.disposables.add(lease);
      }),
    );

    const documentCommands = {
      "markdown-preview:toggle": {
        isAvailable: (event) => this.canToggle(event),
        didDispatch: (event) => this.toggle(event),
      },
      "markdown-preview:save-as-html": {
        description: "Write the rendered HTML to a file beside this one.",
        didDispatch: (event) => this.saveAsHTML(event),
      },
      "markdown-preview:export-to-pdf": {
        description: "Write the preview to a PDF beside this file.",
        didDispatch: (event) => this.exportToPDF(event),
      },
    };
    this.disposables.add(
      lumine.commands.add(
        "lumine-text-editor:not([mini]):not(.markdown-preview lumine-text-editor)",
        documentCommands,
      ),
      lumine.commands.add(".markdown-preview", {
        ...documentCommands,
        "core:save-as": (event) => {
          if (!isMarkdownPreviewView(this.commandContext(event).item)) return;
          event.stopPropagation();
          return this.saveAsHTML(event);
        },
      }),
      lumine.commands.add("lumine-text-editor:not([mini])", {
        "markdown-preview:copy-html": {
          description: "Copy the rendered HTML of this file to the clipboard.",
          isAvailable: (event) => {
            const editor = this.commandContext(event).editor;
            return Boolean(editor && editor.getGrammar() !== lumine.grammars.nullGrammar);
          },
          didDispatch: (event) => this.copyHTML(event),
        },
      }),
      lumine.commands.add("lumine-workspace", {
        "markdown-preview:toggle-break-on-single-newline": {
          description: "Render one newline as a line break rather than as a space.",
          checked: () => Boolean(lumine.config.get("markdown-preview.breakOnSingleNewline")),
          didDispatch: () => {
            const keyPath = "markdown-preview.breakOnSingleNewline";
            lumine.config.set(keyPath, !lumine.config.get(keyPath));
          },
        },
        "markdown-preview:toggle-github-style": {
          description: "Style the preview the way GitHub styles a rendered file.",
          checked: () => Boolean(lumine.config.get("markdown-preview.useGitHubStyle")),
          didDispatch: () => {
            const keyPath = "markdown-preview.useGitHubStyle";
            lumine.config.set(keyPath, !lumine.config.get(keyPath));
          },
        },
      }),
    );

    this.disposables.add(
      lumine.config.onDidChange("markdown-preview.grammars", () =>
        lumine.commands.invalidateAvailability(),
      ),
      lumine.config.observe("editor.fontFamily", (fontFamily) => {
        // Theme-based previews follow the editor font. GitHub previews keep
        // GitHub's monospace stack, independently of the editor settings.
        this.styleText = `
          .markdown-preview:not([data-use-github-style]) code {
            font-family: ${fontFamily} !important;
          }
        `;
        for (const style of this.stylesByWindow.values()) style.replaceSync(this.styleText);
      }),
    );

    this.disposables.add(
      lumine.workspace.addPathOpener({
        id: "markdown-preview",
        label: "Markdown Preview",
        canOpen: (uri) =>
          typeof uri === "string" &&
          PREVIEWABLE_EXTENSIONS.includes(path.extname(uri).slice(1).toLowerCase()),
        isDefaultEligible: () => false,
        open: (filePath, { pane = lumine.workspace.getActivePane() } = {}) => {
          const editor = lumine.workspace.getTextEditorForPath(filePath, { pane });
          return this.createMarkdownPreviewView({ filePath, editorId: editor?.id });
        },
        handlesItem: isMarkdownPreviewView,
      }),
      lumine.workspace.addOpener((uriToOpen) => {
        let [protocol, path] = uriToOpen.split("://");
        if (protocol !== "markdown-preview") {
          return;
        }

        try {
          path = decodeURI(path);
        } catch {
          return;
        }

        if (path.startsWith("editor/")) {
          return this.createMarkdownPreviewView({ editorId: path.substring(7) });
        } else {
          return this.createMarkdownPreviewView({ filePath: path });
        }
      }),
    );
  },

  deactivate() {
    if (MarkdownPreviewView != null) {
      for (const item of lumine.workspace.getPaneItems()) {
        if (!(item instanceof MarkdownPreviewView)) continue;
        const pane = lumine.workspace.paneForItem(item);
        if (pane) pane.destroyItem(item);
        else item.destroy();
      }
    }
    this.disposables?.dispose();
    this.disposables = null;
    this.outputServices = null;
  },

  consumeTasks(service) {
    const owner = this.disposables;
    if (!owner || owner.disposed || typeof service?.withOutputLocks !== "function")
      return new Disposable();
    const services = this.outputServices;
    const record = [...services].find((edge) => edge.record.service === service)?.record ?? {
      service,
      controller: new AbortController(),
    };
    const edge = { record };
    const lease = new Disposable(() => {
      services.delete(edge);
      if (![...services].some((entry) => entry.record === record)) record.controller.abort();
      owner.remove(lease);
    });
    services.add(edge);
    owner.add(lease);
    return lease;
  },

  createMarkdownPreviewView(state) {
    if (state.editorId != null || isFile(state.filePath)) {
      if (MarkdownPreviewView == null) {
        MarkdownPreviewView = require("./markdown-preview-view");
      }
      return new MarkdownPreviewView(state);
    }
  },

  commandContext(event) {
    return (
      event?.context ?? {
        pane: lumine.workspace.getActivePane(),
        item: lumine.workspace.getActivePaneItem(),
        editor: lumine.workspace.getActiveTextEditor(),
      }
    );
  },

  canToggle(event) {
    const { item, editor } = this.commandContext(event);
    if (MarkdownPreviewView && item instanceof MarkdownPreviewView) return true;
    return Boolean(
      editor &&
      editor.getGrammar() !== lumine.grammars.nullGrammar &&
      (lumine.config.get("markdown-preview.grammars") || []).includes(
        editor.getGrammar().scopeName,
      ),
    );
  },

  toggle(event) {
    const context = this.commandContext(event);
    if (isMarkdownPreviewView(context.item)) {
      context.pane.destroyItem(context.item);
      return;
    }

    const editor = context.editor;
    if (editor == null) {
      if (context.item) {
        lumine.notifications.addWarning(
          "Activate a Markdown source file before opening its preview.",
        );
      }
      return;
    }
    if (editor.getGrammar() === lumine.grammars.nullGrammar) return;

    const grammars = lumine.config.get("markdown-preview.grammars") || [];
    if (!grammars.includes(editor.getGrammar().scopeName)) {
      // Reachable from an always-visible menu, so it has to say why it declined
      // rather than look broken.
      lumine.notifications.addWarning("Markdown Preview: not a previewable file", {
        detail: `No preview is configured for ${editor.getGrammar().name}.`,
      });
      return;
    }

    const preview = this.previewForEditor(editor, context.pane);
    if (preview) return preview.pane.destroyItem(preview.view);
    return this.addPreviewForEditor(editor, context.pane);
  },

  uriForEditor(editor) {
    return `markdown-preview://editor/${editor.id}`;
  },

  previewForEditor(editor, sourcePane) {
    const workspace = lumine.workspace;
    const window = sourcePane?.getContainer()?.getWindow();
    let first, local;
    for (const view of workspace.getPaneItemsForURI(this.uriForEditor(editor))) {
      if (!isMarkdownPreviewView(view) || view.destroyed) continue;
      const pane = workspace.paneForItem(view);
      if (!pane) continue;
      if (pane === sourcePane) return { pane, view };
      first ??= { pane, view };
      if (window && pane.getContainer()?.getWindow() === window) local ??= { pane, view };
    }
    return local ?? first;
  },

  async addPreviewForEditor(editor, pane = lumine.workspace.paneForItem(editor)) {
    const uri = this.uriForEditor(editor);
    const options = { searchAllPanes: true, pane: pane ?? lumine.workspace.getActivePane() };
    if (lumine.config.get("markdown-preview.openPreviewInSplitPane")) {
      options.split = "right";
      options.activatePane = false;
    }

    await lumine.workspace.open(uri, options);
  },

  async copyHTML(event) {
    const editor = this.commandContext(event).editor;
    if (editor == null || editor.getGrammar() === lumine.grammars.nullGrammar) {
      return;
    }

    if (renderer == null) {
      renderer = require("./renderer");
    }
    const request = new SourceRequest(editor, this.disposables);
    try {
      if (!request.current()) return;
      const text = require("./source-budget").readEditor(editor, { selection: true });
      const html = await request.wait(
        renderer.toHTML(text, editor.getPath(), editor.getGrammar(), { signal: request.signal }),
      );
      if (request.current()) return await lumine.clipboard.write(html);
    } catch (error) {
      if (!request.current()) return;
      lumine.notifications.addError("Could not copy Markdown as HTML", {
        detail: error.message,
        dismissable: true,
      });
    } finally {
      request.dispose();
    }
  },

  observeExport(owner, pane, view, window) {
    const controller = new AbortController();
    const retire = () => controller.abort();
    const request = new CompositeDisposable(
      new Disposable(retire),
      view.onDidDestroy(retire),
      view.onDidChangePath(retire),
      view.onDidChangeURI(retire),
      pane.onDidRemoveItem(({ item }) => {
        if (item === view) retire();
      }),
      pane.onDidChangeWindow(retire),
      pane.onWillDestroy(retire),
      window.onWillDestroy(retire),
    );
    if (view.editor) request.add(view.editor.onDidDestroy(retire));
    owner.add(request);
    return { controller, request };
  },

  async saveAsHTML(event) {
    const owner = this.disposables;
    const workspace = lumine.workspace;
    const { pane, view } = this.activePreview(event);
    const window = pane?.getContainer()?.getWindow();
    if (!window || !view || view.destroyed || view.element.inert || !owner || owner.disposed)
      return;

    const fromPane = this.commandContext(event).pane;
    const focusedWindow = workspace.getFocusedWindow();
    const activation =
      pane.getActiveItem() === view &&
      fromPane?.getContainer()?.getWindow() === window &&
      (!focusedWindow || focusedWindow === window)
        ? workspace.capturePaneActivation(fromPane)
        : null;
    const { controller, request } = this.observeExport(owner, pane, view, window);
    if (activation) request.add(activation);
    if (activation && fromPane !== pane) {
      request.add(
        pane.onDidChangeActiveItem((item) => {
          if (item !== view) activation.dispose();
        }),
      );
    }
    let saved;
    try {
      const { canceled, filePath } = await window.showSaveDialog(view.getSaveDialogOptions());
      if (canceled || !filePath || controller.signal.aborted) return;

      const record = [...this.outputServices].at(-1)?.record;
      const signal = record
        ? AbortSignal.any([controller.signal, record.controller.signal])
        : controller.signal;
      const save = () => view.saveAs(filePath, { signal });
      saved = await (record
        ? record.service.withOutputLocks([path.resolve(filePath)], save, { signal })
        : save());

      // The confirmed file write survives a focus change. The optional open
      // belongs to the invocation and must still be current when presented.
      if (saved && !signal.aborted && activation?.isCurrent()) {
        await workspace.open(filePath, {
          pane,
          activation,
          signal,
          opener: "text-editor",
          preservePending: true,
        });
      }
    } catch (error) {
      if (error?.name === "AbortError" || error?.code === "ABORT_ERR") return;
      lumine.notifications.addError(
        saved ? "Could not open the exported HTML" : "Could not save the Markdown Preview as HTML",
        { detail: error.message, dismissable: true },
      );
    } finally {
      owner.remove(request);
      request.dispose();
    }
  },

  async exportToPDF(event) {
    const owner = this.disposables;
    const { pane, view } = this.activePreview(event);
    if (view == null) {
      // The application menu dispatches this wherever focus happens to be, and
      // an item that was enabled and did nothing needs to say why.
      lumine.notifications.addWarning("Open a Markdown Preview to export it to PDF");
      return;
    }

    const window = pane?.getContainer()?.getWindow();
    if (!window || !owner || owner.disposed || view.destroyed || view.element.inert) return;
    const { controller, request } = this.observeExport(owner, pane, view, window);
    let { signal } = controller;
    try {
      const { canceled, filePath } = await window.showSaveDialog(view.getPDFSaveDialogOptions());
      if (canceled || !filePath || signal.aborted) return;
      const record = [...this.outputServices].at(-1)?.record;
      if (record) signal = AbortSignal.any([signal, record.controller.signal]);
      const print = () => view.exportToPDF(filePath, signal);
      return await (record
        ? record.service.withOutputLocks([path.resolve(filePath)], print, { signal })
        : print());
    } catch (error) {
      if (!signal.aborted && error?.name !== "AbortError") {
        lumine.notifications.addError("Could not export the Markdown Preview to PDF", {
          detail: error?.message,
          dismissable: true,
        });
      }
    } finally {
      owner.remove(request);
      request.dispose();
    }
  },

  // The preview to act on: the one in front if it is a preview, otherwise the
  // one belonging to the markdown editor in front. Returns empty members when
  // neither is on screen, which every caller treats as "nothing to do".
  activePreview(event) {
    const context = this.commandContext(event);
    const activePaneItem = context.item;
    if (isMarkdownPreviewView(activePaneItem)) {
      return { pane: context.pane, view: activePaneItem };
    }

    const editor = context.editor;
    if (editor == null || editor.getGrammar() === lumine.grammars.nullGrammar) {
      return {};
    }

    const grammars = lumine.config.get("markdown-preview.grammars") || [];
    if (!grammars.includes(editor.getGrammar().scopeName)) {
      return {};
    }

    return this.previewForEditor(editor, context.pane) ?? {};
  },
};
