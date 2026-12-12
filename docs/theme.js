// Classic script so the theme is applied before first paint. It stores only the choice: system, light or dark.
(function () {
  var key = "desk-theme";
  var modes = ["system", "light", "dark"];
  var colors = { light: "#eef3f8", dark: "#0f141a" };
  var root = document.documentElement;
  var query = window.matchMedia("(prefers-color-scheme: dark)");

  function read() {
    try { var saved = localStorage.getItem(key); return modes.indexOf(saved) >= 0 ? saved : "system"; } catch (e) { return "system"; }
  }
  function apply(mode) {
    if (mode === "system") root.removeAttribute("data-theme"); else root.setAttribute("data-theme", mode);
    var shown = mode === "system" ? (query.matches ? "dark" : "light") : mode;
    var metas = document.querySelectorAll('meta[name="theme-color"]');
    for (var i = 0; i < metas.length; i++) metas[i].setAttribute("content", colors[shown]);
    var button = document.getElementById("theme");
    if (button) {
      var name = mode === "system" ? "System" : mode === "light" ? "Light" : "Dark";
      button.textContent = name;
      button.setAttribute("aria-label", "Colour theme: " + name.toLowerCase() + ". Activate to change.");
    }
  }
  var mode = read();
  apply(mode);
  // Follows the OS while on System. In a forced theme the OS change is ignored.
  var follow = function () { if (read() === "system") apply("system"); };
  if (query.addEventListener) query.addEventListener("change", follow); else query.addListener(follow);
  document.addEventListener("DOMContentLoaded", function () {
    apply(read());
    var button = document.getElementById("theme");
    if (!button) return;
    button.addEventListener("click", function () {
      var next = modes[(modes.indexOf(read()) + 1) % modes.length];
      try { localStorage.setItem(key, next); } catch (e) { /* the choice just won't persist */ }
      apply(next);
    });
  });
})();
