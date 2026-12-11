const test = require("node:test");
const assert = require("node:assert/strict");

const { cropPixels } = require("../static/geometry.js");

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