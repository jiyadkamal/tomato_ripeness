/**
 * FuzzTomato default & tuned pipeline configuration.
 * Direct browser port of fuzztomato/config.py (OpenCV HSV: H 0..179, S/V 0..255).
 */
(function (global) {
  const DEFAULT_CONFIG = {
    max_width: 640,
    blur_ksize: 5,
    bg_sat_max: 45,
    bg_val_min: 40,
    min_chroma: 28,
    min_area_frac: 0.004,
    max_area_frac: 0.85,
    min_solidity: 0.80,
    split_touching: true,
    split_peak_frac: 0.78,
    ripe_hue: [[0, 14], [165, 179]],
    unripe_hue: [[24, 82]],
    color_sat_min: 45,
    color_val_min: 40,
    spec_sat_max: 50,
    spec_val_min: 200,
    min_coverage: 0.20,
    ripe_threshold: 50,
    show_uncertain: true,
  };

  const TUNED_CONFIG = {
    ...DEFAULT_CONFIG,
    max_area_frac: 0.9,
  };

  const CONFIG_GROUPS = [
    {
      title: "Background & Filtering",
      items: [
        { key: "max_width", label: "Max Frame Width", min: 240, max: 960, step: 40, unit: "px", desc: "Downscale width for real-time speed" },
        { key: "blur_ksize", label: "Gaussian Blur Kernel", min: 1, max: 11, step: 2, unit: "px", desc: "Odd kernel size to suppress sensor noise" },
        { key: "bg_sat_max", label: "Background Sat Max", min: 10, max: 110, step: 1, unit: "S", desc: "Pixels below this saturation = white/grey background" },
        { key: "bg_val_min", label: "Background Val Min", min: 5, max: 120, step: 1, unit: "V", desc: "Pixels below this brightness = dark clutter ignored" },
        { key: "min_chroma", label: "Min Chroma (R-G-B Spread)", min: 0, max: 80, step: 2, unit: "C", desc: "Min max(R,G,B)-min(R,G,B); rejects dark tinted desks" },
      ],
    },
    {
      title: "Contour & Watershed",
      items: [
        { key: "min_area_frac", label: "Min Area Fraction", min: 0.001, max: 0.05, step: 0.001, unit: "", desc: "Minimum tomato area as share of frame" },
        { key: "max_area_frac", label: "Max Area Fraction", min: 0.2, max: 0.95, step: 0.05, unit: "", desc: "Maximum tomato area as share of frame (0.9 for closeups)" },
        { key: "min_solidity", label: "Min Solidity", min: 0.4, max: 0.95, step: 0.02, unit: "", desc: "Rejects ragged shadow or noise blobs" },
        { key: "split_touching", label: "Watershed Split", type: "bool", desc: "Separate touching fruits via distance-transform watershed" },
        { key: "split_peak_frac", label: "Split Seed Peak", min: 0.5, max: 0.95, step: 0.02, unit: "", desc: "Distance-transform seed threshold fraction" },
      ],
    },
    {
      title: "Color, Glare & Fuzzy Decision",
      items: [
        { key: "color_sat_min", label: "Color Sat Min", min: 20, max: 150, step: 5, unit: "S", desc: "Minimum saturation for ripe/unripe color masks" },
        { key: "color_val_min", label: "Color Val Min", min: 20, max: 150, step: 5, unit: "V", desc: "Minimum value for ripe/unripe color masks" },
        { key: "spec_sat_max", label: "Glare Sat Max", min: 10, max: 100, step: 5, unit: "S", desc: "Specular highlight max saturation (excluded from ratios)" },
        { key: "spec_val_min", label: "Glare Val Min", min: 150, max: 255, step: 5, unit: "V", desc: "Specular highlight min brightness (excluded from ratios)" },
        { key: "min_coverage", label: "Min Color Coverage", min: 0.05, max: 0.8, step: 0.05, unit: "", desc: "Min ripe+unripe ratio required; else Uncertain" },
        { key: "ripe_threshold", label: "Ripe Score Cutoff", min: 20, max: 80, step: 1, unit: "pts", desc: "Fuzzy centroid score >= cutoff classifies as Ripe" },
        { key: "show_uncertain", label: "Show Uncertain Boxes", type: "bool", desc: "Display detections below min color coverage as Uncertain" },
      ],
    },
  ];

  global.FuzzConfig = {
    DEFAULT_CONFIG,
    TUNED_CONFIG,
    CONFIG_GROUPS,
    cloneDefault: () => JSON.parse(JSON.stringify(DEFAULT_CONFIG)),
    cloneTuned: () => JSON.parse(JSON.stringify(TUNED_CONFIG)),
  };
})(window);
