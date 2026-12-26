const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");
const fs = require("node:fs");

describe("Markdown Preview", function () {
  let preview = null;
  let MarkdownPreviewView;

  beforeEach(async (testContext) => {
    const fixturesPath = path.join(__dirname, "../../spec", "fixtures");
    const tempPath = globalThis.createTempDirectory("lumine");
    fs.cpSync(fixturesPath, tempPath, { recursive: true });
    lumine.project.setPaths([tempPath]);

    window.attachToDOM(lumine.views.getView(lumine.workspace));

    await lumine.packages.activatePackage("markdown-preview");
    MarkdownPreviewView = require("../../lib/markdown-preview-view");

    await lumine.packages.activatePackage("language-gfm");

    testContext.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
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

    assert.ok(preview instanceof MarkdownPreviewView);
    assert.equal(preview.getPath(), lumine.workspace.getActivePaneItem().getPath());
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
      assert.equal(editorPane.getItems().length, 1);
      assert.equal(editorPane.isActive(), true);
    });

    it("keeps the pane selected while a split preview was opening", async (testContext) => {
      const workspace = lumine.workspace;
      const editor = await workspace.open("subdir/file.markdown");
      const source = workspace.paneForItem(editor);
      const unrelated = source.splitDown({ activate: false });
      const uri = `markdown-preview://editor/${editor.id}`;
      const entered = Promise.withResolvers();
      const gate = Promise.withResolvers();
      const open = workspace.open.bind(workspace);
      testContext.mock.method(workspace, "open", async (target, options) => {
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
      assert.ok(destination.getActiveItem() instanceof MarkdownPreviewView);
      assert.notEqual(destination, source);
      assert.equal(source.getActiveItem(), editor);
      assert.equal(workspace.getActivePane(), unrelated);
    });

    it("activates a same-pane preview through one workspace activation", async (testContext) => {
      const workspace = lumine.workspace;
      lumine.config.set("markdown-preview.openPreviewInSplitPane", false);
      const editor = await workspace.open("subdir/file.markdown");
      const pane = workspace.paneForItem(editor);
      const activate = testContext.mock.method(pane, "activate");

      await lumine.commands.dispatch(editor.getElement(), "markdown-preview:toggle");

      assert.ok(pane.getActiveItem() instanceof MarkdownPreviewView);
      assert.ok(pane.getItems().includes(editor));
      assert.equal(workspace.getActivePane(), pane);
      assert.equal(activate.mock.callCount(), 1);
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

    it("closes the existing preview when toggle is triggered a second time on the editor", () => {
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );

      const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
      assert.equal(editorPane.isActive(), true);
      assert.equal(previewPane.getActiveItem(), undefined);
    });

    it("closes the existing preview when toggle is triggered on it and it has focus", () => {
      const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      lumine.commands.dispatch(editorPane.getActiveItem().getElement(), "markdown-preview:toggle");
      assert.equal(previewPane.getActiveItem(), undefined);
    });

    it("dispatches workspace configuration commands once from inside the preview", async () => {
      const keyPath = "markdown-preview.breakOnSingleNewline";
      const initialValue = lumine.config.get(keyPath);

      await lumine.commands.dispatch(
        preview.element,
        "markdown-preview:toggle-break-on-single-newline",
      );

      assert.equal(lumine.config.get(keyPath), !initialValue);
    });

    it("destroys open previews and removes its adopted stylesheet on deactivation", async () => {
      const mainModule = lumine.packages.getActivePackage("markdown-preview").mainModule;
      const style = mainModule.style;
      assert.ok(document.adoptedStyleSheets.includes(style));

      await lumine.packages.deactivatePackage("markdown-preview");

      assert.equal(preview.destroyed, true);
      assert.ok(!lumine.workspace.getPaneItems().includes(preview));
      assert.ok(!document.adoptedStyleSheets.includes(style));
    });

    describe("when the editor is modified", function () {
      it("re-renders the preview", async (testContext) => {
        testContext.mock.method(preview, "showLoading", () => {});

        const markdownEditor = lumine.workspace.getActiveTextEditor();
        markdownEditor.setText("Hey!");

        await conditionPromise(() => preview.element.textContent.includes("Hey!"));

        assert.equal(preview.showLoading.mock.callCount(), 0);
      });

      it("invokes ::onDidChangeMarkdown listeners", async (testContext) => {
        let listener;
        const markdownEditor = lumine.workspace.getActiveTextEditor();
        preview.onDidChangeMarkdown((listener = testContext.mock.fn()));

        markdownEditor.setText("Hey!");

        await conditionPromise(
          () => listener.mock.callCount() > 0,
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

          assert.equal(previewPane.isActive(), true);
          assert.notEqual(previewPane.getActiveItem(), preview);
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

          assert.equal(editorPane.isActive(), true);
          assert.equal(previewPane.getActiveItem(), preview);
        });
      });

      describe("when the liveUpdate config is set to false", function () {
        it("only re-renders the markdown when the editor is saved, not when the contents are modified", async (testContext) => {
          lumine.config.set("markdown-preview.liveUpdate", false);

          const didStopChangingHandler = testContext.mock.fn();
          lumine.workspace
            .getActiveTextEditor()
            .getBuffer()
            .onDidStopChanging(didStopChangingHandler);
          lumine.workspace.getActiveTextEditor().setText("ch ch changes");

          await conditionPromise(() => didStopChangingHandler.mock.callCount() > 0);

          assert.doesNotMatch(preview.element.textContent, new RegExp("ch ch changes"));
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

        assert.equal(lumine.workspace.getCenter().getPanes().length, 3);

        await conditionPromise(
          () => (preview = lumine.workspace.getCenter().getPanes()[2].getActiveItem()),
          "split markdown preview to be created",
        );

        assert.ok(preview instanceof MarkdownPreviewView);
        assert.equal(preview.getPath(), lumine.workspace.getActivePaneItem().getPath());
      });
    });

    describe("when the editor is destroyed", function () {
      beforeEach(() => lumine.workspace.getCenter().getPanes()[0].destroyActiveItem());

      it("falls back to using the file path", () => {
        lumine.workspace.getCenter().getPanes()[1].activate();
        assert.equal(preview.file.path, lumine.workspace.getActivePaneItem().getPath());
      });

      it("retargets an editor move and continues to update the preview", async (testContext) => {
        let listener;
        const titleChangedCallback = testContext.mock.fn();

        // The fallback file watcher arms asynchronously; wait for it before
        // mutating the file so the first change is observed.
        await preview.file.ready;

        assert.equal(preview.getTitle(), "file.markdown Preview");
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

        assert.ok(titleChangedCallback.mock.callCount() > 0);

        testContext.mock.method(preview, "showLoading", () => {});

        // The watch was re-pointed at the renamed file; wait for the new
        // watcher to arm before writing to it.
        await preview.file.ready;

        fs.writeFileSync(preview.getPath(), "Hey!");

        await conditionPromise(
          () => preview.element.textContent.includes("Hey!"),
          "contents to update",
        );

        assert.equal(preview.showLoading.mock.callCount(), 0);

        preview.onDidChangeMarkdown((listener = testContext.mock.fn()));

        fs.writeFileSync(preview.getPath(), "Hey!");

        await conditionPromise(
          () => listener.mock.callCount() > 0,
          "::onDidChangeMarkdown handler to be called",
        );
      });

      it("allows a new split pane of the preview to be created", async () => {
        const previewPane = lumine.workspace.getCenter().getPanes()[1];
        await lumine.workspace.copyPaneItem(previewPane.getActiveItem(), {
          sourcePane: previewPane,
          splitDirection: "right",
        });

        assert.equal(lumine.workspace.getCenter().getPanes().length, 3);

        await conditionPromise(
          () => (preview = lumine.workspace.getCenter().getPanes()[2].getActiveItem()),
          "split markdown preview to be created",
        );

        assert.ok(preview instanceof MarkdownPreviewView);
        assert.equal(preview.getPath(), lumine.workspace.getActivePaneItem().getPath());
      });
    });
  });

  describe("when the markdown preview view is requested by file URI", function () {
    it("opens a preview editor and watches the file for changes", async (testContext) => {
      await lumine.workspace.open(
        `markdown-preview://${lumine.project.getDirectories()[0].resolve("subdir/file.markdown")}`,
      );

      preview = lumine.workspace.getActivePaneItem();
      assert.ok(preview instanceof MarkdownPreviewView);

      testContext.mock.method(preview, "renderMarkdownText", () => {});
      await preview.file.ready;
      fs.appendFileSync(preview.getPath(), "\nexternal change\n");

      await conditionPromise(
        () => preview.renderMarkdownText.mock.callCount() > 0,
        "markdown to be re-rendered after file changed",
      );
    });
  });

  describe("when the editor's grammar it not enabled for preview", function () {
    it("does not open the markdown preview", async (testContext) => {
      lumine.config.set("markdown-preview.grammars", []);

      await lumine.workspace.open("subdir/file.markdown");

      testContext.mock.method(lumine.workspace, "open");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      assert.equal(lumine.workspace.open.mock.callCount(), 0);
    });
  });

  describe("when the editor moves the file", function () {
    it("updates the preview's title", async (testContext) => {
      const titleChangedCallback = testContext.mock.fn();

      await lumine.workspace.open("subdir/file.markdown");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );

      await expectPreviewInSplitPane();

      // The preview follows its editor's explicit document move.
      await lumine.workspace.getActiveTextEditor().getBuffer().getFileWatchStartPromise();

      assert.equal(preview.getTitle(), "file.markdown Preview");
      preview.onDidChangeTitle(titleChangedCallback);
      const oldPath = lumine.workspace.getActiveTextEditor().getPath();
      const newPath = path.join(path.dirname(oldPath), "file2.md");
      const rename = { oldPath, newPath, isDirectory: false };
      const move = lumine.workspace.beginFileMove([rename]);
      await move.ready;
      fs.renameSync(oldPath, newPath);
      await move.complete([rename]);

      await conditionPromise(() => preview.getTitle() === "file2.md Preview");

      assert.ok(titleChangedCallback.mock.callCount() > 0);
    });
  });

  describe("when the URI opened does not have a markdown-preview protocol", function () {
    it("does not throw an error trying to decode the URI (regression)", async () => {
      await lumine.workspace.open("%");

      assert.ok(lumine.workspace.getActiveTextEditor());
    });
  });

  describe("markdown-preview:toggle", function () {
    beforeEach(async () => {
      await lumine.workspace.open("code-block.md");
    });

    it("requires its editor or preview scope and a configured grammar", () => {
      lumine.config.set("markdown-preview.grammars", ["source.weird-md"]);
      const commands = lumine.commands
        .findCommands({ target: lumine.workspace.getElement() })
        .map((command) => command.name);
      assert.ok(!commands.includes("markdown-preview:toggle"));
      assert.equal(
        lumine.commands.canDispatch(
          lumine.workspace.getActiveTextEditor().element,
          "markdown-preview:toggle",
        ),
        false,
      );
    });

    it("previews an editor whose grammar is in `markdown-preview.grammars`", async () => {
      lumine.config.set("markdown-preview.grammars", ["source.gfm"]);
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().element,
        "markdown-preview:toggle",
      );

      await conditionPromise(() => lumine.workspace.getCenter().getPanes()[1]?.getActiveItem());
      assert.equal(
        lumine.workspace.getCenter().getPanes()[1].getActiveItem() instanceof MarkdownPreviewView,
        true,
      );
    });

    it("disables dispatch when the grammar is not in the list", () => {
      lumine.config.set("markdown-preview.grammars", ["source.weird-md"]);
      const warnings = [];
      lumine.notifications.onDidAddNotification((notification) => warnings.push(notification));

      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().element,
        "markdown-preview:toggle",
      );

      assert.equal(warnings.length, 0);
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
        assert.notEqual(choice, undefined);
        assert.equal(choice.isDefault, false);
      }
      for (const name of ["a.js", "a.mdx", "md"]) {
        assert.equal(
          lumine.workspace
            .getAvailablePathOpeners(path.join(lumine.project.getPaths()[0], name))
            .some(({ id }) => id === "markdown-preview"),
          false,
        );
      }
    });

    it("opens the chosen file separately from its text editor and reuses its preview", async () => {
      const filePath = path.join(lumine.project.getPaths()[0], "subdir", "simple.md");
      const editor = await lumine.workspace.open(filePath);
      const item = await lumine.workspace.open(filePath, {
        opener: "markdown-preview",
        searchAllPanes: true,
      });
      assert.ok(item instanceof MarkdownPreviewView);
      assert.equal(item.getPath(), filePath);
      assert.equal(item.editor, editor);
      assert.equal(
        await lumine.workspace.open(filePath, { opener: "markdown-preview", searchAllPanes: true }),
        item,
      );
      assert.equal(
        await lumine.workspace.open(filePath, { opener: "text-editor", searchAllPanes: true }),
        editor,
      );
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
      assert.equal(
        lumine.clipboard.read().replace(/\r\n/g, "\n"),
        `\
<p><em>italic</em></p>
<p><strong>bold</strong></p>
<p>encoding \u2192 issue</p>\
`,
      );

      lumine.workspace.getActiveTextEditor().setSelectedBufferRange([
        [0, 0],
        [1, 0],
      ]);

      await lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:copy-html",
      );

      assert.equal(
        lumine.clipboard.read(),
        `\
<p><em>italic</em></p>\
`,
      );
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
        it("tokenizes the code block with the grammar", () => {
          assert.notEqual(preview.querySelector("pre span.entity.name.function.ruby"), undefined);
        });
      });

      describe("when the code block's fence name doesn't have a matching grammar", function () {
        it("does not tokenize the code block", () => {
          const block = preview.querySelector("pre.lang-kombucha");
          assert.ok(block.textContent.includes("drink-that-stuff:"));
          assert.equal(block.querySelectorAll('[class*="syntax--"]').length, 0);
        });
      });

      describe("when the code block contains empty lines", function () {
        it("doesn't remove the empty lines", () => {
          assert.equal(preview.querySelector("pre.lang-python").children.length, 6);
          assert.equal(
            preview.querySelector("pre.lang-python div:nth-child(2)").textContent.trim(),
            "",
          );
          assert.equal(
            preview.querySelector("pre.lang-python div:nth-child(4)").textContent.trim(),
            "",
          );
          assert.equal(
            preview.querySelector("pre.lang-python div:nth-child(5)").textContent.trim(),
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

      assert.equal(
        preview.element.innerHTML,
        `\
<p>hello</p>


<img>
world\
`,
      );
    });

    it("remove any <!doctype> tag on markdown files", async () => {
      await lumine.workspace.open("subdir/doctype-tag.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      assert.equal(preview.element.innerHTML, "<p>content</p>");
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

      assert.equal(preview.element.innerHTML, "content");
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

      assert.notEqual(preview.element.querySelector("lumine-text-editor"), undefined);
    });
  });

  describe("when there is an image with a relative path and no directory", function () {
    it("does not alter the image src", async () => {
      for (let projectPath of lumine.project.getPaths()) {
        lumine.project.removePath(projectPath);
      }

      const filePath = path.join(globalThis.createTempDirectory("lumine"), "bar.md");
      fs.writeFileSync(filePath, "![rel path](/foo.png)");

      await lumine.workspace.open(filePath);

      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      assert.equal(
        preview.element.innerHTML,
        `\
<p><img src="/foo.png" alt="rel path"></p>\
`,
      );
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

      assert.equal(preview.element.getAttribute("data-use-github-style"), null);
    });

    it("renders markdown using the GitHub styling when enabled", async () => {
      lumine.config.set("markdown-preview.useGitHubStyle", true);

      await lumine.workspace.open("subdir/simple.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      assert.equal(preview.element.getAttribute("data-use-github-style"), "auto");
    });

    it("updates the rendering style immediately when the configuration is changed", async () => {
      await lumine.workspace.open("subdir/simple.md");
      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:toggle",
      );
      await expectPreviewInSplitPane();

      assert.equal(preview.element.getAttribute("data-use-github-style"), null);

      lumine.config.set("markdown-preview.useGitHubStyle", true);
      assert.notEqual(preview.element.getAttribute("data-use-github-style"), null);

      lumine.config.set("markdown-preview.useGitHubStyle", false);
      assert.equal(preview.element.getAttribute("data-use-github-style"), null);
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

    it("saves the HTML when it is triggered and the editor has focus", async (testContext) => {
      const [editorPane, previewPane] = lumine.workspace.getCenter().getPanes();
      editorPane.activate();

      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.html");
      assert.equal(fs.existsSync(outputPath), false);

      testContext.mock.method(preview, "getSaveDialogOptions", () => ({
        defaultPath: outputPath,
      }));
      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", (options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      await lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:save-as-html",
      );

      assert.equal(fs.existsSync(outputPath), true);
      assert.equal(lumine.workspace.paneForURI(outputPath), previewPane);
    });

    it("saves the HTML when it is triggered and the preview pane has focus", async (testContext) => {
      const [, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.html");
      assert.equal(fs.existsSync(outputPath), false);

      testContext.mock.method(preview, "getSaveDialogOptions", () => ({
        defaultPath: outputPath,
      }));
      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", (options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      await lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");

      assert.equal(fs.existsSync(outputPath), true);
      assert.equal(lumine.workspace.paneForURI(outputPath), previewPane);
    });

    it("keeps a completed export on disk without navigating after focus changes during rendering", async (testContext) => {
      const workspace = lumine.workspace;
      const [, previewPane] = workspace.getCenter().getPanes();
      const unrelatedPane = previewPane.splitDown({ activate: false });
      const unrelated = await workspace.open("subdir/file.txt", {
        pane: unrelatedPane,
        activatePane: false,
      });
      previewPane.activate();

      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.html");
      const html = "<!DOCTYPE html><p>Exported Markdown</p>\n";
      testContext.mock.method(workspace.getMainWindow(), "showSaveDialog", async () => ({
        filePath: outputPath,
      }));
      const renderGate = Promise.withResolvers();
      const render = testContext.mock.method(
        preview,
        "buildStandaloneDocument",
        () => renderGate.promise,
      );
      const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
      try {
        await conditionPromise(() => render.mock.callCount() > 0, "HTML export entering rendering");
        unrelatedPane.activate();
      } finally {
        renderGate.resolve(html);
        await exporting;
      }

      assert.equal(fs.readFileSync(outputPath, "utf8"), html);
      assert.equal(workspace.getActivePane(), unrelatedPane);
      assert.equal(unrelatedPane.getActiveItem(), unrelated);
      assert.equal(workspace.paneForURI(outputPath), undefined);
      assert.equal(previewPane.getActiveItem(), preview);
    });

    it("preserves a pane selected during the core save dialog", async (testContext) => {
      const workspace = lumine.workspace;
      const [editorPane, previewPane] = workspace.getCenter().getPanes();
      const editor = editorPane.getActiveItem();
      previewPane.activate();

      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.html");
      const dialogGate = Promise.withResolvers();
      const dialog = testContext.mock.method(
        workspace.getMainWindow(),
        "showSaveDialog",
        () => dialogGate.promise,
      );
      const exporting = lumine.commands.dispatch(preview.element, "core:save-as");
      try {
        await conditionPromise(
          () => dialog.mock.callCount() > 0,
          "HTML export entering the save dialog",
        );
        editorPane.activate();
      } finally {
        dialogGate.resolve({ filePath: outputPath });
        await exporting;
      }

      assert.equal(fs.statSync(outputPath).isFile(), true);
      assert.equal(workspace.getActivePane(), editorPane);
      assert.equal(editorPane.getActiveItem(), editor);
      assert.equal(workspace.paneForURI(outputPath), undefined);
      assert.equal(previewPane.getActiveItem(), preview);
    });

    it("cancels the optional open if the source pane changes after the file commit", async (testContext) => {
      const workspace = lumine.workspace;
      const [editorPane, previewPane] = workspace.getCenter().getPanes();
      previewPane.activate();
      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.html");
      testContext.mock.method(workspace.getMainWindow(), "showSaveDialog", async () => ({
        filePath: outputPath,
      }));
      const openingGate = Promise.withResolvers();
      const open = workspace.open.bind(workspace);
      const opening = testContext.mock.method(workspace, "open", async (target, options) => {
        if (target === outputPath) await openingGate.promise;
        return open(target, options);
      });

      const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
      try {
        await conditionPromise(
          () => opening.mock.callCount() > 0,
          "HTML export entering workspace.open",
        );
        assert.equal(fs.statSync(outputPath).isFile(), true);
        editorPane.activate();
      } finally {
        openingGate.resolve();
        await exporting;
      }

      assert.equal(workspace.getActivePane(), editorPane);
      assert.equal(workspace.paneForURI(outputPath), undefined);
      assert.equal(previewPane.getActiveItem(), preview);
    });

    it("cancels an unfinished export when its preview is closed", async (testContext) => {
      const workspace = lumine.workspace;
      const [, previewPane] = workspace.getCenter().getPanes();
      previewPane.activate();
      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.html");
      testContext.mock.method(workspace.getMainWindow(), "showSaveDialog", async () => ({
        filePath: outputPath,
      }));
      const renderGate = Promise.withResolvers();
      const render = testContext.mock.method(
        preview,
        "buildStandaloneDocument",
        () => renderGate.promise,
      );
      const notify = testContext.mock.method(lumine.notifications, "addError", () => {});

      const exporting = lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");
      try {
        await conditionPromise(() => render.mock.callCount() > 0, "HTML export entering rendering");
        await previewPane.destroyItem(preview);
      } finally {
        renderGate.resolve("<!DOCTYPE html><p>Exported Markdown</p>\n");
        await exporting;
      }

      assert.equal(render.mock.calls[0].arguments[0].signal.aborted, true);
      assert.equal(fs.existsSync(outputPath), false);
      assert.equal(notify.mock.callCount(), 0);
    });

    it("reports a failed write and preserves the previous destination", async (testContext) => {
      const workspace = lumine.workspace;
      const [, previewPane] = workspace.getCenter().getPanes();
      previewPane.activate();
      const directory = globalThis.createTempDirectory("markdown-html-export");
      const outputPath = path.join(directory, "document.html");
      fs.writeFileSync(outputPath, "previous document\n");
      testContext.mock.method(workspace.getMainWindow(), "showSaveDialog", async () => ({
        filePath: outputPath,
      }));
      const asyncFilesystem = require("node:fs/promises");
      const rename = asyncFilesystem.rename;
      testContext.mock.method(asyncFilesystem, "rename", (source, destination) => {
        if (destination === outputPath) return Promise.reject(new Error("simulated write failure"));
        return rename(source, destination);
      });
      const notify = testContext.mock.method(lumine.notifications, "addError", () => {});

      await lumine.commands.dispatch(preview.element, "markdown-preview:save-as-html");

      assert.equal(fs.readFileSync(outputPath, "utf8"), "previous document\n");
      assert.deepEqual(fs.readdirSync(directory), ["document.html"]);
      assert.equal(workspace.paneForURI(outputPath), undefined);
      assert.deepEqual(globalThis.callArgs(notify), [
        [
          "Could not save the Markdown Preview as HTML",
          {
            detail: "simulated write failure",
            dismissable: true,
          },
        ],
      ]);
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

    it("prints the standalone document the HTML export would have written", async (testContext) => {
      const [editorPane] = lumine.workspace.getCenter().getPanes();
      editorPane.activate();

      const outputPath = path.join(globalThis.createTempDirectory("preview-"), "output.pdf");
      testContext.mock.method(preview, "getPDFSaveDialogOptions", () => ({
        defaultPath: outputPath,
      }));
      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", (options) =>
        Promise.resolve({ canceled: false, filePath: options.defaultPath }),
      );
      const printToPDF = testContext.mock.method(lumine.application, "printToPDF", () =>
        Promise.resolve({ outcome: "success", result: outputPath }),
      );

      lumine.commands.dispatch(
        lumine.workspace.getActiveTextEditor().getElement(),
        "markdown-preview:export-to-pdf",
      );

      await conditionPromise(() => printToPDF.mock.callCount() > 0);

      const [html, filePath] = printToPDF.mock.calls[0].arguments;
      assert.equal(filePath, outputPath);
      assert.ok(html.includes("<!DOCTYPE html>"));
      assert.ok(html.includes("class='markdown-preview'"));
      // The preview's own stylesheet rides along, which is the whole point of
      // printing this document rather than the window it is displayed in.
      assert.ok(html.includes("<style>"));
    });

    it("waits for the selected PDF's physical output reservation before printing", async (testContext) => {
      const taskPackage = await lumine.packages.activatePackage("tasks");
      const service = taskPackage.mainModule.provideTasks();
      const main = lumine.packages.getActivePackage("markdown-preview").mainModule;
      const directory = globalThis.createTempDirectory("markdown-print");
      const alias = path.join(globalThis.createTempDirectory("markdown-print-alias"), "out");
      fs.symlinkSync(directory, alias, process.platform === "win32" ? "junction" : "dir");
      const destination = path.join(directory, "document.pdf");
      fs.writeFileSync(destination, "%PDF-previous\n");
      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", async () => ({
        canceled: false,
        filePath: path.join(alias, "document.pdf"),
      }));
      const print = testContext.mock.method(lumine.application, "printToPDF");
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
        assert.equal(print.mock.callCount(), 0);
        assert.equal(fs.readFileSync(destination, "utf8"), "%PDF-previous\n");
      } finally {
        release();
        await holder;
        await exporting;
        await lumine.packages.deactivatePackage("tasks");
        fs.unlinkSync(alias);
      }
      assert.equal(print.mock.callCount(), 1);
      assert.equal(fs.readFileSync(destination).subarray(0, 5).toString(), "%PDF-");
      assert.ok(fs.statSync(destination).size > 15);
    });

    it("cancels a waiting PDF export when its preview is closed", async (testContext) => {
      const taskPackage = await lumine.packages.activatePackage("tasks");
      const service = taskPackage.mainModule.provideTasks();
      const main = lumine.packages.getActivePackage("markdown-preview").mainModule;
      const destination = path.join(globalThis.createTempDirectory("preview-"), "output.pdf");
      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", async () => ({
        canceled: false,
        filePath: destination,
      }));
      const print = testContext.mock.method(lumine.application, "printToPDF", () => {});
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
        assert.equal(print.mock.callCount(), 0);
      } finally {
        release();
        await holder;
        await exporting;
        await lumine.packages.deactivatePackage("tasks");
      }
    });

    it("writes nothing when the save dialog is dismissed", async (testContext) => {
      const [, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", () =>
        Promise.resolve({ canceled: true, filePath: undefined }),
      );
      testContext.mock.method(lumine.application, "printToPDF", () => {});

      await lumine.packages.getActivePackage("markdown-preview").mainModule.exportToPDF();

      assert.equal(lumine.application.printToPDF.mock.callCount(), 0);
    });

    it("reports a failure from the main process instead of failing silently", async (testContext) => {
      const [, previewPane] = lumine.workspace.getCenter().getPanes();
      previewPane.activate();

      testContext.mock.method(lumine.workspace.getMainWindow(), "showSaveDialog", () =>
        Promise.resolve({
          canceled: false,
          filePath: path.join(globalThis.createTempDirectory("preview-"), "output.pdf"),
        }),
      );
      testContext.mock.method(lumine.application, "printToPDF", () =>
        Promise.resolve({ outcome: "failure", error: { message: "no printer here" } }),
      );
      testContext.mock.method(lumine.notifications, "addError", () => {});

      await lumine.packages.getActivePackage("markdown-preview").mainModule.exportToPDF();

      assert.ok(lumine.notifications.addError.mock.callCount() > 0);
      assert.equal(
        lumine.notifications.addError.mock.calls[0].arguments[1].detail,
        "no printer here",
      );
    });

    it("declines with a warning when no preview is open", async (testContext) => {
      lumine.workspace.getCenter().getPanes()[1].destroyItems();
      await lumine.workspace.open("subdir/file.txt");
      testContext.mock.method(lumine.notifications, "addWarning", () => {});
      testContext.mock.method(lumine.application, "printToPDF", () => {});

      await lumine.packages.getActivePackage("markdown-preview").mainModule.exportToPDF();

      assert.ok(lumine.notifications.addWarning.mock.callCount() > 0);
      assert.equal(lumine.application.printToPDF.mock.callCount(), 0);
    });
  });
});
