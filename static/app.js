"use strict";

const $ = (id) => document.getElementById(id);
const state = { image: null, width: 0, height: 0, busy: false };

const elements = {
  dropzone: $("dropzone"),
  fileInput: $("fileInput"),
  emptyState: $("emptyState"),
  imageStage: $("imageStage"),
  preview: $("preview"),
  boxOverlay: $("boxOverlay"),
  boxLabel: $("boxLabel"),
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

function resetAnswer() {
  elements.results.hidden = true;
  elements.emptyResults.hidden = false;
  elements.boxOverlay.hidden = true;
  showError("");
}

function setImage(dataUrl) {
  state.image = dataUrl;
  const loaded = new Promise((resolve) => {
    elements.preview.onload = () => {
      state.width = elements.preview.naturalWidth;
      state.height = elements.preview.naturalHeight;
      resolve();
    };
  });
  elements.preview.src = dataUrl;
  elements.emptyState.hidden = true;
  elements.imageStage.hidden = false;
  elements.locateBtn.disabled = false;
  resetAnswer();
  setStatus("Image ready");
  return loaded;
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
  reader.onload = () => setImage(reader.result);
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