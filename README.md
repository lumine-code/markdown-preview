# markdown-preview

Open a live, rendered preview of the Markdown in the current editor.

Fork of [pulsar-edit/pulsar](https://github.com/pulsar-edit/pulsar) (`packages/markdown-preview`).

## Features

- **Outline**: navigate rendered headings in Navigation Panel as the document changes.
- **Live preview**: renders equations and linked footnotes in the active Markdown file as you type.
- **Editor windows**: keeps selection, scrolling, styling and export dialogs local when a preview is detached.
- **Split pane**: opens the preview beside the source or in a new tab.
- **Tree view preview**: opens a preview straight from a Markdown file in the tree view.
- **Export**: copies HTML to the clipboard or saves the preview as HTML or PDF.
- **GitHub styling**: renders with GitHub.com typography, colors and spacing by default, in light, dark, or system mode.
- **Syntax styling**: follows the active syntax palette when GitHub styling is disabled, independently of the UI theme.
- **Zoom controls**: zooms the preview in and out or resets it to the default level.

![Markdown source beside the preview with GitHub light styling.](.github/demo.png)

![Markdown source beside the preview with GitHub dark styling.](.github/demo-2.png)

![Markdown source beside a preview that follows the light syntax palette.](.github/demo-3.png)

![Markdown source beside a preview that follows the dark syntax palette.](.github/demo-4.png)

## Installation

To install `markdown-preview` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/markdown-preview`.

## Commands

Commands available in `lumine-text-editor:not([mini]):not(.markdown-preview lumine-text-editor)` and `.markdown-preview`:

- `markdown-preview:toggle`: open or close the preview for the current editor,
- `markdown-preview:save-as-html`: save the rendered HTML to a file,
- `markdown-preview:export-to-pdf`: export the rendered preview to a PDF file.

Commands available in `lumine-text-editor:not([mini])`:

- `markdown-preview:copy-html`: copy the rendered HTML to the clipboard.

Commands available in `lumine-workspace`:

- `markdown-preview:toggle-break-on-single-newline`: toggle line breaks on single newlines,
- `markdown-preview:toggle-github-style`: toggle the GitHub.com preview style.

Commands available in `.markdown-preview`:

- `markdown-preview:select-all`: select all of the rendered content,
- `markdown-preview:zoom-in`: zoom the preview in,
- `markdown-preview:zoom-out`: zoom the preview out,
- `markdown-preview:reset-zoom`: reset the preview zoom to the default level.

Use **Open…** in the tree view to choose Markdown Preview for a file.

PDF export replaces the selected file after rendering completes. When Tasks is available, the export waits for existing writes to the selected destination.

## Usage

Write inline TeX as `$x^2$`, `\(x^2\)` or the GitHub form ``$`x^2`$``. For a centered equation, put `$$` above and below the formula, wrap it in `\[` and `\]` on a separate line or use a fenced `math` block. Escape a literal dollar sign as `\$`. Inline code and other code fences keep their literal text.

Both Markdown parsers use Lumine's local MathJax renderer. Copied and saved HTML embed equations as SVG, and PDF export prints the same equations. Turn off **Render Math** in the package settings to preview the file as ordinary Markdown.

The preview reuses unchanged equations as you edit, undo and redo. Define a macro before its first use. Editing or removing its definition updates later equations in the document. Each preview and export starts with fresh definitions.

When opening a document with at least 128 equations from the top, you can start reading while MathJax works. The preview shows up to 120 introductory blocks immediately and adds complete paragraphs, lists and tables in reading order as their equations become ready. When you scroll, MathJax continues converting equations while the preview briefly holds back blocks that are several screens away. The preview adds them below the text you are reading. It reserves the exact size of each equation so the browser can draw display equations as they approach the screen without moving earlier text. Code blocks and the content after them wait for the full result, as do restored scroll positions, edits and exports.

Fenced `csv` blocks render as tables in the preview and exports, with the first record used as the column headers. Separate fields with commas, enclose fields containing commas or line breaks in double quotes, and double any quotes inside a quoted field. A block stays as code if it contains invalid CSV or exceeds 100 records, 1,000 cells or 32 Ki UTF-16 units. A block also stays as code if it would take the document over 4,000 CSV table cells.

Click a file link such as `[Related document](related.md)` in the preview to open the existing file in the editor. Relative paths resolve from the Markdown document's directory. Inline and reference links support encoded filenames. The preview excludes the query and fragment from the filename and passes the fragment to the file viewer. For example, `[Section](guide.pdf#page=9)` opens page 9 in PDF View. Links beginning with `#` scroll within the preview.

Relative file links work with the default settings. Explicit `file://` URLs and absolute Windows paths require **Allow Unsafe Protocols**. Prefer relative links when sharing documentation.

Choosing None as the source editor's grammar pauses its preview and releases syntax highlighting resources. Selecting a grammar resumes rendering with the current source.

The pane-item metadata API exposes preview properties and the current source editor's text properties, including unsaved changes, to document inspectors.

## Customization

Preview and HTML conversion accept up to 2 Mi UTF-16 units of Markdown, checked before reading editor contents or passing text to a parser. Files are decoded incrementally under the same budget. Generated HTML is limited to 8 Mi UTF-16 units and 100,000 markup tokens before DOM construction. An exceeded limit is reported without truncating the source, and a smaller source can resume previewing. Code blocks above 65,536 units or 2,000 lines, and blocks beyond the first 128 highlighted blocks, retain their complete plain text without creating embedded syntax editors.

Adjust the preview's typography by adding CSS to your `styles.css`:

```css
.markdown-preview {
  font-size: 16px;
  max-width: 800px;
}
```

## Services

- `navigation.adapter`: provided to Navigation Panel to navigate headings in the rendered document.
- `background-tips.provider`: provided to background tips to suggest previewing Markdown.
- `tasks`: consumed to track ongoing exports.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
