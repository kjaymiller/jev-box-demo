(function (root, factory) {
  if (typeof module === "object" && module.exports) {
    module.exports = factory();
  } else {
    root.JevGeometry = factory();
  }
})(globalThis, function () {
  "use strict";

  // Convert normalized Jev edges to an exact, non-empty pixel rectangle.
  function cropPixels(box, width, height) {
    const left = Math.max(0, Math.min(width - 1, Math.round(box.left * width)));
    const top = Math.max(0, Math.min(height - 1, Math.round(box.top * height)));
    const right = Math.max(left + 1, Math.min(width, Math.round(box.right * width)));
    const bottom = Math.max(top + 1, Math.min(height, Math.round(box.bottom * height)));
    return { left, top, width: right - left, height: bottom - top };
  }

  // Fit an image into Jev's accepted 280..1568 px side bounds. Extreme aspect
  // ratios are letterboxed instead of cropped, so no image content is lost.
  function planResize(width, height, minSide = 280, maxSide = 1568) {
    if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
      throw new RangeError("Image dimensions must be positive numbers");
    }
    width = Math.round(width);
    height = Math.round(height);

    if (width >= minSide && width <= maxSide && height >= minSide && height <= maxSide) {
      return {
        canvasWidth: width,
        canvasHeight: height,
        drawWidth: width,
        drawHeight: height,
        offsetX: 0,
        offsetY: 0,
        resized: false,
      };
    }

    const scale = Math.min(1, maxSide / Math.max(width, height));
    let drawWidth = Math.max(1, Math.round(width * scale));
    let drawHeight = Math.max(1, Math.round(height * scale));

    if (Math.min(drawWidth, drawHeight) < minSide) {
      const upscale = minSide / Math.min(drawWidth, drawHeight);
      if (Math.max(drawWidth, drawHeight) * upscale <= maxSide) {
        drawWidth = Math.round(drawWidth * upscale);
        drawHeight = Math.round(drawHeight * upscale);
      } else {
        const fitLongSide = maxSide / Math.max(drawWidth, drawHeight);
        if (fitLongSide > 1) {
          drawWidth = Math.round(drawWidth * fitLongSide);
          drawHeight = Math.round(drawHeight * fitLongSide);
        }
      }
    }

    drawWidth = Math.min(maxSide, Math.max(1, drawWidth));
    drawHeight = Math.min(maxSide, Math.max(1, drawHeight));
    const canvasWidth = Math.max(minSide, drawWidth);
    const canvasHeight = Math.max(minSide, drawHeight);

    return {
      canvasWidth,
      canvasHeight,
      drawWidth,
      drawHeight,
      offsetX: Math.round((canvasWidth - drawWidth) / 2),
      offsetY: Math.round((canvasHeight - drawHeight) / 2),
      resized: true,
    };
  }

  return { cropPixels, planResize };
});