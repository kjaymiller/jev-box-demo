(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.JevGeometry = factory();
  }
})(globalThis, function () {
  "use strict";

  // Convert normalized Jev Box edges to an exact, non-empty pixel rectangle.
  function cropPixels(box, width, height) {
    const left = Math.max(0, Math.min(width - 1, Math.round(box.left * width)));
    const top = Math.max(0, Math.min(height - 1, Math.round(box.top * height)));
    const right = Math.max(left + 1, Math.min(width, Math.round(box.right * width)));
    const bottom = Math.max(top + 1, Math.min(height, Math.round(box.bottom * height)));
    return { left, top, width: right - left, height: bottom - top };
  }

  return { cropPixels };
});