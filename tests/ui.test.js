const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");
const TEST_OPENROUTER_KEY = "sk-or-" + "test".repeat(8);

function loadApp() {
  const drawCalls = [];
  const elements = {};

  function FakeImage() {
    this.naturalWidth = 100;
    this.naturalHeight = 100;
    this.onload = null;
    this.onerror = null;
  }
  Object.defineProperty(FakeImage.prototype, "src", {
    get() {
      return this._src;
    },
    set(value) {
      this._src = value;
      queueMicrotask(() => {
        if (this.onload) this.onload();
      });
    },
  });

  function makeElement(id) {
    const classes = new Set();
    return {
      id,
      hidden: false,
      disabled: false,
      value: "",
      style: {},
      dataset: {},
      textContent: "",
      naturalWidth: 1000,
      naturalHeight: 500,
      focus() {},
      listeners: {},
      addEventListener(type, handler) {
        if (!this.listeners[type]) this.listeners[type] = [];
        this.listeners[type].push(handler);
      },
      classList: {
        add: (...names) => names.forEach((name) => classes.add(name)),
        remove: (...names) => names.forEach((name) => classes.delete(name)),
        toggle: (name, force) => {
          const enabled = force === undefined ? !classes.has(name) : force;
          if (enabled) classes.add(name);
          else classes.delete(name);
          return enabled;
        },
        contains: (name) => classes.has(name),
      },
      attributes: {},
      setAttribute(name, value) {
        this.attributes[name] = String(value);
      },
      getAttribute(name) {
        return this.attributes[name];
      },
      querySelector(selector) {
        if (!this.children) this.children = {};
        if (!this.children[selector]) this.children[selector] = makeElement(`${id}:${selector}`);
        return this.children[selector];
      },
    };
  }

  const ids = [
    "dropzone", "fileInput", "emptyState", "imageStage", "preview",
    "boxOverlay", "boxLabel", "cropStage", "cropCanvas", "wholeViewBtn",
    "cropViewBtn", "viewSize", "target", "threshold", "thresholdValue",
    "locateBtn", "sampleBtn", "uploadBtn", "status", "error",
    "emptyResults", "results", "noResult", "metricGrid", "coordinates",
    "raw", "keyModal", "keyForm", "apiKeyInput", "keyError", "keyBtn", "closeKeyBtn",
    "keyStatus", "forgetKeyBtn",
  ];
  for (const id of ids) elements[id] = makeElement(id);
  elements.keyModal.hidden = true;
  elements.cropCanvas.getContext = () => ({
    drawImage: (...args) => drawCalls.push(args),
  });

  let previewSource = "";
  Object.defineProperty(elements.preview, "src", {
    get() {
      return previewSource;
    },
    set(value) {
      previewSource = value;
      queueMicrotask(() => {
        if (elements.preview.onload) elements.preview.onload();
      });
    },
  });

  const document = {
    body: { style: {} },
    listeners: {},
    getElementById(id) {
      if (!elements[id]) elements[id] = makeElement(id);
      return elements[id];
    },
    createElement(tag) {
      if (tag !== "canvas") return makeElement(tag);
      return {
        width: 0,
        height: 0,
        getContext: () => ({
          fillStyle: "",
          fillRect() {},
          drawImage() {},
        }),
        toDataURL: (mime) => `data:${mime};base64,bm9ybWFsaXplZA==`,
      };
    },
    addEventListener(type, handler) {
      if (!this.listeners[type]) this.listeners[type] = [];
      this.listeners[type].push(handler);
    },
  };
  class FakeFileReader {
    constructor() {
      this.result = null;
      this.onload = null;
      this.onerror = null;
    }
    readAsDataURL() {
      this.result = "data:image/png;base64,b3JpZ2luYWw=";
      queueMicrotask(() => {
        if (this.onload) this.onload();
      });
    }
  }
  const storage = new Map();
  const context = vm.createContext({
    console,
    document,
    Image: FakeImage,
    FileReader: FakeFileReader,
    TEST_OPENROUTER_KEY,
    setTimeout,
    sessionStorage: {
      getItem: (key) => (storage.has(key) ? storage.get(key) : null),
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: (key) => storage.delete(key),
    },
    fetch: () => new Promise(() => {}),
  });
  context.globalThis = context;
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, "static/geometry.js"), "utf8"),
    context
  );
  vm.runInContext(fs.readFileSync(path.join(ROOT, "static/app.js"), "utf8"), context);
  return { context, elements, drawCalls, storage, document };
}

