"use strict";

const $ = (id) => document.getElementById(id);
const { cropPixels, planResize } = globalThis.JevGeometry;
const state = { image: null, width: 0, height: 0, busy: false, box: null, view: "whole" };

const elements = {
  dropzone: $("dropzone"),
  fileInput: $("fileInput"),
  emptyState: $("emptyState"),
  imageStage: $("imageStage"),
  preview: $("preview"),
  boxOverlay: $("boxOverlay"),
  boxLabel: $("boxLabel"),
  cropStage: $("cropStage"),
  cropCanvas: $("cropCanvas"),
  wholeViewBtn: $("wholeViewBtn"),
  cropViewBtn: $("cropViewBtn"),
  viewSize: $("viewSize"),
  target: $("target"),
  locateBtn: $("locateBtn"),
  sampleBtn: $("sampleBtn"),
  uploadBtn: $("uploadBtn"),
  status: $("status"),
  error: $("error"),
  emptyResults: $("emptyResults"),
  results: $("results"),
  raw: $("raw"),
};

function setStatus(label, mode = "idle") {
  elements.status.dataset.state = mode;
  elements.status.querySelector("span:last-child").textContent = label;
}

function showError(message) {
  elements.error.textContent = message;
  elements.error.hidden = !message;
}

function setView(mode) {
  const canCrop = Boolean(state.box && state.width > 0 && state.height > 0);
  state.view = mode === "crop" && canCrop ? "crop" : "whole";

  if (state.view === "crop") {
    const rect = cropPixels(state.box, state.width, state.height);
    const canvas = elements.cropCanvas;
    canvas.width = rect.width;
    canvas.height = rect.height;
    const context = canvas.getContext("2d");
    context.drawImage(
      elements.preview,
      rect.left, rect.top, rect.width, rect.height,
      0, 0, rect.width, rect.height
    );
    elements.imageStage.hidden = true;
    elements.cropStage.hidden = false;
    elements.viewSize.textContent = `${rect.width} × ${rect.height}px · crop`;
  } else {
    elements.cropStage.hidden = true;
    elements.imageStage.hidden = !state.image;
    elements.viewSize.textContent = state.width
      ? `${state.width} × ${state.height}px · whole`
      : "—";
  }

  const cropActive = state.view === "crop";
  elements.cropViewBtn.classList.toggle("is-active", cropActive);
  elements.wholeViewBtn.classList.toggle("is-active", !cropActive);
  elements.cropViewBtn.setAttribute("aria-pressed", String(cropActive));
  elements.wholeViewBtn.setAttribute("aria-pressed", String(!cropActive));
}

function resetAnswer() {
  state.box = null;
  elements.results.hidden = true;
  elements.emptyResults.hidden = false;
  elements.boxOverlay.hidden = true;
  elements.cropViewBtn.disabled = true;
  elements.wholeViewBtn.disabled = !state.image;
  setView("whole");
  showError("");
}

function loadImage(dataUrl) {
  return new Promise((resolve, reject) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => reject(new Error("The browser could not decode that image."));
    image.src = dataUrl;
  });
}

async function normalizeImage(dataUrl) {
  const image = await loadImage(dataUrl);
  const plan = planResize(image.naturalWidth, image.naturalHeight);
  const canvas = document.createElement("canvas");
  canvas.width = plan.canvasWidth;
  canvas.height = plan.canvasHeight;
  const context = canvas.getContext("2d");
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(
    image,
    plan.offsetX, plan.offsetY, plan.drawWidth, plan.drawHeight
  );

  const mime = dataUrl.startsWith("data:image/png") ? "image/png" : "image/jpeg";
  let normalized = canvas.toDataURL(mime, 0.92);
  if (normalized.length > 10_500_000 && mime === "image/png") {
    normalized = canvas.toDataURL("image/jpeg", 0.9);
  }
  if (normalized.length > 11_000_000) {
    throw new Error("The normalized image is still too large. Choose a smaller image.");
  }
  return {
    dataUrl: normalized,
    width: canvas.width,
    height: canvas.height,
    resized: plan.resized,
  };
}

async function setImage(dataUrl) {
  state.image = null;
  state.width = 0;
  state.height = 0;
  resetAnswer();
  setStatus("Normalizing image", "busy");

  const prepared = await normalizeImage(dataUrl);
  state.image = prepared.dataUrl;
  const loaded = new Promise((resolve, reject) => {
    elements.preview.onload = () => {
      state.width = elements.preview.naturalWidth;
      state.height = elements.preview.naturalHeight;
      if (state.view === "whole") {
        elements.viewSize.textContent = `${state.width} × ${state.height}px · whole`;
      }
      resolve();
    };
    elements.preview.onerror = () => reject(new Error("The browser could not display that image."));
  });
  elements.preview.src = prepared.dataUrl;
  elements.emptyState.hidden = true;
  elements.imageStage.hidden = false;
  elements.locateBtn.disabled = false;
  resetAnswer();
  setStatus(
    prepared.resized
      ? `Normalized to ${prepared.width}×${prepared.height}`
      : "Image ready"
  );
  await loaded;
  return prepared;
}

