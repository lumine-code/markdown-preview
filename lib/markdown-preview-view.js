const path = require("path");
const morphdom = require("morphdom");

const {
  Emitter,
  Disposable,
  CompositeDisposable,
  SourceRequest,
  waitWithSignal,
  watchFile,
} = require("lumine");
const fs = require("node:fs");

const renderer = require("./renderer");
const resolveFileLink = require("./file-link");

// Only wrappers produced by the core renderer participate. Authored HTML
// can have the same class and TeX label, and TeX alone cannot identify the
// result when an earlier expression has changed a macro.
const mathMarkup = new WeakMap();

function headingId(heading) {
  // Marked assigns the ID directly. Markdown-it puts it on a leading link.
  if (heading.id) return heading.id;
  const link = heading.firstElementChild;
  return link?.classList.contains("anchor") ? link.id : "";
}

// A heading's generated ID changes as the user types. When morphdom cannot
// find a new key it discards unkeyed siblings all the way to the end of the
// document. Give the new heading a local target, leaving moved keys alone.
function prepareHeadingTargets(element, replacement) {
  const selector = ":scope > :is(h1,h2,h3,h4,h5,h6)";
  const next = replacement.querySelectorAll(selector);
  if (!next.length) return;
  const current = element.querySelectorAll(selector);
  if (current.length !== next.length) return;
  let oldIds, newIds;
  for (let i = 0; i < next.length; i++) {
    const before = current[i];
    const after = next[i];
    const oldId = headingId(before);
    const newId = headingId(after);
    if (!oldId.startsWith("user-content-") || !newId.startsWith("user-content-")) continue;
    if (oldId === newId) {
      if (before.localName === after.localName) continue;
    } else {
      oldIds ??= new Set(Array.from(current, headingId));
      newIds ??= new Set(Array.from(next, headingId));
      if (oldIds.has(newId) || newIds.has(oldId)) continue;
    }
    // Retire the old destination so a pending navigation cannot follow its
    // stale label. The normal content pass fills in the new heading.
    before.replaceWith(after.cloneNode(false));
  }
}

// Reconcile the live document without resetting an expanded section when
// only unrelated text changed. An authored open/closed change takes priority.
function patchPreview(element, replacement, defaults, hasDeferredSVG) {
  prepareHeadingTargets(element, replacement);
  morphdom(element, replacement, {
    onNodeAdded: hasDeferredSVG ? mountDeferredSVG : undefined,
    onBeforeElUpdated(current, next) {
      const svg = mathMarkup.get(next);
      if (svg) {
        if (
          current.firstElementChild?.localName === "svg" &&
          mathMarkup.get(current) === svg &&
          current.dataset.tex === next.dataset.tex
        )
          return false;
        if (!next.firstChild) next.innerHTML = svg;
        mathMarkup.set(current, svg);
      } else {
        mathMarkup.delete(current);
      }
      // Avoid walking every inline token again after a small edit in long prose.
      if (
        current.localName === "p" &&
        current.isEqualNode(next) &&
        (!hasDeferredSVG || !next.querySelector(".lumine-math"))
      )
        return false;
      if (current.localName !== "details") return;
      const authored = next.open;
      if (authored !== current.open && defaults.get(current) === authored) {
        const label = current.querySelector(":scope > summary")?.textContent;
        if ((current.id || label) && label === next.querySelector(":scope > summary")?.textContent)
          next.open = current.open;
      }
      defaults.set(current, authored);
    },
    onBeforeNodeDiscarded(node) {
      // Don't discard `lumine-text-editor` elements despite the fact that
      // they don't exist in the new content.
      if (node.nodeName === "LUMINE-TEXT-EDITOR") {
        return false;
      }
    },
  });
}

function mountDeferredSVG(node) {
  const svg = mathMarkup.get(node);
  if (svg && !node.firstChild) node.innerHTML = svg;
}

