const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

describe("Markdown renderer sanitized DOM", () => {
  let renderer;

  beforeEach(async () => {
    await lumine.packages.activatePackage("markdown-preview");
    // Package teardown replaces these modules between specs.
    renderer = require("../../lib/renderer");
    lumine.config.set("markdown-preview.useOriginalParser", true);
    lumine.config.set("markdown-preview.allowUnsafeProtocols", false);
  });

  async function render(markdown, filePath) {
    const cache = new renderer.EditorCache();
    try {
      const [fragment] = await renderer.toDOMFragment(markdown, filePath, undefined, cache);
      // Adopting images into the live document can start downloads even if
      // the container is detached. Inspect the sanitizer's inert DOM directly.
      assert.equal(fragment.ownerDocument.defaultView, null);
      const element = fragment.ownerDocument.createElement("div");
      element.appendChild(fragment);
      return element;
    } finally {
      cache.destroy();
    }
  }

  it("sanitizes ordinary prose without parsing a second DOM or traversing tokens for notes", async (t) => {
    await render("Initialize the sanitizer.");
    const { Marked } = await require("../../lib/parser-loader").loadParser();
    const use = t.mock.method(Marked.prototype, "use");
    const create = t.mock.method(document, "createElement");
    const notes = () =>
      use.mock.calls.some((call) =>
        call.arguments.some((plugin) =>
          plugin.extensions?.some((extension) => extension.name === "footnote"),
        ),
      );
    const element = await render(
      "## Section\n\nExample **description** for the *active* item.\n\n- One\n- Two\n\n[Unsafe](javascript:alert)",
    );
    assert.equal(element.querySelector("h2").id, "user-content-section");
    assert.equal(element.querySelector("strong").textContent, "description");
    assert.equal(element.querySelectorAll("li").length, 2);
    assert.equal(element.querySelector("a").hasAttribute("href"), false);
    assert.equal(
      create.mock.calls.some((call) => call.arguments[0] === "template"),
      false,
    );
    assert.equal(notes(), false);
    const annotated = await render("A note[^1].\n\n[^1]: Further information");
    assert.equal(notes(), true);
    assert.ok(annotated.querySelector("a[data-footnote-ref]"));
  });

  it("removes scripts, event handlers and executable links from raw HTML", async () => {
    const element = await render(
      [
        '<div onclick="alert(1)">',
        "<script>alert(1)</script>",
        '<img onload="alert(1)" onerror="alert(1)">',
        '<a href="javascript:alert(1)">Unsafe link</a>',
        '<svg><a xlink:href="javascript:alert(1)"><text>SVG link</text></a></svg>',
        '<template><img onerror="alert(1)"><script>alert(1)</script></template>',
        "</div>",
      ].join("\n"),
    );

    assert.equal(element.querySelector("script"), null);
    assert.equal(element.querySelector("[onclick], [onload], [onerror]"), null);
    assert.equal(element.querySelector('a[href^="javascript:"]'), null);
    assert.equal(element.querySelector("svg a").getAttribute("xlink:href"), null);
    const template = element.querySelector("template");
    if (template) {
      assert.equal(template.content.querySelector("script, [onerror]"), null);
    }
  });

  it("applies protocol changes on every render while still rejecting JavaScript", async () => {
    const markdown =
      '<a href="custom-preview://document">Custom link</a> <a href="javascript:alert(1)">Script link</a>';
    for (const allowUnsafeProtocols of [false, true, false, true]) {
      lumine.config.set("markdown-preview.allowUnsafeProtocols", allowUnsafeProtocols);
      const element = await render(markdown);
      const [customLink, scriptLink] = element.querySelectorAll("a");

      assert.equal(
        customLink.getAttribute("href"),
        allowUnsafeProtocols ? "custom-preview://document" : null,
      );
      assert.equal(scriptLink.getAttribute("href"), null);
    }
  });

  it("trims whitespace exposed by removed scripts and comments", async () => {
    const element = await render(
      "<script>discard</script> \t\u2003\ufeff<!-- discarded --><div>Kept</div><!-- discarded -->\t\u2003<script>discard</script>",
    );

    assert.equal(element.firstChild.nodeName, "DIV");
    assert.equal(element.lastChild.nodeName, "DIV");
    assert.equal(element.innerHTML, "<div>Kept</div>");
  });

  it("preserves nonbreaking spaces at the fragment boundaries", async () => {
    const element = await render("<script>discard</script>&nbsp;<div>Kept</div>&nbsp;");

    assert.equal(element.firstChild.textContent, "\u00a0");
    assert.equal(element.lastChild.textContent, "\u00a0");
    assert.equal(element.innerHTML, "&nbsp;<div>Kept</div>&nbsp;");
  });

  it("retains customized built-in content while neutralizing its registration", async () => {
    const element = await render(
      '<div><button is="untrusted-button">Button text</button><template><button is="untrusted-button">Template text</button></template></div>',
    );

    const button = element.querySelector("button");
    assert.equal(button.textContent, "Button text");
    assert.equal(button.getAttribute("is"), "");
    const templateButton = element.querySelector("template").content.querySelector("button");
    assert.equal(templateButton.textContent, "Template text");
    assert.equal(templateButton.getAttribute("is"), "");
  });

  it("preserves raw multiline surfaces and newlines exposed by removed HTML", async () => {
    const newlines = "\n".repeat(5);
    const element = await render(
      [
        "<div>",
        `<pre>${newlines}Pre text</pre>`,
        `<textarea>${newlines}Textarea text</textarea>`,
        `<template><pre>${newlines}Template text</pre></template>`,
        '<pre class="exposed"><script>discard</script>\nExposed text</pre>',
        "</div>",
      ].join("\n"),
    );

    assert.equal(element.querySelector("pre").textContent, "Pre text");
    assert.equal(element.querySelector("textarea").textContent, "\n\nTextarea text");
    assert.equal(
      element.querySelector("template").content.querySelector("pre").textContent,
      "\nTemplate text",
    );
    assert.equal(element.querySelector("pre.exposed").textContent, "Exposed text");
  });

  it("renders emoji images in prose and retains literal emoji names in code", async () => {
    const element = await render(":smile:\n\n`:smile:`\n\n```text\n:smile:\n```");

    assert.equal(element.querySelectorAll("p img.emoji").length, 1);
    assert.equal(element.querySelector("p code").textContent, ":smile:");
    assert.equal(element.querySelector("pre code").textContent, ":smile:\n");
    assert.equal(element.querySelector("pre img, code img"), null);
  });

  it("retains front matter tables and stable duplicate heading ids", async () => {
    const markdown = [
      "---",
      "title: Preview",
      "enabled: true",
      "---",
      "## Repeat",
      "",
      "## Repeat",
      "",
      "## Caf&eacute;",
    ].join("\n");

    for (let iteration = 0; iteration < 2; iteration++) {
      const element = await render(markdown);
      assert.deepEqual(
        [...element.querySelectorAll("thead th")].map((node) => node.textContent),
        ["title", "enabled"],
      );
      assert.deepEqual(
        [...element.querySelectorAll("tbody td")].map((node) => node.textContent),
        ["Preview", "true"],
      );
      assert.deepEqual(
        [...element.querySelectorAll("h2")].map((node) => node.id),
        ["user-content-repeat", "user-content-repeat-1", "user-content-café"],
      );
    }
  });

  it("slugs inline heading text without inserting whitespace around HTML", async () => {
    const element = await render(
      [
        "## Hello<span>world</span>",
        "",
        "## A<br>B",
        "",
        "## Image ![Alt name](image.png)",
        "",
        "## <code>one</code><code>two</code>",
      ].join("\n"),
    );
    assert.deepEqual(
      [...element.querySelectorAll("h2")].map((heading) => heading.id),
      ["user-content-helloworld", "user-content-ab", "user-content-image-", "user-content-onetwo"],
    );
  });

  it("keeps fenced code unwrapped and hides invisibles while style toggles reuse its editor", async (testContext) => {
    await lumine.packages.activatePackage("language-text");
    testContext.mock.method(lumine.packages, "hasActivatedInitialPackages", () => true);
    lumine.config.set("editor.tabLength", 2);
    lumine.config.set("editor.showInvisibles", true);
    lumine.config.set("editor.softWrap", true);
    lumine.config.set("editor.invisibles", { tab: "→", eol: "¬", space: "·", cr: "¤" });
    const code = "\tfirst\tsecond\n\tthird";
    const markdown = `\`\`\`text\n${code}\n\`\`\``;
    const sourceEditor = await lumine.workspace.open();
    sourceEditor.setText(markdown);
    const MarkdownPreviewView = require("../../lib/markdown-preview-view");
    const preview = new MarkdownPreviewView({ editorId: sourceEditor.id });
    window.attachToDOM(preview.element);
    preview.element.style.width = "100px";
    let cachedEditor;
    try {
      for (const useGitHubStyle of [true, false, true, false]) {
        lumine.config.set("markdown-preview.useGitHubStyle", useGitHubStyle);
        await preview.renderMarkdown();
        const codeElement = preview.element.querySelector("lumine-text-editor");
        const codeEditor = codeElement.getModel();
        if (cachedEditor) assert.equal(codeEditor, cachedEditor);
        cachedEditor = codeEditor;
        assert.equal(codeEditor.getText(), code);
        assert.equal(codeEditor.getTabLength(), useGitHubStyle ? 8 : 2);
        assert.equal(codeEditor.isSoftWrapped(), false);
        assert.deepEqual(codeEditor.getInvisibles(), {});
        assert.equal(codeEditor.getScreenLineCount(), 2);
        codeEditor.component.updateSync();
        assert.equal(codeElement.querySelector(".invisible-character"), null);

        const html = await renderer.toHTML(markdown);
        const exported = document.createElement("div");
        exported.innerHTML = html;
        assert.equal(exported.querySelector(".invisible-character"), null);
        assert.equal(exported.querySelector("pre").style.tabSize, useGitHubStyle ? "8" : "2");
        assert.deepEqual(
          [...exported.querySelectorAll("pre .line")].map((line) => line.textContent),
          code.split("\n"),
        );
      }
    } finally {
      preview.destroy();
      sourceEditor.destroy();
    }
  });

  for (const useOriginalParser of [true, false]) {
    describe(`responsive images with ${useOriginalParser ? "marked" : "markdown-it"}`, () => {
      const filePath = path.join(__dirname, "../../spec", "fixtures", "subdir", "file.markdown");
      const imagePath = (name) => path.resolve(path.dirname(filePath), name);
      const imageURL = (name) => lumine.application.getMediaURL(imagePath(name));

      beforeEach(() => {
        lumine.config.set("markdown-preview.useOriginalParser", useOriginalParser);
      });

      it("resolves picture sources and raw image candidates beside the Markdown file", async () => {
        const element = await render(
          '<picture><source srcset="dark.png 1x, dark%20large.png 2x"><img src="light.png" srcset="small.png 480w, large.png 960w"></picture>',
          filePath,
        );
        assert.equal(
          element.querySelector("source").getAttribute("srcset"),
          `${imageURL("dark.png")} 1x, ${imageURL("dark large.png")} 2x`,
        );
        assert.equal(element.querySelector("img").getAttribute("src"), imageURL("light.png"));
        assert.equal(
          element.querySelector("img").getAttribute("srcset"),
          `${imageURL("small.png")} 480w, ${imageURL("large.png")} 960w`,
        );
      });

      it("resolves a Markdown image before exposing an existing local file URL", async () => {
        const element = await render("![Existing local image](file.markdown)", filePath);
        assert.equal(element.querySelector("img").getAttribute("src"), imageURL("file.markdown"));
      });

      it("preserves query strings and fragments and keeps window URLs out of exports", async () => {
        const markdown = '<img src="local%20name.svg?v=2#logo" srcset="other.png 2x">';
        const element = await render(markdown, filePath);
        assert.equal(
          element.querySelector("img").getAttribute("src"),
          imageURL("local name.svg") + "?v=2#logo",
        );
        const html = await renderer.toHTML(markdown, filePath);
        assert.ok(!html.includes("lumine-media:"));
        assert.ok(html.includes(pathToFileURL(imagePath("local name.svg")).href + "?v=2#logo"));
        assert.ok(html.includes(pathToFileURL(imagePath("other.png")).href + " 2x"));
      });

      it("rewrites GitHub blob images while preserving ordinary web URLs", async () => {
        const element = await render(
          [
            "![Ordinary](http://github.com/image3.png)",
            "",
            "![GitHub](https://github.com/lumine-code/lumine/blob/master/image.png)",
            "",
            "![Other](https://github.com.example.org/owner/repo/blob/main/image.png)",
            "",
            '<img alt="Raw" src="https://github.com/blob/blob/blob/master/image.png?raw=1#fragment">',
          ].join("\n"),
          filePath,
        );
        assert.equal(
          element.querySelector('img[alt="Ordinary"]').src,
          "http://github.com/image3.png",
        );
        assert.equal(
          element.querySelector('img[alt="GitHub"]').getAttribute("src"),
          "https://github.com/lumine-code/lumine/raw/master/image.png",
        );
        assert.equal(
          element.querySelector('img[alt="Other"]').getAttribute("src"),
          "https://github.com.example.org/owner/repo/blob/main/image.png",
        );
        assert.equal(
          element.querySelector('img[alt="Raw"]').getAttribute("src"),
          "https://github.com/blob/blob/raw/master/image.png?raw=1#fragment",
        );
      });

      it("retains data URL commas and remote URLs while localizing other candidates", async () => {
        const element = await render(
          '<img src="data:image/png;base64,AAAA" srcset="data:image/png;base64,AAAA 1x, https://example.com/image.png 2x, //cdn.example.com/image.png 3x, local.png 4x">',
          filePath,
        );
        assert.equal(
          element.querySelector("img").getAttribute("src"),
          "data:image/png;base64,AAAA",
        );
        assert.equal(
          element.querySelector("img").getAttribute("srcset"),
          `data:image/png;base64,AAAA 1x, https://example.com/image.png 2x, https://cdn.example.com/image.png 3x, ${imageURL("local.png")} 4x`,
        );
      });

      it("sanitizes every srcset candidate using the current protocol setting", async () => {
        const local = pathToFileURL(imagePath("image.png")).href;
        const drive =
          process.platform === "win32"
            ? lumine.application.getMediaURL(path.normalize("C:/images/example.png"))
            : "file:///C:/images/example.png";
        for (const allowUnsafeProtocols of [false, true, false]) {
          lumine.config.set("markdown-preview.allowUnsafeProtocols", allowUnsafeProtocols);
          const element = await render(
            `<picture><source srcset="javascript:alert(1) 1x, ${local} 2x, preview-image://custom 3x, C:/images/example.png 4x, safe.png 5x"><img src="https://example.com/image.png"></picture>`,
            filePath,
          );
          assert.equal(
            element.querySelector("source").getAttribute("srcset"),
            (allowUnsafeProtocols
              ? `${imageURL("image.png")} 2x, preview-image://custom 3x, ${drive} 4x, `
              : "") + `${imageURL("safe.png")} 5x`,
          );
        }
      });

      it("keeps authored relative paths when previewing an unsaved document", async () => {
        const element = await render(
          '<picture><source srcset="dark.png 1x"><img src="light.png"></picture>',
        );
        assert.equal(element.querySelector("img").getAttribute("src"), "light.png");
        assert.equal(element.querySelector("source").getAttribute("srcset"), "dark.png 1x");
      });

      it("selects picture sources using the forced GitHub theme and preserves media conditions", async () => {
        const markdown =
          '<picture><source media="screen and (PREFERS-COLOR-SCHEME: DARK)" srcset="dark.png"><source media="(prefers-color-scheme: light) and (min-width: 1px)" srcset="light.png"><img src="fallback.png"></picture>';
        lumine.config.set("markdown-preview.useGitHubStyle", true);
        for (const mode of ["light", "dark"]) {
          lumine.config.set("markdown-preview.gitHubStyleMode", mode);
          const element = await render(markdown, filePath);
          const [dark, light] = element.querySelectorAll("source");
          assert.equal(
            dark.media,
            `screen and ${mode === "dark" ? "(width >= 0px)" : "(width < 0px)"}`,
          );
          assert.equal(
            light.media,
            `${mode === "light" ? "(width >= 0px)" : "(width < 0px)"} and (min-width: 1px)`,
          );
          assert.equal(window.matchMedia(dark.media).matches, mode === "dark");
          assert.equal(window.matchMedia(light.media).matches, mode === "light");
        }
        for (const useGitHubStyle of [true, false]) {
          lumine.config.set("markdown-preview.useGitHubStyle", useGitHubStyle);
          lumine.config.set("markdown-preview.gitHubStyleMode", useGitHubStyle ? "auto" : "dark");
          const element = await render(markdown, filePath);
          assert.equal(
            element.querySelector("source").media,
            "screen and (PREFERS-COLOR-SCHEME: DARK)",
          );
        }
      });

      it("normalizes tight, loose and nested task lists to GitHub's read-only structure", async () => {
        const element = await render(
          "- [ ] First\n  - [x] Nested\n\n- [x] Second\n\n  More text\n\n- Ordinary",
        );
        const tasks = [...element.querySelectorAll("li.task-list-item")];
        assert.equal(tasks.length, 3);
        assert.equal(element.querySelectorAll("ul.contains-task-list").length, 2);
        assert.equal(element.querySelector("label"), null);
        assert.equal(element.querySelector("[id^=cbx_]"), null);
        assert.deepEqual(
          [...element.querySelectorAll("input")].map((checkbox) => checkbox.checked),
          [false, true, true],
        );
        for (const task of tasks) {
          const checkbox = task.querySelector("input");
          assert.equal(checkbox.disabled, true);
          assert.equal(checkbox.classList.contains("task-list-item-checkbox"), true);
        }
        assert.ok(element.textContent.includes("More text"));
        assert.ok(element.textContent.includes("Ordinary"));
      });
    });
  }
});
