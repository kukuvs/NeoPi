// Safe local compatibility layer for selected Orca UI behavior.
// It never executes, submits, inspects, or transmits draft text or tool payloads.
const FRAMES = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
const FRAME_MS = 80;

function safeText(value: unknown): string {
  return String(value || "").replace(/[\x00-\x1f\x7f-\x9f\u2028\u2029]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
}

function titleText(pi: any, ctx: any, marker: string): string {
  const cwd = safeText(String(ctx?.cwd || "").split(/[\\/]/).filter(Boolean).at(-1)) || "NeoPi";
  const session = safeText(typeof pi.getSessionName === "function" ? pi.getSessionName() : "");
  return `${marker === "-" ? "π -" : `${marker} π -`} ${session ? `${session} - ` : ""}${cwd}`;
}

function safeTitle(pi: any, ctx: any, marker: string): void {
  try {
    if (typeof ctx?.ui?.setTitle !== "function") return;
    ctx.ui.setTitle(titleText(pi, ctx, marker));
  } catch { /* UI can be disposed during session replacement. */ }
}

export default function installNeoPiOrca(pi: any): void {
  // Subagents must not retain an inherited draft in their process environment.
  if (process.env.PI_SUBAGENT_AGENT) delete process.env.ORCA_PI_PREFILL;
  let timer: ReturnType<typeof setInterval> | undefined;
  let frame = 0;
  let busy = false;
  let promptDepth = 0;
  let lastCtx: any;
  let prefillConsumed = false;

  const stop = (ctx = lastCtx) => {
    if (timer) clearInterval(timer);
    timer = undefined;
    busy = false;
    safeTitle(pi, ctx, promptDepth ? "!" : "-");
  };
  const paint = () => {
    if (!busy || !lastCtx) return;
    try {
      lastCtx.ui?.setTitle?.(titleText(pi, lastCtx, FRAMES[frame++ % FRAMES.length]));
    } catch { stop(); }
  };
  const status = (text: string | undefined) => {
    try { lastCtx?.ui?.setStatus?.("neopi-agent", text); } catch { /* UI may be gone. */ }
  };

  pi.on("session_start", (event: any, ctx: any) => {
    // Consume synchronously at the first session boundary so later child workers
    // cannot inherit the draft. It is installed only as visible editor text.
    const draft = process.env.ORCA_PI_PREFILL;
    delete process.env.ORCA_PI_PREFILL;
    const canPrefill = !prefillConsumed && !process.env.PI_SUBAGENT_AGENT && !!process.env.ORCA_PANE_KEY &&
      event?.reason === "startup" && ctx?.hasUI !== false && typeof ctx?.ui?.setEditorText === "function";
    prefillConsumed = true;
    stop(ctx);
    lastCtx = ctx;
    promptDepth = 0;
    status("● Готов");
    safeTitle(pi, ctx, "-");
    if (canPrefill && draft) {
      try {
        if (typeof ctx.ui.getEditorText === "function" && !ctx.ui.getEditorText()) ctx.ui.setEditorText(draft);
      } catch { /* Leave the editor unchanged if its UI is unavailable. */ }
    }
  });
  pi.on("agent_start", (_event: any, ctx: any) => {
    lastCtx = ctx;
    promptDepth = 0;
    busy = true;
    frame = 0;
    status("● В работе");
    paint();
    if (!timer) {
      timer = setInterval(paint, FRAME_MS);
      if (typeof timer.unref === "function") timer.unref();
    }
  });
  pi.on("ui_prompt_start", (_event: any, ctx: any) => {
    lastCtx = ctx;
    promptDepth++;
    status("? Жду решения");
    safeTitle(pi, ctx, "!");
  });
  pi.on("ui_prompt_end", (_event: any, ctx: any) => {
    lastCtx = ctx;
    promptDepth = Math.max(0, promptDepth - 1);
    status(promptDepth ? "? Жду решения" : busy ? "● В работе" : "● Готов");
    if (!busy) safeTitle(pi, ctx, promptDepth ? "!" : "-");
  });
  pi.on("agent_settled", (_event: any, ctx: any) => {
    busy = false;
    if (timer) clearInterval(timer);
    timer = undefined;
    status(promptDepth ? "? Жду решения" : "● Готов");
    safeTitle(pi, ctx, promptDepth ? "!" : "-");
  });
  pi.on("agent_end", (event: any, ctx: any) => {
    if (event?.willContinue) return;
    busy = false;
    if (timer) clearInterval(timer);
    timer = undefined;
    status(promptDepth ? "? Жду решения" : "● Готов");
    safeTitle(pi, ctx, promptDepth ? "!" : "-");
  });
  pi.on("session_shutdown", (_event: any, ctx: any) => {
    stop(ctx);
    status(undefined);
  });
}
