import { acceptedImages, bindImageDrop, screenshotFormat } from "./report-images.mjs";

(() => {
  const element = (name) => document.querySelector(`#report-${name}`);
  const dialog = element("dialog");
  const form = element("form");
  const message = element("message");
  const files = element("files");
  files.accept = acceptedImages;
  const include = element("include");
  const log = element("log");
  const status = element("status");
  const images = [];
  let snapshot;
  let working = false;

  function notify(text = "", error = false) {
    status.textContent = text;
    status.classList.toggle("error", error);
  }

  function updateActions() {
    const valid = Boolean(snapshot && (message.value.trim() || images.length));
    element("add").disabled = images.length >= 3;
    element("save").disabled = !valid;
    element("send").disabled = !valid || !snapshot?.canSend;
  }

  async function run(label, operation) {
    if (working) return;
    working = true;
    const focus = document.activeElement;
    form.querySelector("fieldset").disabled = true;
    notify(label);
    try {
      await operation();
    } catch (error) {
      notify(error.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, ""), true);
      status.scrollIntoView({ block: "nearest" });
    } finally {
      working = false;
      form.querySelector("fieldset").disabled = false;
      updateActions();
      if (dialog.open) {
        if (focus?.isConnected && !focus.disabled) focus.focus({ preventScroll: true });
        else message.focus();
      }
    }
  }

  function showDropTarget(active) {
    dialog.classList.toggle("dragging", active);
    const hint = images.length === 3 ? "Remove an image to add more"
      : active ? "Release to attach" : "Drag images here or paste";
    if (element("hint").textContent !== hint) element("hint").textContent = hint;
  }

  function renderImages() {
    const container = element("images");
    container.replaceChildren();
    showDropTarget(false);
    element("count").textContent = `${images.length} / 3`;
    images.forEach((image, index) => {
      const figure = document.createElement("figure");
      const preview = document.createElement("img");
      preview.draggable = false;
      preview.src = image.thumbnail;
      preview.alt = `Screenshot ${index + 1}`;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "×";
      remove.setAttribute("aria-label", `Remove screenshot ${index + 1}`);
      remove.addEventListener("click", () => {
        images.splice(index, 1);
        renderImages();
        updateActions();
        notify();
        element("add").focus();
      });
      figure.append(preview, remove);
      container.append(figure);
    });
  }

  // Re-encode only pixels, without original filenames, locations or EXIF metadata.
  async function screenshot(file) {
    const format = await screenshotFormat(file);
    const bitmap = await createImageBitmap(file).catch(() => { throw new Error("This image could not be read. Choose another image."); });
    try {
      if (bitmap.width * bitmap.height > 32_000_000) throw new Error("Crop this image to 32 megapixels or fewer.");
      const canvas = document.createElement("canvas");
      const scale = Math.min(1, 1920 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      const context = canvas.getContext("2d");
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      const { width, height } = canvas;
      const pixels = context.getImageData(0, 0, width, height).data;
      const thumbScale = Math.min(scale, 224 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * thumbScale));
      canvas.height = Math.max(1, Math.round(bitmap.height * thumbScale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      return { format, width, height, pixels, thumbnail: canvas.toDataURL("image/png") };
    } finally {
      bitmap.close();
    }
  }

  function attach(selected) {
    if (!selected.length) return;
    run("Preparing screenshots…", async () => {
      if (images.length + selected.length > 3) throw new Error("Attach up to three screenshots.");
      const prepared = [];
      for (const file of selected) prepared.push(await screenshot(file));
      images.push(...prepared);
      renderImages();
      notify();
    });
  }

  function complete(title, detail) {
    dialog.close();
    setActivity(title, detail, false, NOTICE_PIN_MS);
    elements.activity.scrollIntoView({ block: "nearest" });
  }

  function draft() {
    return {
      id: snapshot.id, message: message.value, includeLog: include.checked,
      images: images.map(({ format, width, height, pixels }) => ({ format, width, height, pixels }))
    };
  }

  async function openReport(context, droppedFiles) {
    if (dialog.open || working) return;
    resetDraft();
    element("destination").textContent = "Preparing report…";
    element("summary").textContent = "";
    element("send").hidden = true;
    element("preview").hidden = true;
    include.disabled = true;
    dialog.showModal();
    await run("Checking recent errors…", async () => {
      snapshot = await window.tunnelDeck.previewReport(context);
      message.value = snapshot.prefill;
      message.setSelectionRange(message.value.length, message.value.length);
      element("destination").textContent = snapshot.canSend
        ? "Send to your support team’s Google Drive or save a local copy."
        : "Save text or images in a ZIP. Nothing is sent automatically.";
      element("summary").textContent = snapshot.log ? "Optional · Includes app version, platform and route status." : "";
      log.textContent = snapshot.log;
      include.checked = false;
      include.disabled = !snapshot.log;
      element("preview").hidden = !snapshot.log;
      element("log-label").textContent = snapshot.log ? "Include error log" : "No recent errors found";
      element("send").hidden = !snapshot.canSend;
      element("save").classList.toggle("primary", !snapshot.canSend);
      notify();
    });
    if (droppedFiles && snapshot && dialog.open) attach(droppedFiles);
  }

  element("problem").addEventListener("click", () => openReport());
  element("activity").addEventListener("click", () => openReport({
    title: elements.activityTitle.textContent, message: elements.activityMessage.textContent
  }));
  element("check").addEventListener("click", () => openReport({
    title: "Update check failed", message: elements.updateFeedback.textContent
  }));
  element("update").addEventListener("click", () => openReport({
    title: "Update failed", message: elements.updateError.textContent
  }));

  dialog.addEventListener("cancel", (event) => { if (working) event.preventDefault(); });
  function resetDraft() {
    form.reset();
    snapshot = null;
    images.length = 0;
    renderImages();
    log.textContent = "";
    log.hidden = true;
    element("preview").textContent = "Preview";
    element("preview").setAttribute("aria-expanded", "false");
    notify();
  }
  // A delayed close event must never clear a newly opened draft.
  dialog.addEventListener("close", () => { if (!dialog.open) resetDraft(); });
  element("preview").addEventListener("click", () => {
    log.hidden = !log.hidden;
    element("preview").textContent = log.hidden ? "Preview" : "Hide log";
    element("preview").setAttribute("aria-expanded", String(!log.hidden));
  });
  element("cancel").addEventListener("click", () => dialog.close());
  message.addEventListener("input", updateActions);
  element("add").addEventListener("click", () => files.click());
  files.addEventListener("change", () => {
    attach([...files.files]);
    files.value = "";
  });
  bindImageDrop(dialog, {
    busy: () => working || !dialog.open,
    hover: showDropTarget,
    attach
  });
  const problem = element("problem");
  bindImageDrop(problem, {
    busy: () => working || dialog.open || problem.disabled,
    hover: (active) => problem.classList.toggle("dragging", active),
    attach: (selected) => openReport(undefined, selected)
  });
  dialog.addEventListener("paste", (event) => {
    if (!event.clipboardData.files.length) return;
    event.preventDefault();
    attach([...event.clipboardData.files]);
  });
  element("save").addEventListener("click", () => run("Saving report…", async () => {
    if (await window.tunnelDeck.saveReport(draft())) complete("Report saved", "Share the ZIP with support. Nothing was sent.");
    else notify("Save cancelled. Your draft is still here.");
  }));
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (!snapshot?.canSend || (!message.value.trim() && !images.length)) return;
    run("Sending report…", async () => {
      const id = await window.tunnelDeck.sendReport(draft());
      complete("Report received", `Your support reference is ${id}.`);
    });
  });
})();
