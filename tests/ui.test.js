const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT = path.resolve(__dirname, "..");

function loadApp() {
  const drawCalls = [];
  const elements = {};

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
      addEventListener() {},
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
    "cropViewBtn", "viewSize", "target", "locateBtn", "sampleBtn",
    "uploadBtn", "status", "error", "emptyResults", "results", "raw",
  ];
  for (const id of ids) elements[id] = makeElement(id);
  elements.cropCanvas.getContext = () => ({
    drawImage: (...args) => drawCalls.push(args),
  });

  const document = {
    getElementById(id) {
      if (!elements[id]) elements[id] = makeElement(id);
      return elements[id];
    },
  };
  const context = vm.createContext({
    console,
    document,
    fetch: () => new Promise(() => {}),
  });
  context.globalThis = context;
  vm.runInContext(
    fs.readFileSync(path.join(ROOT, "static/geometry.js"), "utf8"),
    context
  );
  vm.runInContext(fs.readFileSync(path.join(ROOT, "static/app.js"), "utf8"), context);
  return { context, elements, drawCalls };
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