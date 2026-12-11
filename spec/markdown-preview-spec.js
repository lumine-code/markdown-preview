const path = require("path");
const fs = require("@lumine-code/fs-plus");
const temp = require("@lumine-code/fs-temp").track();

describe("Markdown Preview", function () {
  let preview = null;
  let MarkdownPreviewView;

  beforeEach(async () => {
    const fixturesPath = path.join(__dirname, "fixtures");
    const tempPath = temp.mkdirSync("lumine");
    fs.copySync(fixturesPath, tempPath);
    lumine.project.setPaths([tempPath]);

    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.views.getView(lumine.workspace));

    await lumine.packages.activatePackage("markdown-preview");
    MarkdownPreviewView = require("../lib/markdown-preview-view");

    await lumine.packages.activatePackage("language-gfm");

    spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
  });

  const expectPreviewInSplitPane = async () => {
    await conditionPromise(() => lumine.workspace.getCenter().getPanes().length === 2);
    await conditionPromise(
      () => (preview = lumine.workspace.getCenter().getPanes()[1].getActiveItem()),
      "markdown preview to be created",
    );
    await conditionPromise(
      () => !preview.element.classList.contains("loading"),
      "preview to finish loading",
    );

    expect(preview).toBeInstanceOf(MarkdownPreviewView);
    expect(preview.getPath()).toBe(lumine.workspace.getActivePaneItem().getPath());
  };

  describe("when a preview has not been created for the file", function () {
    it("displays a markdown preview in a split pane", async () => {
      await lumine.workspace.open("subdir/file.markdown");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      const [editorPane] = lumine.workspace.getCenter().getPanes();
      expect(editorPane.getItems()).toHaveLength(1);
      expect(editorPane.isActive()).toBe(true);
    });

    it("keeps the pane selected while a split preview was opening", async () => {
      const workspace = lumine.workspace;
      const editor = await workspace.open("subdir/file.markdown");
      const source = workspace.paneForItem(editor);
      const unrelated = source.splitDown({ activate: false });
      const uri = `markdown-preview://editor/${editor.id}`;
      const entered = Promise.withResolvers();
      const gate = Promise.withResolvers();
      const open = workspace.open.bind(workspace);
      spyOn(workspace, "open").and.callFake(async (target, options) => {
        if (target === uri) {
          entered.resolve();
          await gate.promise;
        }
        return open(target, options);
      });

      const opening = lumine.commands.dispatch(editor.getElement(), "markdown-preview:toggle");
      try {
        await Promise.race([
          entered.promise,
          Promise.resolve(opening).then(() => {
            throw new Error("The preview open did not reach the workspace");
          }),
        ]);
        unrelated.activate();
      } finally {
        gate.resolve();
        await opening;
      }

      const destination = workspace.paneForURI(uri);
      expect(destination.getActiveItem()).toBeInstanceOf(MarkdownPreviewView);
      expect(destination).not.toBe(source);
      expect(source.getActiveItem()).toBe(editor);
      expect(workspace.getActivePane()).toBe(unrelated);
    });

    it("activates a same-pane preview through one workspace activation", async () => {
      const workspace = lumine.workspace;
      lumine.config.set("markdown-preview.openPreviewInSplitPane", false);
      const editor = await workspace.open("subdir/file.markdown");
      const pane = workspace.paneForItem(editor);
      const activate = spyOn(pane, "activate").and.callThrough();

      await lumine.commands.dispatch(editor.getElement(), "markdown-preview:toggle");

      expect(pane.getActiveItem()).toBeInstanceOf(MarkdownPreviewView);
      expect(pane.getItems()).toContain(editor);
      expect(workspace.getActivePane()).toBe(pane);
      expect(activate).toHaveBeenCalledTimes(1);
    });

    describe("when the editor's path does not exist", function () {
      it("splits the current pane to the right with a markdown preview for the file", async () => {
        await lumine.workspace.open("new.markdown");
        lumine.commands.dispatch(
          lumine.workspace.getActiveTextEditor().getElement(),
          "markdown-preview:toggle",
        );
        await expectPreviewInSplitPane();
      });
    });

    describe("when the editor does not have a path", function () {
      it("splits the current pane to the right with a markdown preview for the file", async () => {
        await lumine.packages.activatePackage("language-text");
        await lumine.workspace.open("");
        lumine.commands.dispatch(
          lumine.workspace.getActiveTextEditor().getElement(),
          "markdown-preview:toggle",
        );
        await expectPreviewInSplitPane();
      });
    });

    describe("when the path contains a space", function () {
      it("renders the preview", async () => {
        await lumine.workspace.open("subdir/file with space.md");
        lumine.commands.dispatch(
          lumine.workspace.getActiveTextEditor().getElement(),
          "markdown-preview:toggle",
        );
        await expectPreviewInSplitPane();
      });
    });

    describe("when the path contains accented characters", function () {
      it("renders the preview", async () => {
        await lumine.workspace.open("subdir/áccéntéd.md");
        lumine.commands.dispatch(
          lumine.workspace.getActiveTextEditor().getElement(),
          "markdown-preview:toggle",
        );
        await expectPreviewInSplitPane();
      });
    });
  });

  describe("when a preview has been created for the file", function () {
    beforeEach(async () => {
      await lumine.workspace.open("subdir/file.markdown");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();
    });

    it("closes the existing preview when toggle is triggered a second time on the editor", async () => {
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );

      const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
      expect(editorPane.isActive()).toBe(true);
      expect(previewPane.getActiveItem()).toBeUndefined();
    });

    it("closes the existing preview when toggle is triggered on it and it has focus", async () => {
      const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      lumine.commands.dispatch(editorPane.getActiveItem().getElement(), "markdown-preview:toggle");
      expect(previewPane.getActiveItem()).toBeUndefined();
    });

    it("dispatches workspace configuration commands once from inside the preview", async () => {
      const keyPath = "markdown-preview.breakOnSingleNewline";
      const initialValue = lumine.config.get(keyPath);

      await lumine.commands.dispatch(
        preview.element,
        "markdown-preview:toggle-break-on-single-newline",
      );

      expect(lumine.config.get(keyPath)).toBe(!initialValue);
    });

    it("destroys open previews and removes its adopted stylesheet on deactivation", async () => {
      const mainModule = lumine.packages.getActivePackage("markdown-preview").mainModule;
      const style = mainModule.style;
      expect(document.adoptedStyleSheets).toContain(style);

      await lumine.packages.deactivatePackage("markdown-preview");

      expect(preview.destroyed).toBe(true);
      expect(lumine.workspace.getPaneItems()).not.toContain(preview);
      expect(document.adoptedStyleSheets).not.toContain(style);
    });

    describe("when the editor is modified", function () {
      it("re-renders the preview", async () => {
        spyOn(preview, "showLoading");

        const markdownEditor = lumine.workspace.getActiveTextEditor();
        markdownEditor.setText("Hey!");

        await conditionPromise(() => preview.element.textContent.includes("Hey!"));

        expect(preview.showLoading).not.toHaveBeenCalled();
      });

      it("invokes ::onDidChangeMarkdown listeners", async () => {
        let listener;
        const markdownEditor = lumine.workspace.getActiveTextEditor();
        preview.onDidChangeMarkdown((listener = jasmine.createSpy("didChangeMarkdownListener")));

        markdownEditor.setText("Hey!");

        await conditionPromise(
          () => listener.calls.count() > 0,
          "::onDidChangeMarkdown handler to be called",
        );
      });

      describe("when the preview is in the active pane but is not the active item", function () {
        it("re-renders the preview but does not make it active", async () => {
          const markdownEditor = lumine.workspace.getActiveTextEditor();
          const previewPane = lumine.workspace.getCenter().getPanes()[1];
          previewPane.activate();

          await lumine.workspace.open();

          markdownEditor.setText("Hey!");

          await conditionPromise(() => preview.element.textContent.includes("Hey!"));

          expect(previewPane.isActive()).toBe(true);
          expect(previewPane.getActiveItem()).not.toBe(preview);
        });
      });

      describe("when the preview is not the active item and not in the active pane", function () {
        it("re-renders the preview and makes it active", async () => {
          const markdownEditor = lumine.workspace.getActiveTextEditor();
          const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
          await lumine.workspace.copyPaneItem(previewPane.getActiveItem(), {
            sourcePane: previewPane,
            splitDirection: "right",
          });
          previewPane.activate();

          await lumine.workspace.open();

          editorPane.activate();
          markdownEditor.setText("Hey!");

          await conditionPromise(() => preview.element.textContent.includes("Hey!"));

          expect(editorPane.isActive()).toBe(true);
          expect(previewPane.getActiveItem()).toBe(preview);
        });
      });

      describe("when the liveUpdate config is set to false", function () {
        it("only re-renders the markdown when the editor is saved, not when the contents are modified", async () => {
          lumine.config.set("markdown-preview.liveUpdate", false);

          const didStopChangingHandler = jasmine.createSpy("didStopChangingHandler");
          lumine.workspace
            .getActiveTextEditor()
            .getBuffer()
            .onDidStopChanging(didStopChangingHandler);
          lumine.workspace.getActiveTextEditor().setText("ch ch changes");

          await conditionPromise(() => didStopChangingHandler.calls.count() > 0);

          expect(preview.element.textContent).not.toMatch("ch ch changes");
          lumine.workspace.getActiveTextEditor().save();

          await conditionPromise(() => preview.element.textContent.includes("ch ch changes"));
        });
      });
    });

    describe("when the original preview is split", function () {
      it("renders another preview in the new split pane", async () => {
        const previewPane = lumine.workspace.getCenter().getPanes()[1];
        await lumine.workspace.copyPaneItem(previewPane.getActiveItem(), {
          sourcePane: previewPane,
          splitDirection: "right",
        });

        expect(lumine.workspace.getCenter().getPanes()).toHaveLength(3);

        await conditionPromise(
          () => (preview = lumine.workspace.getCenter().getPanes()[2].getActiveItem()),
          "split markdown preview to be created",
        );

        expect(preview).toBeInstanceOf(MarkdownPreviewView);
        expect(preview.getPath()).toBe(lumine.workspace.getActivePaneItem().getPath());
      });
    });

    describe("when the editor is destroyed", function () {
      beforeEach(() => lumine.workspace.getCenter().getPanes()[0].destroyActiveItem());

      it("falls back to using the file path", async () => {
        lumine.workspace.getCenter().getPanes()[1].activate();
        expect(preview.file.path).toBe(lumine.workspace.getActivePaneItem().getPath());
      });

      it("retargets an editor move and continues to update the preview", async () => {
        let listener;
        const titleChangedCallback = jasmine.createSpy("titleChangedCallback");

        // The fallback file watcher arms asynchronously; wait for it before
        // mutating the file so the first change is observed.
        await preview.file.ready;

        expect(preview.getTitle()).toBe("file.markdown Preview");
        preview.onDidChangeTitle(titleChangedCallback);
        const rename = {
          oldPath: preview.getPath(),
          newPath: path.join(path.dirname(preview.getPath()), "file2.md"),
          isDirectory: false,
        };
        const move = lumine.workspace.beginFileMove([rename]);
        await move.ready;
        fs.renameSync(rename.oldPath, rename.newPath);
        await move.complete([rename]);

        await conditionPromise(() => preview.getTitle() === "file2.md Preview", "title to update");

        expect(titleChangedCallback).toHaveBeenCalled();

        spyOn(preview, "showLoading");

        // The watch was re-pointed at the renamed file; wait for the new
        // watcher to arm before writing to it.
        await preview.file.ready;

        fs.writeFileSync(preview.getPath(), "Hey!");

        await conditionPromise(
          () => preview.element.textContent.includes("Hey!"),
          "contents to update",
        );

        expect(preview.showLoading).not.toHaveBeenCalled();

        preview.onDidChangeMarkdown((listener = jasmine.createSpy("didChangeMarkdownListener")));

        fs.writeFileSync(preview.getPath(), "Hey!");

        await conditionPromise(
          () => listener.calls.count() > 0,
          "::onDidChangeMarkdown handler to be called",
        );
      });

      it("allows a new split pane of the preview to be created", async () => {
        const previewPane = lumine.workspace.getCenter().getPanes()[1];
        await lumine.workspace.copyPaneItem(previewPane.getActiveItem(), {
          sourcePane: previewPane,
          splitDirection: "right",
        });

        expect(lumine.workspace.getCenter().getPanes()).toHaveLength(3);

        await conditionPromise(
          () => (preview = lumine.workspace.getCenter().getPanes()[2].getActiveItem()),
          "split markdown preview to be created",
        );

        expect(preview).toBeInstanceOf(MarkdownPreviewView);
        expect(preview.getPath()).toBe(lumine.workspace.getActivePaneItem().getPath());
      });
    });
  });

  describe("when the markdown preview view is requested by file URI", function () {
    it("opens a preview editor and watches the file for changes", async () => {
      await lumine.workspace.open(
        `markdown-preview://${lumine.project.getDirectories()[0].resolve("subdir/file.markdown")}`,
      );

      preview = lumine.workspace.getActivePaneItem();
      expect(preview).toBeInstanceOf(MarkdownPreviewView);

      spyOn(preview, "renderMarkdownText");
      await preview.file.ready;
      fs.appendFileSync(preview.getPath(), "\nexternal change\n");

      await conditionPromise(
        () => preview.renderMarkdownText.calls.count() > 0,
        "markdown to be re-rendered after file changed",
      );
    });
  });

  describe("when the editor's grammar it not enabled for preview", function () {
    it("does not open the markdown preview", async () => {
      lumine.config.set("markdown-preview.grammars", []);

      await lumine.workspace.open("subdir/file.markdown");

      spyOn(lumine.workspace, "open").and.callThrough();
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      expect(lumine.workspace.open).not.toHaveBeenCalled();
    });
  });

  describe("when the editor moves the file", function () {
    it("updates the preview's title", async () => {
      const titleChangedCallback = jasmine.createSpy("titleChangedCallback");

      await lumine.workspace.open("subdir/file.markdown");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );

      await expectPreviewInSplitPane();

      // The preview follows its editor's explicit document move.
      await lumine.workspace.getActiveTextEditor().getBuffer().getFileWatchStartPromise();

      expect(preview.getTitle()).toBe("file.markdown Preview");
      preview.onDidChangeTitle(titleChangedCallback);
      const oldPath = lumine.workspace.getActiveTextEditor().getPath();
      const newPath = path.join(path.dirname(oldPath), "file2.md");
      const rename = { oldPath, newPath, isDirectory: false };
      const move = lumine.workspace.beginFileMove([rename]);
      await move.ready;
      fs.renameSync(oldPath, newPath);
      await move.complete([rename]);

      await conditionPromise(() => preview.getTitle() === "file2.md Preview");

      expect(titleChangedCallback).toHaveBeenCalled();
    });
  });

  describe("when the URI opened does not have a markdown-preview protocol", function () {
    it("does not throw an error trying to decode the URI (regression)", async () => {
      await lumine.workspace.open("%");

      expect(lumine.workspace.getActiveTextEditor()).toBeTruthy();
    });
  });

  describe("markdown-preview:toggle", function () {
    beforeEach(async () => {
      await lumine.workspace.open("code-block.md");
    });

    it("requires its editor or preview scope and a configured grammar", async () => {
      lumine.config.set("markdown-preview.grammars", ["source.weird-md"]);
      const commands = lumine.commands
        .findCommands({ target: lumine.workspace.getElement() })
        .map((command) => command.name);
      expect(commands).not.toContain("markdown-preview:toggle");
      expect(
        lumine.commands.canDispatch(
          lumine.workspace.getActiveTextEditor().element,
          "markdown-preview:toggle",
        ),
      ).toBe(false);
    });

    it("previews an editor whose grammar is in `markdown-preview.grammars`", async () => {
      lumine.config.set("markdown-preview.grammars", ["source.gfm"]);
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().element,
        "markdown-preview:toggle",
      );

      await conditionPromise(() => lumine.workspace.getCenter().getPanes()[1]?.getActiveItem());
      expect(
        lumine.workspace.getCenter().getPanes()[1].getActiveItem() instanceof MarkdownPreviewView,
      ).toBe(true);
    });

    it("disables dispatch when the grammar is not in the list", async () => {
      lumine.config.set("markdown-preview.grammars", ["source.weird-md"]);
      const warnings = [];
      lumine.notifications.onDidAddNotification((notification) => warnings.push(notification));

      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().element,
        "markdown-preview:toggle",
      );

      expect(warnings.length).toBe(0);
    });
  });

  describe("the Markdown Preview file opener", function () {
    it("offers a manual choice for each supported extension", () => {
      for (const name of [
        "a.markdown",
        "a.md",
        "a.mdown",
        "a.mkd",
        "a.mkdown",
        "a.ron",
        "a.txt",
        "a.MD",
      ]) {
        const filePath = path.join(lumine.project.getPaths()[0], name);
        const choice = lumine.workspace
          .getAvailablePathOpeners(filePath)
          .find(({ id }) => id === "markdown-preview");
        expect(choice).toBeDefined();
        expect(choice.isDefault).toBe(false);
      }
      for (const name of ["a.js", "a.mdx", "md"]) {
        expect(
          lumine.workspace
            .getAvailablePathOpeners(path.join(lumine.project.getPaths()[0], name))
            .some(({ id }) => id === "markdown-preview"),
        ).toBe(false);
      }
    });

    it("opens the chosen file separately from its text editor and reuses its preview", async () => {
      const filePath = path.join(lumine.project.getPaths()[0], "subdir", "simple.md");
      const editor = await lumine.workspace.open(filePath);
      const item = await lumine.workspace.open(filePath, {
        opener: "markdown-preview",
        searchAllPanes: true,
      });
      expect(item).toBeInstanceOf(MarkdownPreviewView);
      expect(item.getPath()).toBe(filePath);
      expect(item.editor).toBe(editor);
      expect(
        await lumine.workspace.open(filePath, { opener: "markdown-preview", searchAllPanes: true }),
      ).toBe(item);
      expect(
        await lumine.workspace.open(filePath, { opener: "text-editor", searchAllPanes: true }),
      ).toBe(editor);
    });
  });

  describe("when markdown-preview:copy-html is triggered", function () {
    it("copies the HTML to the clipboard", async () => {
      await lumine.workspace.open("subdir/simple.md");

      await lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:copy-html",
      );

      // Windows' clipboard normalizes line endings to CRLF on the round-trip.
      expect(lumine.clipboard.read().replace(/\r\n/g, "\n")).toBe(`\
<p><em>italic</em></p>
<p><strong>bold</strong></p>
<p>encoding \u2192 issue</p>\
`);

      lumine.workspace.getActiveTextEditor().setSelectedBufferRange([
        [0, 0],
        [1, 0],
      ]);

      await lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:copy-html",
      );

      expect(lumine.clipboard.read()).toBe(`\
<p><em>italic</em></p>\
`);
    });

    describe("code block tokenization", function () {
      beforeEach(async () => {
        await lumine.packages.activatePackage(
          path.dirname(require.resolve("language-ruby/package.json")),
        );

        await lumine.packages.activatePackage("markdown-preview");

        await lumine.workspace.open("subdir/file.markdown");

        await lumine.commands.dispatch(
          lumine.workspace.getActiveTextEditor().getElement(),
          "markdown-preview:copy-html",
        );

        preview = document.createElement("div");
        preview.innerHTML = lumine.clipboard.read();
      });

      describe("when the code block's fence name has a matching grammar", function () {
        it("tokenizes the code block with the grammar", async () => {
          expect(preview.querySelector("pre span.entity.name.function.ruby")).toBeDefined();
        });
      });

      describe("when the code block's fence name doesn't have a matching grammar", function () {
        it("does not tokenize the code block", async () => {
          const block = preview.querySelector("pre.lang-kombucha");
          expect(block.textContent).toContain("drink-that-stuff:");
          expect(block.querySelectorAll('[class*="syntax--"]').length).toBe(0);
        });
      });

      describe("when the code block contains empty lines", function () {
        it("doesn't remove the empty lines", async () => {
          expect(preview.querySelector("pre.lang-python").children.length).toBe(6);
          expect(preview.querySelector("pre.lang-python div:nth-child(2)").textContent.trim()).toBe(
            "",
          );
          expect(preview.querySelector("pre.lang-python div:nth-child(4)").textContent.trim()).toBe(
            "",
          );
          expect(preview.querySelector("pre.lang-python div:nth-child(5)").textContent.trim()).toBe(
            "",
          );
        });
      });
    });
  });

  describe("sanitization", function () {
    it("removes script tags and attributes that commonly contain inline scripts", async () => {
      await lumine.workspace.open("subdir/evil.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.innerHTML).toBe(`\
<p>hello</p>


<img>
world\
`);
    });

    it("remove any <!doctype> tag on markdown files", async () => {
      await lumine.workspace.open("subdir/doctype-tag.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.innerHTML).toBe("<p>content</p>");
    });
  });

  describe("when the markdown contains an <html> tag", function () {
    it("does not throw an exception", async () => {
      await lumine.workspace.open("subdir/html-tag.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.innerHTML).toBe("content");
    });
  });

  describe("when the markdown contains a <pre> tag", function () {
    it("does not throw an exception", async () => {
      await lumine.workspace.open("subdir/pre-tag.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.querySelector("lumine-text-editor")).toBeDefined();
    });
  });

  describe("when there is an image with a relative path and no directory", function () {
    it("does not alter the image src", async () => {
      for (let projectPath of lumine.project.getPaths()) {
        lumine.project.removePath(projectPath);
      }

      const filePath = path.join(temp.mkdirSync("lumine"), "bar.md");
      fs.writeFileSync(filePath, "![rel path](/foo.png)");

      await lumine.workspace.open(filePath);

      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.innerHTML).toBe(`\
<p><img src="/foo.png" alt="rel path"></p>\
`);
    });
  });

  describe("GitHub style markdown preview", function () {
    beforeEach(() => lumine.config.set("markdown-preview.useGitHubStyle", false));

    it("renders markdown using the default style when GitHub styling is disabled", async () => {
      await lumine.workspace.open("subdir/simple.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.getAttribute("data-use-github-style")).toBeNull();
    });

    it("renders markdown using the GitHub styling when enabled", async () => {
      lumine.config.set("markdown-preview.useGitHubStyle", true);

      await lumine.workspace.open("subdir/simple.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.getAttribute("data-use-github-style")).toBe("auto");
    });

    it("updates the rendering style immediately when the configuration is changed", async () => {
      await lumine.workspace.open("subdir/simple.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      expect(preview.element.getAttribute("data-use-github-style")).toBeNull();

      lumine.config.set("markdown-preview.useGitHubStyle", true);
      expect(preview.element.getAttribute("data-use-github-style")).not.toBeNull();

      lumine.config.set("markdown-preview.useGitHubStyle", false);
      expect(preview.element.getAttribute("data-use-github-style")).toBeNull();
    });
  });

  describe("when markdown-preview:save-as-html is triggered", function () {
    beforeEach(async () => {
      await lumine.workspace.open("subdir/simple.markdown");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();
    });

    it("saves the HTML when it is triggered and the editor has focus", async () => {
      const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
      editorPane.activate();

      const outputPath = temp.path({ suffix: ".html" });
      expect(fs.existsSync(outputPath)).toBe(false);

      spyOn(preview, "getSaveDialogOptions").and.returnValue({
        defaultPath: outputPath,
      });
      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.callFake((options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      await lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:save-as-html",
      );

      expect(fs.existsSync(outputPath)).toBe(true);
      expect(lumine.workspace.paneForURI(outputPath)).toBe(previewPane);
    });

    it("saves the HTML when it is triggered and the preview pane has focus", async () => {
      const [, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      const outputPath = temp.path({ suffix: ".html" });
      expect(fs.existsSync(outputPath)).toBe(false);

      spyOn(preview, "getSaveDialogOptions").and.returnValue({
        defaultPath: outputPath,
      });
      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.callFake((options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      await lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");

      expect(fs.existsSync(outputPath)).toBe(true);
      expect(lumine.workspace.paneForURI(outputPath)).toBe(previewPane);
    });

    it("keeps a completed export on disk without navigating after focus changes during rendering", async () => {
      const workspace = lumine.workspace;
      const [, previewPane] = workspace.getCenter().getPanes();
      const unrelatedPane = previewPane.splitDown({ activate: false });
      const unrelated = await workspace.open("subdir/file.txt", {
        pane: unrelatedPane,
        activatePane: false,
      });
      previewPane.activate();

      const outputPath = temp.path({ suffix: ".html" });
      const html = "<!DOCTYPE html><p>Exported Markdown</p>\n";
      spyOn(workspace.getMainWindow(), "showSaveDialog").and.resolveTo({ filePath: outputPath });
      const renderGate = Promise.withResolvers();
      const render = spyOn(preview, "buildStandaloneDocument").and.returnValue(renderGate.promise);
      const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
      try {
        await conditionPromise(() => render.calls.any(), "HTML export entering rendering");
        unrelatedPane.activate();
      } finally {
        renderGate.resolve(html);
        await exporting;
      }

      expect(fs.readFileSync(outputPath, "utf8")).toBe(html);
      expect(workspace.getActivePane()).toBe(unrelatedPane);
      expect(unrelatedPane.getActiveItem()).toBe(unrelated);
      expect(workspace.paneForURI(outputPath)).toBeUndefined();
      expect(previewPane.getActiveItem()).toBe(preview);
    });

    it("preserves a pane selected during the core save dialog", async () => {
      const workspace = lumine.workspace;
      const [editorPane, previewPane] = workspace.getCenter().getPanes();
      const editor = editorPane.getActiveItem();
      previewPane.activate();

      const outputPath = temp.path({ suffix: ".html" });
      const dialogGate = Promise.withResolvers();
      const dialog = spyOn(workspace.getMainWindow(), "showSaveDialog").and.returnValue(
        dialogGate.promise,
      );
      const exporting = lumine.commands.dispatch(preview.element, "core:save-as");
      try {
        await conditionPromise(() => dialog.calls.any(), "HTML export entering the save dialog");
        editorPane.activate();
      } finally {
        dialogGate.resolve({ filePath: outputPath });
        await exporting;
      }

      expect(fs.isFileSync(outputPath)).toBe(true);
      expect(workspace.getActivePane()).toBe(editorPane);
      expect(editorPane.getActiveItem()).toBe(editor);
      expect(workspace.paneForURI(outputPath)).toBeUndefined();
      expect(previewPane.getActiveItem()).toBe(preview);
    });

    it("cancels the optional open if the source pane changes after the file commit", async () => {
      const workspace = lumine.workspace;
      const [editorPane, previewPane] = workspace.getCenter().getPanes();
      previewPane.activate();
      const outputPath = temp.path({ suffix: ".html" });
      spyOn(workspace.getMainWindow(), "showSaveDialog").and.resolveTo({ filePath: outputPath });
      const openingGate = Promise.withResolvers();
      const open = workspace.open.bind(workspace);
      const opening = spyOn(workspace, "open").and.callFake(async (target, options) => {
        if (target === outputPath) await openingGate.promise;
        return open(target, options);
      });

      const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
      try {
        await conditionPromise(() => opening.calls.any(), "HTML export entering workspace.open");
        expect(fs.isFileSync(outputPath)).toBe(true);
        editorPane.activate();
      } finally {
        openingGate.resolve();
        await exporting;
      }

      expect(workspace.getActivePane()).toBe(editorPane);
      expect(workspace.paneForURI(outputPath)).toBeUndefined();
      expect(previewPane.getActiveItem()).toBe(preview);
    });

    it("cancels an unfinished export when its preview is closed", async () => {
      const workspace = lumine.workspace;
      const [, previewPane] = workspace.getCenter().getPanes();
      previewPane.activate();
      const outputPath = temp.path({ suffix: ".html" });
      spyOn(workspace.getMainWindow(), "showSaveDialog").and.resolveTo({ filePath: outputPath });
      const renderGate = Promise.withResolvers();
      const render = spyOn(preview, "buildStandaloneDocument").and.returnValue(renderGate.promise);
      const notify = spyOn(lumine.notifications, "addError");

      const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
      try {
        await conditionPromise(() => render.calls.any(), "HTML export entering rendering");
        await previewPane.destroyItem(preview);
      } finally {
        renderGate.resolve("<!DOCTYPE html><p>Exported Markdown</p>\n");
        await exporting;
      }

      expect(render.calls.argsFor(0)[0].signal.aborted).toBe(true);
      expect(fs.existsSync(outputPath)).toBe(false);
      expect(notify).not.toHaveBeenCalled();
    });

    it("reports a failed write and preserves the previous destination", async () => {
      const workspace = lumine.workspace;
      const [, previewPane] = workspace.getCenter().getPanes();
      previewPane.activate();
      const directory = temp.mkdirSync("markdown-html-export");
      const outputPath = path.join(directory, "document.html");
      fs.writeFileSync(outputPath, "previous document\n");
      spyOn(workspace.getMainWindow(), "showSaveDialog").and.resolveTo({ filePath: outputPath });
      const asyncFilesystem = require("node:fs/promises");
      const rename = asyncFilesystem.rename;
      spyOn(asyncFilesystem, "rename").and.callFake((source, destination) => {
        if (destination === outputPath) return Promise.reject(new Error("simulated write failure"));
        return rename(source, destination);
      });
      const notify = spyOn(lumine.notifications, "addError");

      await lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");

      expect(fs.readFileSync(outputPath, "utf8")).toBe("previous document\n");
      expect(fs.readdirSync(directory)).toEqual(["document.html"]);
      expect(workspace.paneForURI(outputPath)).toBeUndefined();
      expect(notify).toHaveBeenCalledOnceWith("Could not save the Markdown Preview as HTML", {
        detail: "simulated write failure",
        dismissable: true,
      });
    });
  });

  describe("when markdown-preview:export-to-pdf is triggered", function () {
    beforeEach(async () => {
      await lumine.workspace.open("subdir/simple.markdown");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();
    });

    it("prints the standalone document the HTML export would have written", async () => {
      const [editorPane] = lumine.workspace.getCenter().getPanes();
      editorPane.activate();

      const outputPath = temp.path({ suffix: ".pdf" });
      spyOn(preview, "getPDFSaveDialogOptions").and.returnValue({ defaultPath: outputPath });
      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.callFake((options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      const printToPDF = spyOn(lumine.application, "printToPDF").and.returnValue(
        Promise.resolve({ outcome: "success", result: outputPath }),
      );

      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:export-to-pdf",
      );

      await conditionPromise(() => printToPDF.calls.count() > 0);

      const [html, filePath] = printToPDF.calls.argsFor(0);
      expect(filePath).toBe(outputPath);
      expect(html).toContain("<!DOCTYPE html>");
      expect(html).toContain("class='markdown-preview'");
      // The preview's own stylesheet rides along, which is the whole point of
      // printing this document rather than the window it is displayed in.
      expect(html).toContain("<style>");
    });

    it("waits for the selected PDF's physical output reservation before printing", async () => {
      const taskPackage = await lumine.packages.activatePackage("tasks");
      const service = taskPackage.mainModule.provideTasks();
      const main = lumine.packages.getActivePackage("markdown-preview").mainModule;
      const directory = temp.mkdirSync("markdown-print");
      const alias = path.join(temp.mkdirSync("markdown-print-alias"), "out");
      fs.symlinkSync(directory, alias, process.platform === "win32" ? "junction" : "dir");
      const destination = path.join(directory, "document.pdf");
      fs.writeFileSync(destination, "%PDF-previous\n");
      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.resolveTo({
        canceled: false,
        filePath: path.join(alias, "document.pdf"),
      });
      const print = spyOn(lumine.application, "printToPDF").and.callThrough();
      let release, enter;
      const held = new Promise((resolve) => (enter = resolve));
      const holder = service.withOutputLocks([destination], () => {
        enter();
        return new Promise((resolve) => (release = resolve));
      });
      await held;
      const exporting = main.exportToPDF();
      try {
        await conditionPromise(
          () => service.outputWaiters.size > 0,
          "PDF export waiting for Tasks",
        );
        expect(print).not.toHaveBeenCalled();
        expect(fs.readFileSync(destination, "utf8")).toBe("%PDF-previous\n");
      } finally {
        release();
        await holder;
        await exporting;
        await lumine.packages.deactivatePackage("tasks");
        fs.unlinkSync(alias);
      }
      expect(print).toHaveBeenCalledTimes(1);
      expect(fs.readFileSync(destination).subarray(0, 5).toString()).toBe("%PDF-");
      expect(fs.statSync(destination).size).toBeGreaterThan(15);
    });

    it("cancels a waiting PDF export when its preview is closed", async () => {
      const taskPackage = await lumine.packages.activatePackage("tasks");
      const service = taskPackage.mainModule.provideTasks();
      const main = lumine.packages.getActivePackage("markdown-preview").mainModule;
      const destination = temp.path({ suffix: ".pdf" });
      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.resolveTo({
        canceled: false,
        filePath: destination,
      });
      const print = spyOn(lumine.application, "printToPDF");
      let release, enter;
      const held = new Promise((resolve) => (enter = resolve));
      const holder = service.withOutputLocks([destination], () => {
        enter();
        return new Promise((resolve) => (release = resolve));
      });
      await held;
      const exporting = main.exportToPDF();
      try {
        await conditionPromise(
          () => service.outputWaiters.size > 0,
          "PDF export waiting for Tasks",
        );
        preview.destroy();
        await exporting;
        expect(print).not.toHaveBeenCalled();
      } finally {
        release();
        await holder;
        await exporting;
        await lumine.packages.deactivatePackage("tasks");
      }
    });

    it("writes nothing when the save dialog is dismissed", async () => {
      const [, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.returnValue(
        Promise.resolve({ canceled: true, filePath: undefined }),
      );
      spyOn(lumine.application, "printToPDF");

      await lumine.packages.getActivePackage("markdown-preview").mainModule.exportToPDF();

      expect(lumine.application.printToPDF).not.toHaveBeenCalled();
    });

    it("reports a failure from the main process instead of failing silently", async () => {
      const [, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      spyOn(lumine.workspace.getMainWindow(), "showSaveDialog").and.returnValue(
        Promise.resolve({ canceled: false, filePath: temp.path({ suffix: ".pdf" }) }),
      );
      spyOn(lumine.application, "printToPDF").and.returnValue(
        Promise.resolve({ outcome: "failure", error: { message: "no printer here" } }),
      );
      spyOn(lumine.notifications, "addError");

      await lumine.packages.getActivePackage("markdown-preview").mainModule.exportToPDF();

      expect(lumine.notifications.addError).toHaveBeenCalled();
      expect(lumine.notifications.addError.calls.argsFor(0)[1].detail).toBe("no printer here");
    });

    it("declines with a warning when no preview is open", async () => {
      lumine.workspace.getCenter().getPanes()[1].destroyItems();
      await lumine.workspace.open("subdir/file.txt");
      spyOn(lumine.notifications, "addWarning");
      spyOn(lumine.application, "printToPDF");

      await lumine.packages.getActivePackage("markdown-preview").mainModule.exportToPDF();

      expect(lumine.notifications.addWarning).toHaveBeenCalled();
      expect(lumine.application.printToPDF).not.toHaveBeenCalled();
    });
  });
});