module.exports = class MarkdownPreviewView {
  static deserialize(params) {
    return new MarkdownPreviewView(params);
  }

  constructor({ editorId, filePath, scrollTop, scrollLeft }) {
    this.editorId = editorId;
    this.filePath = filePath;
    this.pendingScrollTop = scrollTop;
    this.pendingScrollLeft = scrollLeft;
    this.element = document.createElement("div");
    this.element.classList.add("markdown-preview");
    // Links use native hover. Muting list-row highlights on this root would
    // invalidate every paragraph and SVG path on each wheel/pointer change.
    this.element.dataset.scrollHoverScope = "local";
    this.element.tabIndex = -1;
    this.element.setAttribute("role", "document");
    this.element.setAttribute("aria-label", "Markdown preview");
    this.pendingScrollOriginTop = this.element.scrollTop;
    this.pendingScrollOriginLeft = this.element.scrollLeft;

    this.emitter = new Emitter();
    this.loaded = false;
    this.destroyed = false;
    this.disposables = new CompositeDisposable();
    this.fileSubscriptions = new CompositeDisposable();
    this.bindPresentationDocument(this.element.ownerDocument);
    this.fileOperationDepth = 0;
    this.disposables.add(
      lumine.workspace.registerFileDocument({
        owner: this,
        getPath: () => (this.file ? this.filePath : null),
        setPath: (nextPath) => this.setPath(nextPath),
        beginFileOperation: () => {
          this.fileOperationDepth++;
        },
        endFileOperation: () => {
          this.fileOperationDepth--;
          if (!this.destroyed) return this.renderMarkdown();
        },
      }),
    );
    this.editorCache = new renderer.EditorCache();
    this.disclosureDefaults = new WeakMap();
    this.renderGeneration = 0;
    this.currentRender = null;
    this.lifetimeAbortController = new AbortController();
    // Hidden tabs report zero offsets even though Chromium retains their
    // scroll position. Remember both axes for copies and session restores.
    this.element.addEventListener(
      "scroll",
      () => {
        if (this.isPaneInactive() || !this.element.clientHeight) return;
        this.lastVisibleScrollTop = this.element.scrollTop;
        this.lastVisibleScrollLeft = this.element.scrollLeft;
      },
      { passive: true, signal: this.lifetimeAbortController.signal },
    );
    this.registerScrollCommands();
    this.registerLinkHandling();
    if (this.editorId != null) {
      this.resolveEditor(this.editorId);
    } else if (lumine.packages.hasActivatedInitialPackages()) {
      this.subscribeToFilePath(this.filePath);
    } else {
      this.disposables.add(
        lumine.packages.onDidActivateInitialPackages(() => {
          this.subscribeToFilePath(this.filePath);
        }),
      );
    }
  }

  get document() {
    return this.element.ownerDocument;
  }

  getElement() {
    if (!this.paneElement) {
      // Only a neutral pane root can retain its layout between tabs. The
      // document inside still owns focus, commands, selection and scrolling.
      const root = this.document.createElement("div");
      root.className = "markdown-preview-pane";
      root.setAttribute("data-retain-pane-layout", "");
      root.focus = (options) => {
        if (!this.destroyed && !this.isPaneInactive())
          this.element.focus(options ?? { preventScroll: true });
      };
      root.appendChild(this.element);
      this.paneElement = root;
    }
    return this.paneElement;
  }

  isPaneInactive() {
    return this.paneElement?.hasAttribute("data-pane-layout-inactive");
  }

  bindPresentationDocument(document) {
    if (this.presentationDocument === document) return;
    this.presentationSubscriptions?.dispose();
    this.presentationDocument = document;
    const observer = new document.defaultView.ResizeObserver(() => this.restorePendingScroll());
    observer.observe(this.element);
    this.scrollObserver = observer;
    const selectionChanged = () => {
      const selection = document.defaultView.getSelection();
      const selectedNode = selection?.anchorNode;
      this.element.classList.toggle(
        "has-selection",
        Boolean(
          selection &&
          !selection.isCollapsed &&
          selectedNode &&
          (this.element === selectedNode || this.element.contains(selectedNode)),
        ),
      );
    };
    document.addEventListener("selectionchange", selectionChanged);
    this.presentationSubscriptions = new CompositeDisposable(
      new Disposable(() => observer.disconnect()),
      new Disposable(() => document.removeEventListener("selectionchange", selectionChanged)),
    );
    selectionChanged();
  }

  didAttachToWindow({ document }) {
    this.bindPresentationDocument(document);
  }

  prepareWindowChange() {
    this.emitter.emit("will-change-window");
    return this.captureScrollPosition();
  }

  didChangeWindow({ targetWindow, state }) {
    this.bindPresentationDocument(targetWindow.getDocument());
    this.element.scrollTop = state.scrollTop;
    this.element.scrollLeft = state.scrollLeft;
  }

  cancelWindowChange({ state }) {
    this.element.scrollTop = state.scrollTop;
    this.element.scrollLeft = state.scrollLeft;
  }

  serialize() {
    return {
      deserializer: "MarkdownPreviewView",
      filePath: this.getPath() != null ? this.getPath() : this.filePath,
      editorId: this.editorId,
      ...this.captureScrollPosition(),
    };
  }

  copy({ signal } = {}) {
    signal?.throwIfAborted();
    if (this.destroyed) throw new Error("Cannot copy a destroyed Markdown preview");
    return new MarkdownPreviewView({
      editorId: this.editorId,
      filePath: this.getPath() != null ? this.getPath() : this.filePath,
      ...this.captureScrollPosition(),
    });
  }

  captureScrollPosition() {
    if (
      this.lastVisibleScrollTop != null &&
      this.pendingScrollTop == null &&
      this.pendingScrollLeft == null &&
      !this.element.clientHeight
    )
      return { scrollTop: this.lastVisibleScrollTop, scrollLeft: this.lastVisibleScrollLeft };
    return {
      scrollTop:
        this.pendingScrollTop != null && this.element.scrollTop === this.pendingScrollOriginTop
          ? this.pendingScrollTop
          : this.element.scrollTop,
      scrollLeft:
        this.pendingScrollLeft != null && this.element.scrollLeft === this.pendingScrollOriginLeft
          ? this.pendingScrollLeft
          : this.element.scrollLeft,
    };
  }

  restorePendingScroll() {
    if (this.pendingScrollTop == null && this.pendingScrollLeft == null) return;
    if (this.destroyed || !this.element.isConnected || !this.currentRender?.completed) return;
    // Hidden tabs ignore scroll assignments. The resize observer will try
    // again when the pane is actually able to display the copied viewport.
    if (!this.element.clientHeight || !this.element.clientWidth) return;
    if (this.pendingScrollTop != null && this.element.scrollTop === this.pendingScrollOriginTop)
      this.element.scrollTop = this.pendingScrollTop;
    if (this.pendingScrollLeft != null && this.element.scrollLeft === this.pendingScrollOriginLeft)
      this.element.scrollLeft = this.pendingScrollLeft;
    this.pendingScrollTop = null;
    this.pendingScrollLeft = null;
  }

  destroy() {
    if (this.destroyed) return;
    this.editorSubscriptions?.dispose();
    this.fileSubscriptions.dispose();
    this.destroyed = true;
    this.currentRender?.controller.abort();
    this.lifetimeAbortController.abort();
    this.disposables.dispose();
    this.presentationSubscriptions?.dispose();
    this.paneElement?.remove();
    this.element.remove();
    this.editorCache.destroy();
    this.emitter.emit("did-destroy");
    this.emitter.dispose();
  }

  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }

  async getMetadata({ signal } = {}) {
    signal?.throwIfAborted();
    if (this.destroyed) return [];
    const editor = this.editor;
    const source = editor?.getMetadata ? await editor.getMetadata({ signal }) : [];
    signal?.throwIfAborted();
    if (this.destroyed || this.editor !== editor) return [];
    return [
      {
        id: "markdown-preview",
        title: "Markdown Preview",
        rows: [
          { id: "source", label: "Source", value: editor ? "Open editor" : "Saved file" },
          { id: "loaded", label: "Rendered", value: this.loaded },
          {
            id: "parser",
            label: "Parser",
            value: lumine.config.get("markdown-preview.useOriginalParser")
              ? "marked"
              : "markdown-it",
          },
        ],
      },
      ...source.map((section) => ({
        ...section,
        id: `markdown-source:${section.id}`,
        title: `Source ${section.title}`,
      })),
    ];
  }

  onDidChangeMetadata(callback) {
    if (this.destroyed) return new Disposable();
    const subscriptions = new CompositeDisposable();
    let editor = null;
    let sourceSubscription = null;
    const invalidate = () => callback();
    const bindSource = () => {
      if (editor === this.editor) return;
      sourceSubscription?.dispose();
      editor = this.editor;
      sourceSubscription = editor?.onDidChangeMetadata?.(invalidate) ?? null;
    };
    subscriptions.add(
      this.onDidChangeMarkdown(invalidate),
      this.onDidChangePath(invalidate),
      this.onDidChangeTitle(() => {
        bindSource();
        invalidate();
      }),
      lumine.config.onDidChange("markdown-preview.useOriginalParser", invalidate),
      new Disposable(() => sourceSubscription?.dispose()),
      this.onDidDestroy(() => subscriptions.dispose()),
    );
    bindSource();
    return subscriptions;
  }

  registerScrollCommands() {
    if (typeof lumine.scrollbars.createPageScroller === "function") {
      this.scrollNavigation = lumine.scrollbars.bindNavigation(this.element, { stepsOnly: true });
      this.disposables.add(this.scrollNavigation);
    }
    const scrollTo = (top) => {
      this.scrollNavigation?.interrupt();
      this.element.scrollTop = top;
    };
    this.disposables.add(
      lumine.commands.add(this.element, {
        "core:move-up": () =>
          scrollTo(this.element.scrollTop - this.document.body.offsetHeight / 20),
        "core:move-down": () =>
          scrollTo(this.element.scrollTop + this.document.body.offsetHeight / 20),
        "core:page-up": () => scrollTo(this.element.scrollTop - this.element.offsetHeight),
        "core:page-down": () => scrollTo(this.element.scrollTop + this.element.offsetHeight),
        "core:move-to-top": () => scrollTo(0),
        "core:move-to-bottom": () => scrollTo(this.element.scrollHeight),
      }),
    );
  }

  registerLinkHandling() {
    const handleClick = (event) => this.handleLinkClick(event);
    this.element.addEventListener("click", handleClick);
    this.disposables.add(
      new Disposable(() => this.element.removeEventListener("click", handleClick)),
    );
  }

  handleLinkClick(event) {
    const anchor = event.target.closest?.("a[href]");
    if (!anchor || !this.element.contains(anchor)) return;
    if (this.element.inert) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    const href = anchor.getAttribute("href");
    if (href.startsWith("#")) return this.scrollToAnchor(event);

    let target;
    try {
      target = resolveFileLink(href, this.getPath());
    } catch (error) {
      event.preventDefault();
      event.stopPropagation();
      this.showLinkError(error);
      return;
    }
    if (!target) return;

    event.preventDefault();
    event.stopPropagation();
    void this.openLinkedFile(target);
  }

  async openLinkedFile({ filePath, uriFragment }) {
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(this);
    const window = pane?.getContainer()?.getWindow();
    if (!window) return;

    const sourcePath = this.getPath();
    const lifetime = this.lifetimeAbortController.signal;
    const controller = new AbortController();
    const { signal } = controller;
    const subscriptions = new CompositeDisposable();
    let activation;
    const dispose = () => subscriptions.dispose();
    const finish = () => {
      if (this.linkedFileOpen === request) this.linkedFileOpen = null;
      try {
        activation?.dispose();
      } finally {
        dispose();
      }
    };
    const retire = () => {
      controller.abort();
      finish();
    };
    const previous = this.linkedFileOpen;
    const request = { retire };
    this.linkedFileOpen = request;
    const current = () =>
      this.linkedFileOpen === request &&
      !signal.aborted &&
      !lifetime.aborted &&
      !this.destroyed &&
      this.getPath() === sourcePath &&
      !pane.isDestroyed() &&
      !window.isDestroyed() &&
      pane.getContainer()?.getWindow() === window &&
      workspace.paneForItem(this) === pane;
    try {
      previous?.retire();
      if (!current()) return;
      if (pane.getActiveItem() === this) activation = workspace.capturePaneActivation(pane);
      lifetime.addEventListener("abort", retire, { once: true });
      subscriptions.add(
        new Disposable(() => lifetime.removeEventListener("abort", retire)),
        pane.onDidRemoveItem(({ item }) => {
          if (item === this) retire();
        }),
        pane.onDidChangeWindow(retire),
        pane.onWillDestroy(retire),
        window.onWillDestroy(retire),
        this.emitter.on("will-change-window", retire),
        this.onDidChangePath(retire),
        pane.onDidAddItem(({ item }) => {
          const openedPath = item.getPath?.() ?? item.getURI?.() ?? item.getUri?.();
          if (typeof openedPath === "string" && path.relative(openedPath, filePath) === "") {
            // This open can replace the preview if it was a pending tab.
            dispose();
          }
        }),
      );
      if (this.editor) subscriptions.add(this.editor.onDidChangePath(retire));
      const stat = await require("node:fs").promises.stat(filePath);
      if (!current()) return;
      if (!stat.isFile()) throw new Error(`The link target is not a file: ${filePath}`);
      // The captured pane still owns the file request if focus moved during
      // stat. Keep that open in the background without replacing its preview.
      const presentation = activation?.isCurrent()
        ? { activation, pending: true }
        : { activateItem: false, activatePane: false, preservePending: true };
      await workspace.open(filePath, { pane, signal, uriFragment, ...presentation });
    } catch (error) {
      if (current()) this.showLinkError(error);
    } finally {
      finish();
    }
  }

  showLinkError(error) {
    lumine.notifications.addWarning("Unable to open Markdown link", {
      detail: error.message,
      persistent: true,
    });
  }

  // Lumine's global link handler prevents native fragment navigation.
  scrollToAnchor(event) {
    const anchor = event.target.closest('a[href^="#"]');
    if (anchor == null) return;

    let id = anchor.getAttribute("href").slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {
      // Fall back to the raw fragment.
    }
    if (!id) return;

    // Footnote links contain the complete target ID. Other links prefer the
    // generated heading ID when it matches their fragment.
    const isFootnote = anchor.matches("[data-footnote-ref], [data-footnote-backref]");
    const render = this.currentRender;
    if (render?.opening) {
      // The target may be in the part still being typeset. A newer click
      // or a user scroll takes precedence over that pending navigation.
      event.preventDefault();
      // Even an existing target can be clamped by the temporary end of
      // the opening. Align it again once its full scroll range is known.
      this.revealAnchor(id, isFootnote);
      render.anchor = {
        id,
        isFootnote,
        top: this.element.scrollTop,
        left: this.element.scrollLeft,
      };
    } else if (this.revealAnchor(id, isFootnote)) event.preventDefault();
  }

  revealAnchor(id, isFootnote) {
    const headingTarget = isFootnote
      ? null
      : this.element.querySelector(`[id="${CSS.escape(`user-content-${id}`)}"]`);
    const target = headingTarget ?? this.element.querySelector(`[id="${CSS.escape(id)}"]`);
    if (target == null) return false;
    require("./navigation").navigateTo(this, { node: target }, { focus: false });
    return true;
  }

  onDidChangeTitle(callback) {
    return this.emitter.on("did-change-title", callback);
  }

  onDidChangeMarkdown(callback) {
    return this.emitter.on("did-change-markdown", callback);
  }

  subscribeToFilePath(filePath) {
    this.observeFilePath(filePath);
    this.handleEvents();
    return this.renderMarkdown();
  }

  observeFilePath(filePath) {
    const previousURI = this.getURI();
    const previousPath = this.getPath();
    this.#retireSource();
    this.editorSubscriptions?.dispose();
    this.editorSubscriptions = null;
    this.editor = null;
    this.editorId = null;
    this.fileSubscriptions.dispose();
    this.fileSubscriptions = new CompositeDisposable();
    this.filePath = filePath;
    const file = watchFile(filePath);
    this.file = file;
    const reconcile = () => {
      if (this.file === file && !this.destroyed && !this.fileOperationDepth) this.renderMarkdown();
    };
    this.fileSubscriptions.add(
      file,
      file.onDidChange(reconcile),
      file.onDidInvalidate(reconcile),
      file.onDidError((error) => console.error("Unable to watch Markdown preview", error)),
    );
    this.sourceChanged(previousURI, previousPath);
  }

  setPath(nextPath) {
    if (nextPath === this.filePath) return;
    this.observeFilePath(nextPath);
    if (!this.fileOperationDepth) this.renderMarkdown();
  }

  #retireSource() {
    this.currentRender?.controller.abort();
    this.linkedFileOpen?.retire();
    // A retained relative link still belongs to the old document.
    if (this.loaded) this.element.inert = true;
    this.disclosureDefaults = new WeakMap();
  }

  sourceChanged(previousURI, previousPath) {
    const uri = this.getURI();
    if (uri !== previousURI) this.emitter.emit("did-change-uri", uri);
    const filePath = this.getPath();
    if (filePath !== previousPath) this.emitter.emit("did-change-path", filePath);
    this.emitter.emit("did-change-title");
  }

  onDidChangeURI(callback) {
    return this.emitter.on("did-change-uri", callback);
  }

  onDidChangePath(callback) {
    return this.emitter.on("did-change-path", callback);
  }

  resolveEditor(editorId) {
    const resolve = () => {
      const editor = lumine.workspace.getTextEditorForId(editorId);
      if (editor) this.observeEditor(editor);
      else if (this.filePath) this.subscribeToFilePath(this.filePath);
      else this.renderMarkdown();
    };

    if (lumine.packages.hasActivatedInitialPackages()) {
      resolve();
    } else {
      this.disposables.add(lumine.packages.onDidActivateInitialPackages(resolve));
    }
  }

  observeEditor(editor) {
    const previousURI = this.getURI();
    const previousPath = this.getPath();
    this.editorSubscriptions?.dispose();
    this.editor = editor;
    this.editorId = editor.id;
    this.filePath = undefined;
    const buffer = editor.getBuffer();
    const saved = () => {
      if (!lumine.config.get("markdown-preview.liveUpdate")) this.sourceEdited();
    };
    this.editorSubscriptions = new CompositeDisposable(
      editor.onDidDestroy(() => {
        // A surviving split still owns the live draft. A different buffer
        // opened at the same path does not.
        const [split] = lumine.workspace.getTextEditorsForBuffer(buffer);
        if (split) return this.observeEditor(split);
        const filePath = editor.getPath();
        if (filePath) return this.subscribeToFilePath(filePath);
        this.#retireSource();
        this.editorSubscriptions.dispose();
        this.editor = null;
        if (!this.loaded) this.showError(new Error("The source editor was closed."));
        this.emitter.emit("did-change-title");
      }),
      editor.onDidChangeGrammar(() => this.renderMarkdown()),
      editor.onDidChangePath(() => {
        this.#retireSource();
        this.emitter.emit("did-change-path", editor.getPath());
        this.emitter.emit("did-change-title");
        this.renderMarkdown();
      }),
      buffer.onDidChangeText(() => {
        const render = this.currentRender;
        if (render && !render.completed && render.revision !== buffer.getTextRevision()) {
          render.controller.abort();
        }
      }),
      buffer.onDidStopChanging(() => {
        if (
          !this.loading &&
          !this.element.inert &&
          !lumine.config.get("markdown-preview.liveUpdate")
        )
          return;
        // A preview opened or explicitly refreshed during the debounce has
        // already requested this exact buffer revision.
        if (
          this.currentRender &&
          this.isCurrentRender(this.currentRender) &&
          (this.loaded || this.loading)
        )
          return;
        this.sourceEdited();
      }),
      buffer.onDidSave(saved),
      buffer.onDidReload(saved),
    );
    this.sourceChanged(previousURI, previousPath);
    this.handleEvents();
    return this.renderMarkdown();
  }

  async sourceEdited() {
    const workspace = lumine.workspace;
    const pane = workspace.paneForItem(this);
    const sourcePane = workspace.getActivePane();
    if (!pane || pane.getActiveItem() === this || pane === sourcePane) return this.renderMarkdown();

    // The user can visit a different tab or pane and return before the render
    // finishes. Update the hidden document without undoing that choice.
    const activation = workspace.capturePaneActivation(sourcePane);
    const selection = pane.onDidChangeActiveItem(() => activation.dispose());
    try {
      const rendering = this.renderMarkdown();
      const render = this.currentRender;
      if (!render) return;
      await waitWithSignal(rendering, render.controller.signal, () => undefined);
      if (
        this.isCurrentRender(render) &&
        activation.isCurrent() &&
        !pane.isDestroyed() &&
        workspace.paneForItem(this) === pane
      )
        pane.activateItem(this);
    } finally {
      selection.dispose();
      activation.dispose();
    }
  }

  handleEvents() {
    if (this.eventsHandled) return;
    this.eventsHandled = true;
    let timer;
    // Grammar and editor preferences affect embedded code editors only.
    // A completed prose document can stay intact, including its selection.
    const needsCodeRefresh = () =>
      !this.loaded || !this.currentRender?.completed || this.editorCache.editorsByPre.size > 0;
    const refreshCode = () => {
      if (needsCodeRefresh()) this.renderMarkdown();
    };
    const scheduleRender = () => {
      clearTimeout(timer);
      if (needsCodeRefresh()) timer = setTimeout(refreshCode, 250);
    };
    this.disposables.add(
      lumine.grammars.onDidAddGrammar(scheduleRender),
      lumine.grammars.onDidUpdateGrammar(scheduleRender),
      lumine.grammars.onDidRemoveGrammar(scheduleRender),
      new Disposable(() => clearTimeout(timer)),
    );

    this.disposables.add(
      lumine.commands.add(this.element, {
        "core:copy": (event) => {
          event.stopPropagation();
          return this.copyToClipboard();
        },
        "markdown-preview:select-all": {
          description: "Select the whole preview rather than the file behind it.",
          didDispatch: () => {
            this.selectAll();
          },
        },
        "markdown-preview:zoom-in": {
          description: "Make the preview a tenth larger.",
          didDispatch: () => {
            const zoomLevel = parseFloat(
              this.document.defaultView.getComputedStyle(this.element).zoom,
            );
            this.element.style.zoom = zoomLevel + 0.1;
          },
        },
        "markdown-preview:zoom-out": {
          description: "Make the preview a tenth smaller.",
          didDispatch: () => {
            const zoomLevel = parseFloat(
              this.document.defaultView.getComputedStyle(this.element).zoom,
            );
            this.element.style.zoom = zoomLevel - 0.1;
          },
        },
        "markdown-preview:reset-zoom": {
          description: "Put the preview back to its unzoomed size.",
          didDispatch: () => {
            this.element.style.zoom = 1;
          },
        },
      }),
    );

    const changeHandler = () => this.sourceEdited();
    this.disposables.add(
      lumine.config.onDidChange("markdown-preview.breakOnSingleNewline", changeHandler),
      lumine.config.onDidChange("markdown-preview.renderMath", changeHandler),
      lumine.config.onDidChange("markdown-preview.useOriginalParser", changeHandler),
      lumine.config.onDidChange("markdown-preview.allowUnsafeProtocols", changeHandler),
      lumine.config.onDidChange("editor.softWrap", refreshCode),
      lumine.config.onDidChange("editor.showInvisibles", refreshCode),
      lumine.config.onDidChange("editor.tabLength", refreshCode),
    );

    this.disposables.add(
      lumine.config.observe("markdown-preview.gitHubStyleMode", (gitHubStyleMode) => {
        this.gitHubStyleMode = gitHubStyleMode;
        if (this.useGitHubStyle) {
          this.element.setAttribute("data-use-github-style", gitHubStyleMode);
          if (this.currentRender) this.renderMarkdown();
        }
      }),
    );

    this.disposables.add(
      lumine.config.observe("markdown-preview.useGitHubStyle", (useGitHubStyle) => {
        this.useGitHubStyle = useGitHubStyle;
        if (useGitHubStyle) {
          this.element.setAttribute("data-use-github-style", this.gitHubStyleMode);
        } else {
          this.element.removeAttribute("data-use-github-style");
        }
        if (this.currentRender) this.renderMarkdown();
      }),
    );
  }

  renderMarkdown() {
    if (this.destroyed) return Promise.resolve();

    this.currentRender?.controller.abort();
    if (this.editor?.getGrammar() === lumine.grammars.nullGrammar) {
      this.currentRender = null;
      this.loading = false;
      this.loaded = false;
      this.element.inert = false;
      this.element.classList.remove("loading");
      this.element.textContent = "Preview paused. Select a grammar for the source to resume.";
      this.emitter.emit("clear-outline");
      this.editorCache.destroy();
      return Promise.resolve();
    }
    const render = {
      generation: ++this.renderGeneration,
      controller: new AbortController(),
      revision: this.editor?.getBuffer().getTextRevision(),
    };
    this.currentRender = render;
    render.promise = this.renderMarkdownGeneration(render).then(() => {
      // A caller awaiting a render needs the settled DOM even when a grammar,
      // configuration or filesystem event superseded that particular render.
      if (!this.destroyed && this.currentRender !== render) return this.currentRender?.promise;
    });
    return render.promise;
  }

  async renderMarkdownGeneration(render) {
    if (!this.loaded) {
      this.showLoading();
    }

    let source;
    try {
      const { signal } = render.controller;
      source = await waitWithSignal(this.getMarkdownSource({ signal }), signal);
    } catch (reason) {
      if (this.isCurrentRender(render)) this.showError({ message: reason });
      return;
    }

    if (!this.isCurrentRender(render) || source == null) return;

    if (!this.loaded) {
      // If we haven't loaded yet, defer before we render the Markdown for the
      // first time. This allows the pane to appear and to display the loading
      // indicator. Otherwise the first render happens before the pane is even
      // visible. This doesn't slow anything down; it just shifts the work
      // around so that the pane appears earlier in the cycle.
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (!this.isCurrentRender(render)) return;
    }

    return this.renderMarkdownText(source, render);
  }

  isCurrentRender(render) {
    return (
      !this.destroyed &&
      !render.controller.signal.aborted &&
      (!this.editor || render.revision === this.editor.getBuffer().getTextRevision()) &&
      this.currentRender?.generation === render.generation
    );
  }

  async getMarkdownSource({ signal } = {}) {
    signal?.throwIfAborted();
    const { file, filePath, editor } = this;
    const budget = require("./source-budget");
    if (file && filePath) {
      // Subscribe before the authoritative read so initial rendering cannot
      // miss a write in an asynchronous watcher-start gap.
      await waitWithSignal(
        file.ready.catch(() => {}),
        signal,
      );
      if (this.file !== file) return;
      try {
        const source = await budget.readFile(filePath, { signal });
        return this.file === file ? source : undefined;
      } catch (error) {
        if (this.file !== file) return;
        if (error?.code === "ENOENT")
          throw new Error(`${path.basename(filePath)} could not be found`, { cause: error });
        throw error;
      }
    }
    if (!editor) throw new Error("No editor found");
    return budget.readEditor(editor);
  }

  async getHTML({ signal: requestSignal } = {}) {
    if (
      this.destroyed ||
      this.element.inert ||
      this.editor?.getGrammar() === lumine.grammars.nullGrammar
    )
      return;
    const subscriptions = new CompositeDisposable();
    const pathChange = new AbortController();
    subscriptions.add(this.onDidChangePath(() => pathChange.abort()));
    const request = this.editor && new SourceRequest(this.editor, subscriptions);
    this.disposables.add(subscriptions);
    const delivery = AbortSignal.any(
      [pathChange.signal, request?.signal, requestSignal].filter(Boolean),
    );
    // The renderer still finishes serializing its fallback when the view is
    // destroyed. Publication callers also tie delivery to the view lifetime.
    const signal = AbortSignal.any([this.lifetimeAbortController.signal, delivery]);
    try {
      const source = await waitWithSignal(this.getMarkdownSource({ signal }), signal);
      if (source == null || signal.aborted) return;
      const html = await waitWithSignal(
        renderer.toHTML(source, this.getPath(), this.getGrammar(), { signal }),
        delivery,
      );
      if (!delivery.aborted && (!request || request.current())) return html;
    } catch (error) {
      if (!signal.aborted) throw error;
    } finally {
      this.disposables.remove(subscriptions);
      subscriptions.dispose();
    }
  }

  prepareBlocks(fragment) {
    // Keep focus styling local to GitHub links and retain disclosure state.
    const selector = this.useGitHubStyle ? "details, a[class], a[data-md-link-class]" : "details";
    for (const node of fragment.querySelectorAll(selector)) {
      if (node.localName === "details") this.disclosureDefaults.set(node, node.open);
      else node.toggleAttribute("data-md-link-class", node.hasAttribute("class"));
    }
  }

  showOpening(render, first, count) {
    const port = this.element;
    if (
      count < 128 ||
      this.loaded ||
      !this.isCurrentRender(render) ||
      port.firstChild ||
      !port.isConnected ||
      port.inert ||
      this.isPaneInactive() ||
      this.pendingScrollTop ||
      this.pendingScrollLeft
    )
      return;

    const fragment = first.getRootNode();
    const { signal } = render.controller;
    const discard = () => {
      render.opening();
      port.replaceChildren();
      port.classList.add("loading");
    };
    const finish = () => {
      signal.removeEventListener("abort", discard);
      port.removeAttribute("aria-busy");
      render.opening = null;
    };

    let stoppedAtCode = false;
    const append = (next, limit = Infinity) => {
      if (!this.isCurrentRender(render) || this.isPaneInactive() || !port.isConnected) return;
      // Only append complete top-level blocks. In particular a table must
      // already have all its cells before the browser measures its columns.
      const opening = first.ownerDocument.createDocumentFragment();
      while (fragment.firstChild && opening.childElementCount < limit) {
        const block = fragment.firstChild;
        if (block.contains(next)) break;
        // A code fence needs its editor and the surrounding document.
        if (block.matches?.("pre") || block.querySelector?.("pre")) {
          stoppedAtCode = true;
          break;
        }
        opening.appendChild(block);
      }
      if (!opening.childElementCount) {
        fragment.prepend(opening);
        return;
      }
      this.prepareBlocks(opening);
      if (!render.opening) {
        render.opening = finish;
        signal.addEventListener("abort", discard, { once: true });
        port.setAttribute("aria-busy", "true");
        port.classList.remove("loading");
      }
      port.appendChild(opening);
    };

    append(first, 64);
    if (stoppedAtCode) return;

    // Sample movement only when another batch is ready. Avoid laying out
    // distant tables and SVGs during a gesture. A short bound still lets
    // continuous scrolling make progress and the worker run one batch ahead.
    let lastTop = 0;
    const publish = (next, waits = 0) => {
      if (
        stoppedAtCode ||
        !this.isCurrentRender(render) ||
        this.isPaneInactive() ||
        !port.isConnected
      )
        return;
      if (render.opening) {
        const top = port.scrollTop;
        const moved = lastTop !== top;
        lastTop = top;
        if (port.scrollHeight - top > 3 * port.clientHeight) {
          // A preview can move out of an auxiliary window before the task runs.
          const delay = moved && waits < 5 ? 48 : 0;
          return globalThis.scheduler.postTask(
            delay ? () => publish(next, waits + 1) : () => append(next),
            { signal, priority: "background", delay },
          );
        }
      }
      append(next);
    };
    return (next) => publish(next);
  }

  async renderMarkdownText(text, render) {
    if (!this.isCurrentRender(render)) return;
    // Never edit the previous document's live fences while preparing a different source.
    const replacing = this.element.inert;
    const cache = replacing ? new renderer.EditorCache() : this.editorCache;
    try {
      const { signal } = render.controller;
      // For edits morphdom can reuse the previous SVG without parsing a duplicate.
      const patching = !replacing && this.loaded && Boolean(this.element.firstChild);
      let existing;
      let index = 0;
      let hasDeferredSVG = false;
      const deferSVG = (wrapper, svg) => {
        mathMarkup.set(wrapper, svg);
        if (!patching) return false;
        // This is a hint only. Parse new content in the detached, cancellable
        // pass. The actual match is checked again by morphdom because a
        // structural edit can move a formula to another parent.
        existing ??= this.element.querySelectorAll(".lumine-math");
        if (mathMarkup.get(existing[index++]) !== svg) return false;
        hasDeferredSVG = true;
        return true;
      };
      const [domFragment, done] = await waitWithSignal(
        renderer.toDOMFragment(text, this.getPath(), this.getGrammar(), cache, {
          signal,
          deferSVG,
          onPending: this.loaded
            ? undefined
            : (first, count) => this.showOpening(render, first, count),
        }),
        signal,
      );

      if (!this.isCurrentRender(render)) return;

      this.prepareBlocks(domFragment);
      const initial = Boolean(render.opening) || !this.element.firstChild;
      let prepared = false;
      const next = initial
        ? domFragment
        : replacing
          ? this.document.createDocumentFragment()
          : this.element.cloneNode(false);
      if (!initial) {
        next.appendChild(domFragment);
        // A first set of fences can settle off-screen without disturbing the
        // accepted document. Existing code editors must stay on their PREs.
        if (
          this.loaded &&
          !cache.editorsByPre.size &&
          next.querySelector("pre") &&
          (replacing || !this.element.querySelector("pre"))
        ) {
          const discard = () => cache.destroy();
          signal.addEventListener("abort", discard, { once: true });
          try {
            await waitWithSignal(done(next), signal);
            prepared = true;
          } finally {
            signal.removeEventListener("abort", discard);
          }
        }
      }
      if (!this.isCurrentRender(render)) return;
      // Reading the scrollport after a hidden patch forces Chromium to lay
      // out the entire skipped document. Its retained box already keeps
      // both offsets, even for an edit before the next scroll event.
      const position = this.isPaneInactive() ? null : this.captureScrollPosition();
      if (render.opening) {
        render.opening();
        this.element.appendChild(next);
      } else if (initial || replacing) {
        const previous = this.editorCache;
        this.element.replaceChildren(next);
        this.editorCache = cache;
        if (previous !== cache) previous.destroy();
      } else patchPreview(this.element, next, this.disclosureDefaults, hasDeferredSVG);
      this.element.classList.remove("loading");
      this.element.inert = false;
      this.loading = false;
      this.loaded = true;
      const renderedScrollTop = initial || !position ? 0 : this.element.scrollTop;
      const renderedScrollLeft = initial || !position ? 0 : this.element.scrollLeft;
      this.pendingScrollOriginTop = renderedScrollTop;
      this.pendingScrollOriginLeft = renderedScrollLeft;

      // The sanitized PREs already contain the complete code. Give the first
      // large preview a paint opportunity before mounting syntax editors.
      if (
        initial &&
        text.length >= 65536 &&
        this.element.isConnected &&
        this.element.querySelector("pre")
      ) {
        await this.document.defaultView.scheduler.yield();
      }
      if (!prepared) await waitWithSignal(done(this.element), signal);
      if (!this.isCurrentRender(render)) return;
      this.emitter.emit("did-change-markdown");
      if (!this.isCurrentRender(render)) return;
      render.completed = true;
      if (
        render.anchor &&
        !this.isPaneInactive() &&
        this.element.scrollTop === render.anchor.top &&
        this.element.scrollLeft === render.anchor.left
      ) {
        this.revealAnchor(render.anchor.id, render.anchor.isFootnote);
        return;
      }
      if (this.pendingScrollTop != null || this.pendingScrollLeft != null) {
        this.restorePendingScroll();
      } else if (position && !this.isPaneInactive()) {
        if (
          position.scrollTop !== renderedScrollTop &&
          this.element.scrollTop === renderedScrollTop
        )
          this.element.scrollTop = position.scrollTop;
        if (
          position.scrollLeft !== renderedScrollLeft &&
          this.element.scrollLeft === renderedScrollLeft
        )
          this.element.scrollLeft = position.scrollLeft;
      }
    } catch (error) {
      if (this.isCurrentRender(render)) this.showError(error);
    } finally {
      render.opening?.();
      if (cache !== this.editorCache) cache.destroy();
    }
  }

  getTitle() {
    if (this.file != null && this.getPath() != null) {
      return `${path.basename(this.getPath())} Preview`;
    } else if (this.editor != null) {
      return `${this.editor.getTitle()} Preview`;
    } else {
      return "Markdown Preview";
    }
  }

  getIconName() {
    return "markdown";
  }

  getURI() {
    return this.editorId == null
      ? `markdown-preview://${this.filePath}`
      : `markdown-preview://editor/${this.editorId}`;
  }

  getPath() {
    return this.editor ? this.editor.getPath() : this.filePath;
  }

  getGrammar() {
    return this.editor != null ? this.editor.getGrammar() : undefined;
  }

  getDocumentStyleSheets() {
    // This function exists so we can stub it
    return [...this.document.styleSheets, ...this.document.adoptedStyleSheets];
  }

  getTextEditorStyles() {
    return lumine.styles
      .getStyleElements()
      .filter((styleElement) => styleElement.context === "lumine-text-editor")
      .map((styleElement) => styleElement.textContent);
  }

  // The preview's rules are written against the active theme's custom
  // properties, but those are declared on `:root` by the theme's own
  // stylesheets — which `getMarkdownPreviewCSS` does not collect, because their
  // selectors say nothing about `.markdown-preview`. In a document of its own
  // every one of them is undefined, so each declaration that reads one is
  // invalid at computed-value time: table borders vanish and every themed color
  // falls back to the browser default.
  //
  // So resolve the ones the stylesheet actually references, against this
  // preview, and ship their values alongside it.
  resolveThemeVariables(css) {
    const names = new Set();
    for (const [, name] of css.matchAll(/var\(\s*(--[\w-]+)/g)) {
      names.add(name);
    }

    const computed = this.document.defaultView.getComputedStyle(this.element);
    const declarations = [];
    for (const name of [...names].sort()) {
      const value = computed.getPropertyValue(name).trim();
      if (value) declarations.push(`  ${name}: ${value};`);
    }

    return declarations.length > 0 ? `:root {\n${declarations.join("\n")}\n}\n` : "";
  }

  getMarkdownPreviewCSS() {
    const markdownPreviewRules = [];
    const ruleRegExp = /\.markdown-preview/;
    const cssUrlRegExp = /url\(lumine:\/\/markdown-preview\/assets\/(.*)\)/;

    const collectRules = (rules) => {
      const collected = [];
      for (const rule of rules) {
        if (rule.selectorText?.match(ruleRegExp)) {
          collected.push(rule.cssText);
        } else if (rule.cssRules) {
          const children = collectRules(rule.cssRules);
          if (children.length) {
            const prelude = rule.cssText.slice(0, rule.cssText.indexOf("{"));
            collected.push(`${prelude}{\n${children.join("\n")}\n}`);
          }
        }
      }
      return collected;
    };

    for (const stylesheet of this.getDocumentStyleSheets()) {
      // Cross-origin sheets need not be readable. Local package and user
      // sheets still form the export even when a remote sheet is present.
      try {
        markdownPreviewRules.push(...collectRules(stylesheet.cssRules ?? stylesheet.rules ?? []));
      } catch (error) {
        if (error.name !== "SecurityError") throw error;
      }
    }

    // Restore the link selector for standalone HTML without live preview markers.
    return markdownPreviewRules
      .concat(this.getTextEditorStyles())
      .join("\n")
      .replaceAll("a:not([data-md-link-class])", "a:not([class])")
      .replace(/lumine-text-editor/g, "pre.editor-colors")
      .replace(/:host/g, ".host") // Remove shadow-dom :host selector causing problem on FF
      .replace(cssUrlRegExp, function (_match, assetsName, _offset, _string) {
        // base64 encode assets
        const assetPath = path.join(__dirname, "../assets", assetsName);
        const originalData = fs.readFileSync(assetPath, "binary");
        const base64Data = Buffer.from(originalData, "binary").toString("base64");
        return `url('data:image/jpeg;base64,${base64Data}')`;
      });
  }

  showError(result) {
    this.loading = false;
    this.loaded = false;
    this.element.inert = false;
    this.editorCache.destroy();
    this.element.textContent = "";
    this.element.classList.remove("loading");
    const h2 = this.document.createElement("h2");
    h2.textContent = "Previewing Markdown Failed";
    this.element.appendChild(h2);
    this.emitter.emit("clear-outline");
    if (result) {
      const h3 = this.document.createElement("h3");
      h3.textContent = result.message;
      this.element.appendChild(h3);
    }
  }

  showLoading() {
    this.loading = true;
    this.element.classList.add("loading");
  }

  selectAll() {
    if (this.loading || this.element.inert) {
      return;
    }

    const selection = this.document.defaultView.getSelection();
    selection.removeAllRanges();
    const range = this.document.createRange();
    range.selectNodeContents(this.element);
    selection.addRange(range);
  }

  async copyToClipboard() {
    if (this.destroyed || (this.loading && !this.currentRender?.opening) || this.element.inert) {
      return;
    }

    const selection = this.document.defaultView.getSelection();
    const selectedText = lumine.tools.markdown.getSelectionText(selection);
    const selectedNode = selection.baseNode;

    // Use default copy event handler if there is selected text inside this view
    if (
      selectedText &&
      selectedNode != null &&
      (this.element === selectedNode || this.element.contains(selectedNode))
    ) {
      lumine.clipboard.write(selectedText);
    } else if (!this.loading) {
      try {
        const signal = this.lifetimeAbortController.signal;
        const html = await this.getHTML({ signal });
        if (html != null && !signal.aborted) lumine.clipboard.write(html);
      } catch (error) {
        lumine.notifications.addError("Copying Markdown as HTML failed", {
          persistent: true,
          detail: error.message,
        });
      }
    }
  }

  getSaveDialogOptions() {
    let defaultPath = this.getPath();
    if (defaultPath) {
      defaultPath += ".html";
    } else {
      let projectPath;
      defaultPath = "untitled.md.html";
      if ((projectPath = lumine.project.getPaths()[0])) {
        defaultPath = path.join(projectPath, defaultPath);
      }
    }

    return { defaultPath };
  }

  getPDFSaveDialogOptions() {
    const sourcePath = this.getPath();
    let defaultPath = "untitled.pdf";

    if (sourcePath) {
      // The PDF replaces the markdown extension rather than following it, the
      // way the HTML export does: `notes.md.pdf` reads as an accident.
      const { dir, name } = path.parse(sourcePath);
      defaultPath = path.join(dir, `${name}.pdf`);
    } else {
      const projectPath = lumine.project.getPaths()[0];
      if (projectPath) defaultPath = path.join(projectPath, defaultPath);
    }

    return { defaultPath, filters: [{ name: "PDF", extensions: ["pdf"] }] };
  }

  // The rendered preview as a document that stands on its own: the preview's
  // stylesheet is inlined and the renderer has already turned every asset into
  // a data URI, so nothing here resolves against this window. Both the HTML and
  // the PDF export are built from it, which is what keeps the two in step.
  //
  // Returns `null` when the preview has not finished loading, having said so.
  async buildStandaloneDocument({ signal } = {}) {
    signal?.throwIfAborted();
    if (this.editor?.getGrammar() === lumine.grammars.nullGrammar) return null;
    if (this.loading) {
      lumine.notifications.addWarning(
        "Please wait until the Markdown Preview has finished loading before saving",
      );
      return null;
    }

    const filePath = this.getPath();
    let title = "Markdown to HTML";
    if (filePath) {
      title = path.parse(filePath).name;
    }

    const htmlBody = await this.getHTML({ signal });
    signal?.throwIfAborted();
    if (htmlBody == null) return null;
    const css = this.getMarkdownPreviewCSS();

    // Mirror the live preview's attribute rather than always writing the mode:
    // the base stylesheet hangs off `.markdown-preview:not([data-use-github-style])`,
    // so spelling the attribute out when GitHub style is off — which is what
    // `gitHubStyleMode` reports as "auto" — matched that `:not()` against a
    // present attribute and dropped every base rule from the this.document.
    const gitHubStyle = this.element.getAttribute("data-use-github-style");
    const gitHubStyleAttribute =
      gitHubStyle == null ? "" : ` data-use-github-style="${gitHubStyle}"`;

    // The preview scales its text from the editor window's UI typography.
    // A standalone body otherwise scales from the browser's defaults, changing
    // every descendant em/percentage size even though its variables survived.
    const typography = this.document.defaultView.getComputedStyle(this.element);
    // Typed OM retains a unitless line-height as a number. CSSOM's resolved
    // pixel value would instead become a fixed height inherited by every child.
    const lineHeight = this.element.computedStyleMap?.().get("line-height")?.toString();
    const typographyStyle =
      `font-size: ${typography.fontSize}; font-family: ${typography.fontFamily}; ` +
      (lineHeight ? `line-height: ${lineHeight};` : "");
    const typographyAttribute = typographyStyle
      .replaceAll("&", "&amp;")
      .replaceAll('"', "&quot;")
      .replaceAll("<", "&lt;");
    const rootTypography = `:root { font-size: ${this.document.defaultView.getComputedStyle(this.document.documentElement).fontSize}; }\n`;

    return (
      `\
<!DOCTYPE html>
<html>
  <head>
      <meta charset="utf-8" />
      <title>${title}</title>
      <style>${rootTypography}${this.resolveThemeVariables(css)}${css}</style>
  </head>
  <body class='markdown-preview'${gitHubStyleAttribute} style="${typographyAttribute}">${htmlBody}</body>
</html>` + "\n"
    ); // Ensure trailing newline
  }

  async saveAs(htmlFilePath, { signal: requestSignal } = {}) {
    const lifetime = this.lifetimeAbortController.signal;
    const signal = requestSignal ? AbortSignal.any([requestSignal, lifetime]) : lifetime;
    try {
      const html = await this.buildStandaloneDocument({ signal });
      signal.throwIfAborted();
      if (html == null) return false;

      await require("./write-html")(htmlFilePath, html, signal);
      return true;
    } catch (error) {
      if (signal.aborted && (error === signal.reason || error?.code === "ABORT_ERR")) return false;
      throw error;
    }
  }

  // Printing happens in the main process, in a window of its own — printing
  // this one would capture the tree view and the tabs along with the preview.
  async exportToPDF(pdfFilePath, requestSignal) {
    const lifetime = this.lifetimeAbortController.signal;
    const signal = requestSignal ? AbortSignal.any([requestSignal, lifetime]) : lifetime;
    signal.throwIfAborted();
    const html = await this.buildStandaloneDocument({ signal });
    if (html == null) return;
    signal.throwIfAborted();

    const { outcome, error } = await lumine.application.printToPDF(html, pdfFilePath, {
      printBackground: true,
      preferCSSPageSize: true,
    });

    if (outcome !== "success") throw new Error(error?.message);

    return pdfFilePath;
  }
};
