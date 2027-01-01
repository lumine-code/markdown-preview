"use strict";

// Keep the last rendered HTML for plain Markdown only. Links to other resources,
// raw HTML, form controls, fences, tables and equations need the entire
// rendering pipeline. This filter only selects reusable documents. Every
// element we insert still comes from the same sanitizer.
const MIN_MARKUP = 16 * 1024;
const MAX_MARKUP = 1024 * 1024;
// Admit structural tags and the two generated forms of GitHub heading.
// The links here point to a local fragment. All other attributes, tag
// types and spellings require the standard full-document pipeline.
// A blockquote may become an alert with an extra title paragraph.
const plainTags = /\/?(?:h[1-6]|p|strong|em|s|del|code|ul|ol|li|br|hr)/;
const heading = /h[1-6] id="user-content-[\p{L}\p{N}\p{M}_-]*"/u;
const anchor =
  /a id="user-content-[\p{L}\p{N}\p{M}_-]*" class="anchor" href="#[\p{L}\p{N}\p{M}_-]*" aria-hidden="true"/u;
const unsupported = new RegExp(
  "<(?!(?:" + [plainTags.source, heading.source, anchor.source, "/a"].join("|") + ")>)",
  "u",
);

function planUpdate(update, source, html, sanitize) {
  if (
    html.length < MIN_MARKUP ||
    html.length > MAX_MARKUP ||
    source.includes("<") ||
    unsupported.test(html)
  )
    return;
  update.html = html;
  const previous = update.previous;
  if (!previous || !previous.current() || html === previous.html) return;

  // Both parsers run on the complete source. A renamed heading can also
  // change a later ID or link. Require the exact same prefix and suffix
  // around one standalone output line.
  const before = previous.html;
  let i = 0;
  while (i < html.length && html.charCodeAt(i) === before.charCodeAt(i)) i++;
  if (!i || i >= before.length || i >= html.length) return;
  const start = html.lastIndexOf("\n", i - 1) + 1;
  const end = html.indexOf("\n", i);
  const oldEnd = before.indexOf("\n", i);
  if (
    end < 0 ||
    oldEnd < 0 ||
    end - start > 8192 ||
    oldEnd - start > 8192 ||
    before.slice(oldEnd) !== html.slice(end)
  )
    return;
  const oldBlock = before.slice(start, oldEnd);
  const block = html.slice(start, end);
  const tag = /^<(h[1-6]|p|li)(?: |>)/.exec(block)?.[1];
  if (
    !tag ||
    !oldBlock.startsWith("<" + tag) ||
    !oldBlock.endsWith("</" + tag + ">") ||
    !block.endsWith("</" + tag + ">")
  )
    return;

  // The allowed output has no attributes containing markup. Locate the
  // corresponding occurrence within this preview, including duplicate text.
  let index = 0,
    pos = -1;
  while ((pos = before.indexOf("<" + tag, pos + 1)) >= 0 && pos < start) index++;
  const target = previous.element.getElementsByTagName(tag)[index];
  if (
    !target ||
    (target.parentNode !== previous.element &&
      !(tag === "li" && target.parentNode.parentNode === previous.element))
  )
    return;
  const fragment = sanitize(block);
  if (fragment.childNodes.length !== 1 || fragment.firstElementChild?.localName !== tag) return;
  update.target = target;
  return fragment;
}

function remember(element, html, style) {
  const view = element.ownerDocument.defaultView;
  if (!html || !view?.MutationObserver) return null;
  const snapshot = { element, html, style, dispose, current };
  function dispose() {
    snapshot.html = null;
    observer.disconnect();
  }
  function check(changes) {
    for (const change of changes) {
      if (change.type !== "attributes" || change.target !== element) {
        dispose();
        break;
      }
    }
  }
  const observer = new view.MutationObserver(check);
  observer.observe(element, {
    childList: true,
    attributes: true,
    characterData: true,
    subtree: true,
  });
  function current() {
    if (snapshot.html) check(observer.takeRecords());
    return snapshot.html != null && element.ownerDocument.defaultView === view;
  }
  return snapshot;
}

module.exports = { planUpdate, remember };
