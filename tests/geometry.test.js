const test = require("node:test");
const assert = require("node:assert/strict");

const { cropPixels, planResize } = require("../static/geometry.js");

test("cropPixels converts normalized Jev edges to pixels", () => {
  assert.deepEqual(
    cropPixels({ left: 0.31, top: 0.09, right: 0.65, bottom: 0.59 }, 1000, 500),
    { left: 310, top: 45, width: 340, height: 250 }
  );
});

test("cropPixels handles the full image", () => {
  assert.deepEqual(
    cropPixels({ left: 0, top: 0, right: 1, bottom: 1 }, 1200, 800),
    { left: 0, top: 0, width: 1200, height: 800 }
  );
});

test("cropPixels never returns an empty rectangle", () => {
  assert.deepEqual(
    cropPixels({ left: 0.5, top: 0.5, right: 0.5, bottom: 0.5 }, 1000, 500),
    { left: 500, top: 250, width: 1, height: 1 }
  );
});

test("planResize leaves valid dimensions alone", () => {
  assert.deepEqual(planResize(1200, 826), {
    canvasWidth: 1200,
    canvasHeight: 826,
    drawWidth: 1200,
    drawHeight: 826,
    offsetX: 0,
    offsetY: 0,
    resized: false,
  });
});

test("planResize downscales oversized photos", () => {
  assert.deepEqual(planResize(6000, 4000), {
    canvasWidth: 1568,
    canvasHeight: 1045,
    drawWidth: 1568,
    drawHeight: 1045,
    offsetX: 0,
    offsetY: 0,
    resized: true,
  });
});

test("planResize upscales small images to the minimum side", () => {
  assert.deepEqual(planResize(256, 256), {
    canvasWidth: 280,
    canvasHeight: 280,
    drawWidth: 280,
    drawHeight: 280,
    offsetX: 0,
    offsetY: 0,
    resized: true,
  });
});

test("planResize letterboxes extreme aspect ratios without cropping", () => {
  const plan = planResize(100, 1000);
  assert.equal(plan.canvasWidth, 280);
  assert.equal(plan.canvasHeight, 1568);
  assert.equal(plan.drawWidth, 157);
  assert.equal(plan.drawHeight, 1568);
  assert.equal(plan.offsetX, 62);
  assert.equal(plan.offsetY, 0);
});

test("planResize always returns sides inside Jev's bounds", () => {
  const sizes = [
    [1, 1], [100, 100], [256, 256], [279, 280], [280, 280],
    [1568, 1568], [1569, 800], [1600, 1200], [6000, 4000],
    [100, 1000], [1, 10000], [10000, 1],
  ];
  for (const [width, height] of sizes) {
    const plan = planResize(width, height);
    assert.ok(plan.canvasWidth >= 280 && plan.canvasWidth <= 1568, `${width}x${height}`);
    assert.ok(plan.canvasHeight >= 280 && plan.canvasHeight <= 1568, `${width}x${height}`);
    assert.ok(plan.drawWidth >= 1 && plan.drawWidth <= 1568, `${width}x${height}`);
    assert.ok(plan.drawHeight >= 1 && plan.drawHeight <= 1568, `${width}x${height}`);
  }
});