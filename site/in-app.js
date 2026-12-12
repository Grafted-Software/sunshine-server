// Opened from the Sunshine app (?from=app): the app's Privacy and Support links. App Store rules (3.1.1) keep the
// app from linking to giving, so this view hides Donate, Pricing, Self-host and Home, and keeps the flag on links between the
// two pages. The class goes on before the page paints, so nothing flashes.
(function () {
  if (!/[?&]from=app(&|$)/.test(location.search)) return;
  document.documentElement.classList.add("in-app");
  document.addEventListener("DOMContentLoaded", function () {
    document.querySelectorAll('a[href="/privacy"], a[href="/support"]').forEach(function (a) {
      a.setAttribute("href", a.getAttribute("href") + "?from=app");
    });
  });
})();
