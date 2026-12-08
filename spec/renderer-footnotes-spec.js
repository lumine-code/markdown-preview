describe("Markdown preview footnotes", () => {
  for (const useOriginalParser of [true, false]) {
    describe(useOriginalParser ? "with marked" : "with markdown-it", () => {
      let renderer;
      let editor;
      let preview;

      beforeEach(async () => {
        jasmine.useRealClock();
        await lumine.packages.activatePackage("markdown-preview");
        renderer = require("../lib/renderer");
        lumine.config.set("markdown-preview.useOriginalParser", useOriginalParser);
      });

      afterEach(() => {
        preview?.destroy();
        editor?.destroy();
        preview = editor = null;
      });

      function getFootnoteLinks(root) {
        return [...root.querySelectorAll("a[data-footnote-ref], a[data-footnote-backref]")];
      }

      function expectLocalTargets(root) {
        for (const link of getFootnoteLinks(root)) {
          const href = link.getAttribute("href");
          expect(href).toMatch(/^#/);
          const id = href.slice(1);
          expect(root.querySelectorAll(`#${CSS.escape(id)}`)).toHaveLength(1);
        }
      }

      async function openPreview(source) {
        jasmine.attachToDOM(lumine.views.getView(lumine.workspace));
        spyOn(lumine.packages, "hasActivatedInitialPackages").and.returnValue(true);
        await lumine.packages.activatePackage("language-gfm");
        editor = await lumine.workspace.open("footnotes.md");
        editor.setText(source);
        lumine.commands.dispatch(editor.getElement(), "markdown-preview:toggle");
        await conditionPromise(() => {
          preview = lumine.workspace
            .getPaneItems()
            .find((item) => item.element?.matches(".markdown-preview"));
          return preview?.loaded;
        }, "the live preview to finish rendering");
      }

      it("follows notes and returns to each reference in the live preview and preserves the links in standalone HTML", async () => {
        await openPreview(
          [
            "## Footnote-1",
            "",
            "See note[^1]. Again[^1]. Also see [^1-2] and [^ref-1].",
            "",
            "[^1]: Actual **note**.",
            "",
            "    Another paragraph.",
            "",
            "[^1-2]: A second note.",
            "",
            "[^ref-1]: A third note.",
          ].join("\n"),
        );

        const { element } = preview;
        const references = [...element.querySelectorAll("a[data-footnote-ref]")];
        const notes = [...element.querySelectorAll(".footnotes li")];
        expect(references.map((link) => link.textContent)).toEqual(["1", "1", "2", "3"]);
        expect(notes).toHaveLength(3);
        expect(notes[0].querySelector("strong").textContent).toBe("note");
        expect(notes[0].querySelector("p + p").textContent).toContain("Another paragraph.");

        const backrefs = [...notes[0].querySelectorAll("a[data-footnote-backref]")];
        expect(backrefs.map((link) => link.getAttribute("href"))).toEqual([
          `#${references[0].id}`,
          `#${references[1].id}`,
        ]);
        spyOn(notes[0], "scrollIntoView");
        for (const [index, backref] of backrefs.entries()) {
          const reference = references[index];
          spyOn(reference, "scrollIntoView");
          reference.click();
          backref.click();
          expect(reference.scrollIntoView).toHaveBeenCalledTimes(1);
        }
        expect(notes[0].scrollIntoView).toHaveBeenCalledTimes(2);
        expectLocalTargets(element);

        const getTargets = (root) =>
          getFootnoteLinks(root).map((link) => link.getAttribute("href"));
        const targets = getTargets(element);
        await preview.renderMarkdown();
        expect(getTargets(element)).toEqual(targets);

        const exported = new DOMParser().parseFromString(
          await preview.buildStandaloneDocument(),
          "text/html",
        );
        expect(exported.querySelector(".footnotes li strong").textContent).toBe("note");
        expect(getTargets(exported)).toEqual(targets);
        expectLocalTargets(exported);
      });

      it("renders a definition immediately after its paragraph across a parser switch", async () => {
        await openPreview("A\r\nsee note[^1].\r\n[^1]: Actual note.\r\n\r\n`[^1]: literal`.");

        function expectNote() {
          const root = preview.element;
          expect(root.querySelector(".footnotes li")?.textContent).toContain("Actual note.");
          expect(root.querySelector("code")?.textContent).toBe("[^1]: literal");
          expect(getFootnoteLinks(root)).toHaveLength(2);
          expectLocalTargets(root);
        }

        expectNote();
        lumine.config.set("markdown-preview.useOriginalParser", !useOriginalParser);
        await preview.renderMarkdown();
        expectNote();
      });

      it("sanitizes authored markup in the footnote body while retaining its links", async () => {
        const source = [
          'See note[^ré%"].',
          "",
          '[^ré%"]: <span onclick="example()">Safe text</span> <img src="image.png" onerror="example()"> [Unsafe](javascript:example())',
        ].join("\n");
        const template = document.createElement("template");
        template.innerHTML = await renderer.toHTML(source);

        const note = template.content.querySelector(".footnotes li");
        expect(note.querySelector("span").textContent).toBe("Safe text");
        expect(note.querySelector("[onclick], [onerror], a[href^='javascript:']")).toBeNull();
        expect(getFootnoteLinks(template.content)).toHaveLength(2);
        expectLocalTargets(template.content);
      });

      it("keeps reachable nested notes and drops notes and backlinks from unused definitions", async () => {
        const source = [
          "See the outer note[^outer].",
          "",
          "[^unused]: Leads only to an orphan[^orphan] and also points to the inner note[^inner].",
          "",
          "[^outer]: Points to the inner note[^inner].",
          "",
          "[^orphan]: This note is unreachable and points back to the unused note[^unused].",
          "",
          "[^inner]: This note is reachable.",
        ].join("\n");
        await openPreview(source);
        const exported = new DOMParser().parseFromString(
          await preview.buildStandaloneDocument(),
          "text/html",
        );

        for (const root of [preview.element, exported.body]) {
          const notes = [...root.querySelectorAll(".footnotes li")];
          expect(notes).toHaveLength(2);
          expect(root.textContent).not.toContain("This note is unreachable");
          const nested = root.querySelector(".footnotes a[data-footnote-ref]");
          expect(nested?.textContent).toBe("2");
          const inner = notes.find((note) => `#${note.id}` === nested?.getAttribute("href"));
          expect(inner?.textContent).toContain("This note is reachable.");
          const innerBacklinks = [...(inner?.querySelectorAll("a[data-footnote-backref]") ?? [])];
          expect(innerBacklinks.map((link) => link.getAttribute("href"))).toEqual([
            `#${nested?.id}`,
          ]);
          expect(innerBacklinks[0]?.querySelector("sup")).toBeNull();
          expectLocalTargets(root);
        }
      });

      it("leaves missing, escaped and code references as text", async () => {
        const source = [
          "Missing[^missing], escaped\\[^1] and `[^1]`.",
          "",
          "[^1]: Unreferenced note.",
        ].join("\n");
        const template = document.createElement("template");
        template.innerHTML = await renderer.toHTML(source);

        expect(template.content.querySelector(".footnotes")).toBeNull();
        expect(template.content.textContent.trim()).toBe(
          "Missing[^missing], escaped[^1] and [^1].",
        );
      });

      it("omits the endnotes section when every note is unreachable", async () => {
        const source = "Ordinary text.\n\n[^unused]: Leads to [^orphan].\n\n[^orphan]: Hidden.";
        const exported = new DOMParser().parseFromString(
          await renderer.toHTML(source),
          "text/html",
        );
        expect(exported.querySelector(".footnotes")).toBeNull();
        expect(exported.body.textContent.trim()).toBe("Ordinary text.");
      });
    });
  }
});
