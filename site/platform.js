// Marks the visitor's platform on <html data-platform="ios|mac|windows">, so the hero shows that download first.
// Anything else (Android, Linux, no script) keeps every download link on show.
(function () {
  var ua = navigator.userAgent || "";
  var touch = navigator.maxTouchPoints > 1;
  var p = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && touch) ? "ios"
    : /Macintosh|Mac OS X/.test(ua) ? "mac"
    : /Windows/.test(ua) ? "windows"
    : "";
  if (p) document.documentElement.setAttribute("data-platform", p);
})();
