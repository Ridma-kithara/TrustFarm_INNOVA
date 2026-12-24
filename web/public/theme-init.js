/* Runs synchronously before first paint (CSP-safe external script, no inline JS)
   so saved theme, contrast and reduced-motion preferences apply without a flash. */
(function () {
  var root = document.documentElement;
  try {
    var saved = localStorage.getItem("tf.theme");
    var mode = saved === "light" || saved === "dark" || saved === "system" ? saved : "system";
    var mq = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)");
    var resolved = mode === "system" ? (mq && mq.matches ? "dark" : "light") : mode;
    root.dataset.theme = resolved;
    root.dataset.themeMode = mode;
    root.dataset.contrast = localStorage.getItem("tf.contrast") === "high" ? "high" : "normal";
    var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    root.dataset.reducedMotion = reduce ? "true" : "false";
  } catch (e) {
    root.dataset.theme = "dark";
    root.dataset.themeMode = "system";
    root.dataset.contrast = "normal";
  }
})();
