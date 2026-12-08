// Both parsers use numeric IDs independent of user labels.
const prefix = "footnote-";
const labelId = `${prefix}label`;

function referenceId(number, index = 0) {
  return `${prefix}ref-${number}${index > 0 ? `-${index + 1}` : ""}`;
}

function addMarkdownItFootnotes(markdown) {
  markdown.use(require("markdown-it-footnote"));
  const rules = markdown.renderer.rules;
  rules.footnote_block_open = () =>
    `<section class="footnotes" data-footnotes>\n<h2 id="${labelId}">Footnotes</h2>\n<ol>\n`;
  rules.footnote_open = (tokens, index) => `<li id="${prefix}${tokens[index].meta.id + 1}">`;

  rules.footnote_ref = (tokens, index) => {
    const { id, subId } = tokens[index].meta;
    const number = id + 1;
    return `<sup><a id="${referenceId(number, subId)}" href="#${prefix}${number}" data-footnote-ref aria-describedby="${labelId}">${number}</a></sup>`;
  };

  rules.footnote_anchor = (tokens, index) => {
    const { id, subId } = tokens[index].meta;
    const number = id + 1;
    const occurrence = subId > 0 ? `<sup>${subId + 1}</sup>` : "";
    return ` <a href="#${referenceId(number, subId)}" data-footnote-backref aria-label="Back to reference ${number}">↩${occurrence}</a>`;
  };
}

function createMarkedFootnotes() {
  const extension = require("marked-footnote")({ prefixId: prefix, headingClass: "" });
  const reference = extension.extensions.find(({ name }) => name === "footnoteRef");
  const block = extension.extensions.find(({ name }) => name === "footnotes");
  const renderReference = reference.renderer;
  const renderBlock = block.renderer;

  // marked-footnote uses the label to build IDs. Pass its assigned number to
  // the renderers so labels such as "ref-a" or "a-2" cannot collide with refs.
  reference.renderer = function (token) {
    return renderReference.call(this, { ...token, label: token.id });
  };
  block.renderer = function (token) {
    const items = token.items.map((item) => ({ ...item, label: item.refs[0].id }));
    return renderBlock.call(this, { ...token, items });
  };

  return extension;
}

module.exports = { addMarkdownItFootnotes, createMarkedFootnotes };
