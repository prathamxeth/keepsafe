// Geometry for the blank content pane in public/bg-sky.jpg. Values are measured in the source
// image's pixels, before CSS `background-size: cover` scales it. Keep this in sync with
// app/globals.css, which uses the same custom-property defaults for pages that render without the
// layout wrapper.
export const BACKGROUND_PANE_LAYOUT = {
  imageWidth: 1586,
  imageHeight: 992,
  paneLeft: 185,
  paneRight: 1400,
  paneTop: 160,
  // The visible window border begins at row 925. Leave thirteen source pixels clear above it so
  // the last dashboard card never touches the browser-frame edge at any cover scale.
  paneBottom: 912,
  bottomInset: 13,
  bottomRadius: 7,
} as const;

/** CSS variables applied to .pane-frame by app/layout.tsx. */
export const BACKGROUND_PANE_CSS_VARIABLES = {
  '--bg-w': String(BACKGROUND_PANE_LAYOUT.imageWidth),
  '--bg-h': String(BACKGROUND_PANE_LAYOUT.imageHeight),
  '--pane-x0': String(BACKGROUND_PANE_LAYOUT.paneLeft),
  '--pane-x1': String(BACKGROUND_PANE_LAYOUT.paneRight),
  '--pane-y0': String(BACKGROUND_PANE_LAYOUT.paneTop),
  '--pane-y1': String(BACKGROUND_PANE_LAYOUT.paneBottom),
  '--pane-r': String(BACKGROUND_PANE_LAYOUT.bottomRadius),
} as const;
