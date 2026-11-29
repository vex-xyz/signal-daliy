/*! Signal Daily - applies saved theme, font and text size before first paint (loaded synchronously in <head>). */

(function () {
  var root = document.documentElement;
  function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }

  var theme = get("tn-theme");
  if (theme !== "dark" && theme !== "light") {
    theme = matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light";
  }
  root.dataset.theme = theme;

  if (get("tn-font") === "sans") root.dataset.font = "sans";
  var size = get("tn-ts");
  if (size === "s") root.style.setProperty("--ts", ".92");
  else if (size === "l") root.style.setProperty("--ts", "1.14");
})();
