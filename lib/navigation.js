const { CompositeDisposable, Disposable } = require("lumine");

// MathJax paints glyphs as SVG paths. Read the TeX in place of each image
// so a math-only heading still has a label, including inside links or emphasis.
function headingText(heading) {
  const formula = ".lumine-math[data-tex]";
  if (!heading.querySelector(formula)) return heading.textContent;
  let text = "";
  function visit(node) {
    if (node.nodeType === Node.TEXT_NODE) text += node.data;
    else if (node.matches?.(formula)) text += node.dataset.tex;
    else for (const child of node.childNodes) visit(child);
  }
  visit(heading);
  return text;
}

function collect(view) {
  const headers = [],
    stack = [],
    flat = [];
  if (!view.loaded) return { headers, flat };
  const seen = new Map();
  for (const node of view.element.querySelectorAll("h1,h2,h3,h4,h5,h6")) {
    if (node.closest("lumine-text-editor, pre, code, [hidden]")) continue;
    const level = Number(node.localName[1]);
    const text = headingText(node).replace(/\s+/g, " ").trim().slice(0, 1024);
    if (!text) continue;
    while (stack.length && stack.at(-1).level >= level) stack.pop();
    const parent = stack.at(-1);
    const list = parent?.children ?? headers;
    const path = [...(parent?.path ?? []), list.length];
    const key = node.id || text;
    const count = seen.get(key) ?? 0;
    seen.set(key, count + 1);
    const entry = { id: JSON.stringify([key, count]), text, level, children: [], path, node };
    list.push(entry);
    flat.push(entry);
    stack.push(entry);
    if (flat.length >= 5000) {
      Object.defineProperty(headers, "outlineStatus", {
        value: { complete: false, headingLimit: 5000, omittedRows: 0, labelPreviews: 0 },
      });
      break;
    }
  }
  return { headers, flat };
}

function observeHeaders(view, publish) {
  const root = view.element;
  let active,
    flat = [],
    disposed = false,
    scheduled = false,
    top = 0;
  function follow() {
    if (disposed || !flat.length || view.isPaneInactive() || !root.clientHeight) return;
    const y = root.getBoundingClientRect().top + 1;
    let lo = 0,
      hi = flat.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const node = flat[mid].node;
      const visible = node.closest("details:not([open])") ?? node;
      if (visible.getBoundingClientRect().top <= y) lo = mid + 1;
      else hi = mid;
    }
    const next = flat[lo - 1] ?? null;
    const direction = root.scrollTop - top;
    top = root.scrollTop;
    if (active === next) return;
    const changes = new Map();
    for (const entry of [active, next]) {
      if (!entry) continue;
      for (let i = 1; i <= entry.path.length; i++) {
        const path = entry.path.slice(0, i);
        changes.set(path.join("."), {
          path,
          currentCount: entry === next && i === path.length ? 1 : 0,
          stackCount: entry === next ? 1 : 0,
        });
      }
    }
    active = next;
    publish(null, {
      stateChanges: [...changes.values()],
      scrollDirection: direction,
      scrollBoundary: next ? null : "start",
    });
  }
  function schedule() {
    if (disposed || scheduled) return;
    scheduled = true;
    lumine.views.updateDocument(() => {
      scheduled = false;
      follow();
    });
  }
  function refresh() {
    const snapshot = collect(view);
    flat = snapshot.flat;
    active = undefined;
    publish(snapshot.headers, { loading: !!view.loading, instant: true });
    schedule();
  }
  root.addEventListener("scroll", schedule);
  root.addEventListener("load", schedule, true);
  root.addEventListener("toggle", schedule, true);
  // A retained viewport can keep its dimensions and scroll offset while
  // hidden. A tab switch alone may be the only signal to follow it again.
  const visibility = new MutationObserver(() => {
    if (!view.isPaneInactive()) schedule();
  });
  if (view.paneElement)
    visibility.observe(view.paneElement, { attributeFilter: ["data-pane-layout-inactive"] });
  const lease = new CompositeDisposable(
    view.onDidChangeMarkdown(refresh),
    view.emitter.on("clear-outline", refresh),
    view.onDidDestroy(() => lease.dispose()),
    new Disposable(() => {
      disposed = true;
      flat = [];
      visibility.disconnect();
      root.removeEventListener("scroll", schedule);
      root.removeEventListener("load", schedule, true);
      root.removeEventListener("toggle", schedule, true);
    }),
  );
  refresh();
  return lease;
}

function navigateTo(view, header, { focus = true } = {}) {
  const node = header.node;
  if (view.destroyed || view.element.inert || !view.element.contains(node)) return;
  for (
    let parent = node.parentElement;
    parent && parent !== view.element;
    parent = parent.parentElement
  ) {
    if (parent.localName === "details") parent.open = true;
  }
  view.scrollNavigation?.interrupt();
  node.scrollIntoView({ block: "start", inline: "nearest", container: "nearest" });
  lumine.scrollbars.reveal(view.element);
  if (focus) view.element.focus({ preventScroll: true });
}

module.exports = { observeHeaders, navigateTo };
