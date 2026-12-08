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
  const definition = extension.extensions.find(({ name }) => name === "footnote");
  const reference = extension.extensions.find(({ name }) => name === "footnoteRef");
  const block = extension.extensions.find(({ name }) => name === "footnotes");
  const renderReference = reference.renderer;
  const renderBlock = block.renderer;

  // Let a definition interrupt a paragraph. Marked's start hook receives the
  // remaining source minus its first character, so a one-character first
  // line leaves a leading newline. Limit lookahead to the current paragraph.
  definition.start = function (source) {
    const offset = source.startsWith("\n") ? 1 : 0;
    const paragraph = this.lexer.tokenizer.rules.block.paragraph.exec(source.slice(offset))?.[0];
    return paragraph == null
      ? -1
      : source.slice(0, paragraph.length + offset).search(/\n(?=\[\^[^\]\n]+\]:)/);
  };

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

function pruneUnreachableFootnotes(fragment) {
  const list = fragment.querySelector(`section.footnotes[data-footnotes] > h2#${labelId} + ol`);
  if (!list) return;

  const section = list.parentElement;
  const notesByTarget = new Map(Array.from(list.children, (note) => [`#${note.id}`, note]));
  const referencesByNote = new Map();
  const roots = [fragment];

  // Follow references from the body, then from each reached note. A reference
  // in an unused definition cannot make its target or its backlink visible.
  for (const root of roots) {
    for (const reference of root.querySelectorAll("a[data-footnote-ref]")) {
      if (root === fragment && section.contains(reference)) continue;
      const note = notesByTarget.get(reference.getAttribute("href"));
      if (!note) continue;
      const references = referencesByNote.get(note);
      if (references) {
        references.push(reference);
      } else {
        referencesByNote.set(note, [reference]);
        roots.push(note);
      }
    }
  }

  if (referencesByNote.size === 0) {
    section.remove();
    return;
  }

  let number = 0;
  for (const note of notesByTarget.values()) {
    const references = referencesByNote.get(note);
    if (!references) {
      note.remove();
      continue;
    }

    // Keep the numbers shown in references in sync with the shortened list.
    // The existing fragment IDs still identify the same notes and references.
    const caption = String(++number);
    const targets = new Set();
    for (const reference of references) {
      if (reference.textContent !== caption) reference.textContent = caption;
      targets.add(`#${reference.id}`);
    }

    const label = `Back to reference ${caption}`;
    let occurrence = 0;
    for (const backlink of note.querySelectorAll("a[data-footnote-backref]")) {
      if (!targets.has(backlink.getAttribute("href"))) {
        backlink.remove();
        continue;
      }

      if (backlink.getAttribute("aria-label") !== label) backlink.setAttribute("aria-label", label);
      occurrence++;
      const suffix = backlink.querySelector("sup");
      if (!suffix) continue;
      if (occurrence === 1) suffix.remove();
      else if (suffix.textContent !== String(occurrence)) suffix.textContent = String(occurrence);
    }
  }
}

module.exports = { addMarkdownItFootnotes, createMarkedFootnotes, pruneUnreachableFootnotes };