test("crop view draws the generated box and whole view restores the image", () => {
  const { context, elements, drawCalls } = loadApp();
  vm.runInContext(`
    state.image = "data:image/jpeg;base64,test";
    state.width = 1000;
    state.height = 500;
    state.box = { left: 0.31, top: 0.09, right: 0.65, bottom: 0.59 };
    elements.cropViewBtn.disabled = false;
    elements.wholeViewBtn.disabled = false;
    setView("crop");
  `, context);

  assert.equal(elements.cropStage.hidden, false);
  assert.equal(elements.imageStage.hidden, true);
  assert.equal(elements.cropCanvas.width, 340);
  assert.equal(elements.cropCanvas.height, 250);
  assert.deepEqual(drawCalls[0].slice(1), [310, 45, 340, 250, 0, 0, 340, 250]);
  assert.equal(elements.viewSize.textContent, "340 × 250px · crop");
  assert.equal(elements.cropViewBtn.getAttribute("aria-pressed"), "true");

  vm.runInContext('setView("whole")', context);
  assert.equal(elements.cropStage.hidden, true);
  assert.equal(elements.imageStage.hidden, false);
  assert.equal(elements.viewSize.textContent, "1000 × 500px · whole");
  assert.equal(elements.wholeViewBtn.getAttribute("aria-pressed"), "true");
});

test("crop view is unavailable until a box exists", () => {
  const { context, elements } = loadApp();
  vm.runInContext(`
    state.image = "data:image/jpeg;base64,test";
    state.width = 1000;
    state.height = 500;
    state.box = null;
    setView("crop");
  `, context);
  assert.equal(vm.runInContext("state.view", context), "whole");
  assert.equal(elements.cropStage.hidden, true);
});

test("below-threshold answers render no result and hide the box", () => {
  const { context, elements } = loadApp();
  vm.runInContext(`
    state.image = "data:image/jpeg;base64,test";
    state.width = 1000;
    state.height = 500;
    renderAnswer({
      found: false,
      present: 0.2,
      threshold: 0.5,
      box: null,
      confidence: null,
      target: "the cat",
      model: "typesafe/jev-1.14-20261014",
      latency_ms: 12,
      usage: { cost: 0.001 },
      raw: { answers: {} }
    });
  `, context);
  assert.equal(elements.noResult.hidden, false);
  assert.equal(elements.metricGrid.hidden, true);
  assert.equal(elements.coordinates.hidden, true);
  assert.equal(elements.boxOverlay.hidden, true);
  assert.equal(elements.cropViewBtn.disabled, true);
  assert.equal(vm.runInContext("state.box", context), null);
  assert.match(elements.noResult.textContent, /20\.0%/);
  assert.match(elements.noResult.textContent, /50\.0%/);
});

test("above-threshold answers restore the box and metrics", () => {
  const { context, elements } = loadApp();
  vm.runInContext(`
    state.image = "data:image/jpeg;base64,test";
    state.width = 1000;
    state.height = 500;
    renderAnswer({
      found: true,
      present: 0.9,
      threshold: 0.5,
      box: { top: 0.1, bottom: 0.6, left: 0.2, right: 0.7 },
      confidence: 0.9,
      target: "the cat",
      model: "typesafe/jev-1.14-20261014",
      latency_ms: 12,
      usage: { cost: 0.001 },
      raw: { answers: {} }
    });
  `, context);
  assert.equal(elements.noResult.hidden, true);
  assert.equal(elements.metricGrid.hidden, false);
  assert.equal(elements.coordinates.hidden, false);
  assert.equal(elements.cropViewBtn.disabled, false);
  assert.equal(vm.runInContext("state.box.left", context), 0.2);
});

test("the presence threshold is adjustable", () => {
  const { context, elements } = loadApp();
  elements.threshold.value = "0.75";
  for (const handler of elements.threshold.listeners.input) handler();
  assert.equal(vm.runInContext("state.threshold", context), 0.75);
  assert.equal(elements.thresholdValue.textContent, "75%");
});

test("threshold changes re-evaluate the last response without a new request", () => {
  const { context, elements } = loadApp();
  vm.runInContext(`
    state.image = "data:image/jpeg;base64,test";
    state.width = 1000;
    state.height = 500;
    renderAnswer({
      found: true,
      present: 0.8,
      threshold: 0.5,
      box: { top: 0.1, bottom: 0.6, left: 0.2, right: 0.7 },
      confidence: 0.9,
      target: "the cat",
      model: "typesafe/jev-1.14-20261014",
      latency_ms: 12,
      usage: { cost: 0.001 },
      raw: { answers: {
        present: { type: "noul", noul: 0.8 },
        target: {
          type: "box",
          box: { top: 0.1, bottom: 0.6, left: 0.2, right: 0.7 },
          confidence: 0.9
        }
      } }
    });
  `, context);

  elements.threshold.value = "0.9";
  for (const handler of elements.threshold.listeners.input) handler();
  assert.equal(vm.runInContext("state.box", context), null);
  assert.equal(elements.noResult.hidden, false);
  assert.equal(elements.metricGrid.hidden, true);

  elements.threshold.value = "0.7";
  for (const handler of elements.threshold.listeners.input) handler();
  assert.equal(vm.runInContext("state.box.left", context), 0.2);
  assert.equal(elements.noResult.hidden, true);
  assert.equal(elements.metricGrid.hidden, false);
});

test("setImage normalizes uploads into Jev's dimension bounds", async () => {
  const { context, elements } = loadApp();
  elements.preview.naturalWidth = 280;
  elements.preview.naturalHeight = 280;
  await vm.runInContext(
    'setImage("data:image/jpeg;base64,b3JpZ2luYWw=")',
    context
  );
  assert.equal(
    vm.runInContext("state.image", context),
    "data:image/jpeg;base64,bm9ybWFsaXplZA=="
  );
  assert.equal(vm.runInContext("state.width", context), 280);
  assert.equal(vm.runInContext("state.height", context), 280);
  assert.equal(elements.viewSize.textContent, "280 × 280px · whole");
  assert.equal(elements.locateBtn.disabled, false);
});

