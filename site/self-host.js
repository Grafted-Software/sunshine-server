// Self-host page: each "Copy prompt" button copies the text of the <pre> its data-copy names.
// navigator.clipboard needs a secure context; the selection fallback covers older browsers.
document.addEventListener("click", async (e) => {
  const btn = e.target.closest("button[data-copy]");
  if (!btn) return;
  const pre = document.getElementById(btn.dataset.copy);
  const text = pre.textContent;
  let ok = false;
  try {
    await navigator.clipboard.writeText(text);
    ok = true;
  } catch {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.className = "offscreen";
    document.body.appendChild(ta);
    ta.select();
    try { ok = document.execCommand("copy"); } catch { ok = false; }
    ta.remove();
  }
  const status = document.querySelector(".copy-status");
  if (ok) {
    btn.textContent = "Copied";
    status.textContent = "Prompt copied. Paste it into your AI agent.";
    setTimeout(() => { btn.textContent = "Copy prompt"; }, 2500);
  } else {
    pre.closest("details").open = true;
    status.textContent = "Couldn't copy. The prompt is open below the button; select it and copy it.";
  }
});