function readFile(file) {
  if (!file || !["image/jpeg", "image/png"].includes(file.type)) {
    showError("Choose a PNG or JPEG image.");
    return;
  }
  if (file.size > 8 * 1024 * 1024) {
    showError("That image is larger than 8 MB. Choose a smaller file.");
    return;
  }
  const reader = new FileReader();
  reader.onload = async () => {
    try {
      await setImage(reader.result);
    } catch (error) {
      showError(error.message);
      setStatus("Needs attention", "error");
    }
  };
  reader.onerror = () => showError("The browser could not read that image.");
  reader.readAsDataURL(file);
}

async function loadSample({ run = false } = {}) {
  showError("");
  try {
    const response = await fetch("/static/sample.jpg");
    if (!response.ok) throw new Error("Sample image failed to load");
    const blob = await response.blob();
    const dataUrl = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
    elements.target.value = "the cat's face in the photo";
    await setImage(dataUrl);
    if (run) await locate();
  } catch (error) {
    showError(error.message);
  }
}

function percent(value) {
  return typeof value === "number" ? `${(value * 100).toFixed(1)}%` : "—";
}

function coordinate(edge, value, size) {
  if (typeof value !== "number") return "—";
  return `${value.toFixed(3)} · ${Math.round(value * size)}px`;
}

function renderAnswer(result) {
  const box = result.box;
  elements.boxOverlay.style.left = `${box.left * 100}%`;
  elements.boxOverlay.style.top = `${box.top * 100}%`;
  elements.boxOverlay.style.width = `${(box.right - box.left) * 100}%`;
  elements.boxOverlay.style.height = `${(box.bottom - box.top) * 100}%`;
  elements.boxLabel.textContent = result.target;
  elements.boxOverlay.hidden = false;

  state.box = result.box;
  elements.cropViewBtn.disabled = false;
  elements.wholeViewBtn.disabled = false;
  setView("whole");

  $("present").textContent = percent(result.present);
  $("confidence").textContent = percent(result.confidence);
  $("top").textContent = coordinate("top", box.top, state.height);
  $("right").textContent = coordinate("right", box.right, state.width);
  $("bottom").textContent = coordinate("bottom", box.bottom, state.height);
  $("left").textContent = coordinate("left", box.left, state.width);

  const usage = result.usage || {};
  $("model").textContent = result.model || "typesafe/jev-1.14";
  $("latency").textContent = `${result.latency_ms} ms`;
  $("cost").textContent =
    typeof usage.cost === "number" ? `$${usage.cost.toFixed(6)}` : "cost n/a";
  elements.raw.textContent = JSON.stringify(result.raw, null, 2);

  elements.emptyResults.hidden = true;
  elements.results.hidden = false;
}

async function locate() {
  if (!state.image || state.busy) return;
  state.busy = true;
  elements.locateBtn.disabled = true;
  elements.locateBtn.classList.add("busy");
  elements.locateBtn.querySelector(".button-label").textContent = "Asking Jev…";
  setStatus("Deciding", "busy");
  showError("");

  try {
    const response = await fetch("/api/locate", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ image: state.image, target: elements.target.value }),
    });
    const result = await response.json();
    if (!response.ok) throw new Error(result.error || `Request failed (${response.status})`);
    renderAnswer(result);
    setStatus("Box returned", "success");
  } catch (error) {
    showError(error.message);
    setStatus("Needs attention", "error");
  } finally {
    state.busy = false;
    elements.locateBtn.disabled = false;
    elements.locateBtn.classList.remove("busy");
    elements.locateBtn.querySelector(".button-label").textContent = "Locate with Jev";
  }
}

elements.uploadBtn.addEventListener("click", () => elements.fileInput.click());
elements.fileInput.addEventListener("change", () => readFile(elements.fileInput.files[0]));
elements.sampleBtn.addEventListener("click", () => loadSample({ run: true }));
elements.locateBtn.addEventListener("click", locate);
elements.target.addEventListener("input", resetAnswer);
elements.wholeViewBtn.addEventListener("click", () => setView("whole"));
elements.cropViewBtn.addEventListener("click", () => setView("crop"));

for (const eventName of ["dragenter", "dragover"]) {
  elements.dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    elements.dropzone.classList.add("dragging");
  });
}
for (const eventName of ["dragleave", "drop"]) {
  elements.dropzone.addEventListener(eventName, (event) => {
    event.preventDefault();
    elements.dropzone.classList.remove("dragging");
  });
}
elements.dropzone.addEventListener("drop", (event) => {
  readFile(event.dataTransfer.files[0]);
});

loadSample();