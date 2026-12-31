// Math conversion and DOM publication have different costs. Keep complete
// blocks in document order while the reader is moving. Detached fragments
// hold the original nodes so fallback, selection and SVG identity still work.
module.exports = function showOpening(view, render, first, count) {
  const port = view.element;
  const visible = () => port.isConnected && !view.isPaneInactive();
  if (
    count < 128 ||
    view.loaded ||
    !view.isCurrentRender(render) ||
    port.firstChild ||
    !visible() ||
    port.inert ||
    view.pendingScrollTop ||
    view.pendingScrollLeft
  )
    return;

  const fragment = first.getRootNode();
  const { signal } = render.controller;
  const ready = [];
  let stoppedAtCode = false;
  let lastTop = 0;
  const opening = { finish, pending: null };

  function finish() {
    signal.removeEventListener("abort", discard);
    port.removeAttribute("aria-busy");
    ready.length = 0;
    render.opening = null;
  }

  function discard() {
    finish();
    port.replaceChildren();
    port.classList.add("loading");
  }

  // Never split lists or tables. A code fence needs its editor and the
  // surrounding document, so leave it and all later blocks for the final pass.
  function take(next, limit = Infinity) {
    const part = fragment.ownerDocument.createDocumentFragment();
    while (fragment.firstChild && part.childElementCount < limit) {
      const block = fragment.firstChild;
      if (block.contains(next)) break;
      if (block.matches?.("pre") || block.querySelector?.("pre")) {
        stoppedAtCode = true;
        break;
      }
      part.appendChild(block);
    }
    if (part.childElementCount) return part;
    fragment.prepend(part);
  }

  function append(part) {
    view.prepareBlocks(part);
    if (!render.opening) {
      render.opening = opening;
      signal.addEventListener("abort", discard, { once: true });
      port.setAttribute("aria-busy", "true");
      port.classList.remove("loading");
    }
    port.appendChild(part);
  }

  // Keep the first fast wheel gesture away from the temporary bottom.
  const lead = take(first, 120);
  if (lead) append(lead);
  if (stoppedAtCode) return;

  // Extend the initial lead promptly. Once the first equations are mounted,
  // give continuous input more time, unless the reader is near the end.
  const pollMs = 48;
  const firstWaits = 1;
  const laterWaits = 9;
  let extended = false;
  let movingUntil = 0;
  function sample() {
    const top = port.scrollTop;
    const moved = lastTop !== top;
    lastTop = top;
    // Keep the latest offset even when the next block is needed immediately.
    // Once that block is in place an earlier movement must not defer the next.
    if (port.scrollHeight - top <= 3 * port.clientHeight) {
      movingUntil = 0;
      return "near";
    }
    const now = performance.now();
    // Equal offsets can also be the midpoint of a reversal. Leave room
    // for a second sample before flushing a backlog of distant blocks.
    if (moved) movingUntil = now + 80;
    return now < movingUntil ? "moving" : "stationary";
  }

  // One scheduled task owns the queue. Use the main scheduler because the
  // preview may leave an auxiliary window before the task runs.
  function schedule(waits) {
    return globalThis.scheduler.postTask(
      () => {
        if (render.opening !== opening || !view.isCurrentRender(render)) return;
        if (!visible()) {
          // Leave hidden layouts untouched. The next visible update or the
          // final pass will encounter these blocks in their original order.
          fragment.prepend(...ready);
          ready.length = 0;
        } else {
          if (waits < (extended ? laterWaits : firstWaits) && sample() === "moving")
            return schedule(waits + 1);
          append(ready.shift());
          extended = true;
          // Let the browser settle this insertion before reading geometry
          // for the next one. Never drain several batches in a single task.
          if (ready.length) return schedule(0);
        }
        opening.pending = null;
      },
      { signal, priority: "background", delay: waits ? pollMs : 0 },
    );
  }

  return (next) => {
    if (stoppedAtCode || !view.isCurrentRender(render) || !visible()) return;
    const part = take(next);
    if (!part) return;
    if (!render.opening) {
      extended = true;
      return append(part);
    }
    ready.push(part);
    if (opening.pending) return;
    const state = sample();
    if (state === "near") {
      extended = true;
      return append(ready.shift());
    }

    opening.pending = schedule(state === "moving" ? 1 : 0);
    // Keep conversion running even when idle. A queued background task
    // should not delay the worker's next batch.
    // The final pass awaits this same promise and handles any failure.
    opening.pending.catch(() => {});
  };
};