test("Enter locates while Shift+Enter leaves the newline alone", () => {
  const { context, elements } = loadApp();
  vm.runInContext(`
    state.apiKey = TEST_OPENROUTER_KEY;
    state.image = "data:image/jpeg;base64,test";
  `, context);

  const enter = {
    key: "Enter",
    shiftKey: false,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  for (const handler of elements.target.listeners.keydown) handler(enter);
  assert.equal(enter.defaultPrevented, true);
  assert.equal(vm.runInContext("state.busy", context), true);

  const shiftEnter = {
    key: "Enter",
    shiftKey: true,
    isComposing: false,
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  const fresh = loadApp();
  vm.runInContext(`
    state.apiKey = TEST_OPENROUTER_KEY;
    state.image = "data:image/jpeg;base64,test";
  `, fresh.context);
  for (const handler of fresh.elements.target.listeners.keydown) handler(shiftEnter);
  assert.equal(shiftEnter.defaultPrevented, false);
  assert.equal(vm.runInContext("state.busy", fresh.context), false);
});

test("pasting an image loads it and leaves text paste alone", async () => {
  const { context, elements, document } = loadApp();
  const file = { type: "image/png", size: 1024 };
  const imagePaste = {
    clipboardData: {
      items: [{ kind: "file", type: "image/png", getAsFile: () => file }],
    },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  for (const handler of document.listeners.paste) handler(imagePaste);
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(imagePaste.defaultPrevented, true);
  assert.equal(
    vm.runInContext("state.image", context),
    "data:image/png;base64,bm9ybWFsaXplZA=="
  );
  assert.equal(elements.locateBtn.disabled, false);

  const textPaste = {
    clipboardData: { items: [{ kind: "string", type: "text/plain" }] },
    defaultPrevented: false,
    preventDefault() { this.defaultPrevented = true; },
  };
  for (const handler of document.listeners.paste) handler(textPaste);
  assert.equal(textPaste.defaultPrevented, false);
});

test("setApiKey stores a valid key and updates the UI", () => {
  const { context, elements, storage } = loadApp();
  const saved = vm.runInContext(
    "setApiKey(TEST_OPENROUTER_KEY)",
    context
  );
  assert.equal(saved, true);
  assert.equal(vm.runInContext("state.apiKey", context), TEST_OPENROUTER_KEY);
  assert.equal(storage.get("jev-box-openrouter-key"), TEST_OPENROUTER_KEY);
  assert.equal(elements.keyStatus.textContent, "set");
  assert.equal(elements.keyModal.hidden, true);
});

test("invalid keys are rejected without being stored", () => {
  const { context, elements, storage } = loadApp();
  const saved = vm.runInContext('setApiKey("not-a-key")', context);
  assert.equal(saved, false);
  assert.equal(vm.runInContext("state.apiKey", context), null);
  assert.equal(storage.has("jev-box-openrouter-key"), false);
  assert.equal(elements.keyError.hidden, false);
});

test("the page loads without locking scroll and the key prompt can be dismissed", () => {
  const { context, elements, document } = loadApp();
  assert.equal(elements.keyModal.hidden, true);
  assert.equal(document.body.style.overflow, undefined);

  vm.runInContext("openKeyModal()", context);
  assert.equal(elements.keyModal.hidden, false);
  assert.equal(document.body.style.overflow, "hidden");

  for (const handler of elements.closeKeyBtn.listeners.click) handler();
  assert.equal(elements.keyModal.hidden, true);
  assert.equal(document.body.style.overflow, "");

  vm.runInContext("openKeyModal()", context);
  for (const handler of document.listeners.keydown) {
    handler({ key: "Escape" });
  }
  assert.equal(elements.keyModal.hidden, true);
  assert.equal(document.body.style.overflow, "");
});

test("forgetting a key clears storage and reopens the prompt", () => {
  const { context, elements, storage } = loadApp();
  vm.runInContext("setApiKey(TEST_OPENROUTER_KEY)", context);
  vm.runInContext("forgetApiKey()", context);
  assert.equal(vm.runInContext("state.apiKey", context), null);
  assert.equal(storage.has("jev-box-openrouter-key"), false);
  assert.equal(elements.keyModal.hidden, false);
});

test("editing the target clears the old box and disables cropping", () => {
  const { context, elements } = loadApp();
  vm.runInContext(`
    state.image = "data:image/jpeg;base64,test";
    state.width = 1000;
    state.height = 500;
    state.box = { left: 0.31, top: 0.09, right: 0.65, bottom: 0.59 };
    elements.cropViewBtn.disabled = false;
    resetAnswer();
  `, context);
  assert.equal(elements.cropViewBtn.disabled, true);
  assert.equal(vm.runInContext("state.box", context), null);
  assert.equal(elements.cropStage.hidden, true);
});