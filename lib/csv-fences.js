const MAX_ROWS = 100;
const MAX_CELLS = 1000;
const MAX_SOURCE_UNITS = 32 * 1024;
const MAX_DOCUMENT_CELLS = 4000;

const escapedCharacters = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  ":": "&#58;",
  "\0": "&#xfffd;",
};

function renderRow(row, tag) {
  const attributes = tag === "th" ? ' scope="col"' : "";
  const cells = row.map((field) => {
    // Hide the start of emoji shortcodes from Marked's pass over the HTML.
    const text = field.replace(
      /[&<>\0]|:(?=[a-z0-9_+-]+:)/g,
      (character) => escapedCharacters[character],
    );
    return `<${tag}${attributes}>${text}</${tag}>`;
  });
  return `<tr>${cells.join("")}</tr>`;
}

function createCsvFenceRenderer() {
  let remainingCells = MAX_DOCUMENT_CELLS;
  return (info, text) => {
    if (!info || !/^csv(?:\s|$)/i.test(info.trimStart()) || !text || remainingCells === 0) {
      return null;
    }
    // Markdown-it retains the final fence newline, which Marked may omit.
    const hasFinalNewline = text.endsWith("\n");
    if (text.length - Number(hasFinalNewline) > MAX_SOURCE_UNITS) return null;

    const { parse, CsvError } = require("csv-parse/sync");
    const cellLimit = Math.min(MAX_CELLS, remainingCells);
    let rows = 0;
    let cells = 0;
    let records;
    try {
      records = parse(hasFinalNewline ? text : `${text}\n`, {
        bom: true,
        on_record(record) {
          rows++;
          cells += record.length;
          if (rows > MAX_ROWS || cells > cellLimit) {
            throw new RangeError("CSV table exceeds the preview limit");
          }
          return record;
        },
      });
    } catch (error) {
      if (error instanceof CsvError || error instanceof RangeError) return null;
      throw error;
    }

    if (records.length === 0) return null;
    remainingCells -= cells;
    const [header, ...body] = records;
    return (
      '<table class="markdown-preview-csv" style="white-space: pre-wrap">' +
      `<thead>${renderRow(header, "th")}</thead>` +
      `<tbody>${body.map((row) => renderRow(row, "td")).join("")}</tbody></table>\n`
    );
  };
}

function addMarkdownItCsvFences(markdown) {
  const renderCsv = createCsvFenceRenderer();
  const renderFence = markdown.renderer.rules.fence;
  markdown.renderer.rules.fence = function (tokens, index, options, env, renderer) {
    const { info, content } = tokens[index];
    return (
      renderCsv(info, content) ?? renderFence.call(this, tokens, index, options, env, renderer)
    );
  };
}

module.exports = { createCsvFenceRenderer, addMarkdownItCsvFences };
