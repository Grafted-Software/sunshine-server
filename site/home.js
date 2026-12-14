// The landing page's motion. Where the browser has scroll-driven animations, styles.css runs it all on the
// compositor (html.sda) and this script does nothing per frame. Elsewhere (html.jsm) it sets the same opacities and
// transforms on the few elements that move, once per frame, without touching anything that would restyle the page.
// prefers-reduced-motion: nothing moves.
(function () {
  var root = document.documentElement;

  // Safari shows the page's background colour past either end of the page: under the status bar at the top, under
  // the toolbar at the bottom. One colour can't match both ends, so it is the night sky's (styles.css) in the top half
  // and the footer's in the bottom half. One write, only when crossing the middle; runs with reduced motion too.
  var lower = false;
  function ends() {
    var l = window.scrollY > (root.scrollHeight - window.innerHeight) / 2;
    if (l !== lower) { lower = l; root.style.backgroundColor = l ? "var(--sky-end)" : ""; }
  }
  // The nav pill turns light over the cream page (styles.css, light mode only): one class, set once the pill is over the light end of the sky.
  var navLight = false;
  function nav() {
    var hero = document.querySelector(".home .hero");
    var l = !!hero && window.scrollY + 44 > hero.offsetHeight * 0.78;
    if (l !== navLight) { navLight = l; root.classList.toggle("nav-light", l); }
  }
  addEventListener("scroll", nav, { passive: true });
  addEventListener("load", nav);
  addEventListener("scroll", ends, { passive: true });
  addEventListener("load", ends);

  // How Sunshine works: as you scroll, the highlight walks down the list. One step is .active and the ones above it
  // are .done. The walk runs from the first step's top reaching three quarters of the way down the screen to the
  // last step's bottom reaching a quarter of the way down, and that scroll is cut into equal slices, so every step
  // stays lit for the same scroll distance whatever its card's height. Class changes only, at most once a frame.
  document.addEventListener("DOMContentLoaded", function () {
    var steps = document.querySelectorAll(".home .rail .step");
    if (!steps.length) return;
    root.classList.add("steps-on");
    var current = -1, pending = false;
    function mark() {
      pending = false;
      var h = window.innerHeight, start = h * 0.75, end = h * 0.25, last = steps.length - 1;
      var top = steps[0].getBoundingClientRect().top, bottom = steps[last].getBoundingClientRect().bottom;
      var n = Math.floor((start - top) / (start - end + bottom - top) * steps.length);
      n = Math.max(0, Math.min(last, n));
      if (n === current) return;
      current = n;
      for (var j = 0; j < steps.length; j++) {
        steps[j].classList.toggle("active", j === n);
        steps[j].classList.toggle("done", j < n);
      }
    }
    function queue() { if (!pending) { pending = true; requestAnimationFrame(mark); } }
    addEventListener("scroll", queue, { passive: true });
    addEventListener("resize", queue);
    mark();
  });
  if (window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  root.classList.add("motion");
  if (window.CSS && CSS.supports && CSS.supports("animation-timeline: scroll()")) {
    root.classList.add("sda");
    return;
  }
  root.classList.add("jsm");

  var clamp = function (x) { return x < 0 ? 0 : x > 1 ? 1 : x; };
  var span = function (p, a, b) { return clamp((p - a) / (b - a)); };

  document.addEventListener("DOMContentLoaded", function () {
    var q = function (s) { return document.querySelector(s); };
    var stars = q(".stars"), hero = q(".home .hero-body");
    var scene = q(".scene"), layers = scene ? scene.querySelectorAll("[data-depth]") : [];
    var queued = false, max = 1, vh = 1;

    function measure() { vh = window.innerHeight; max = Math.max(1, root.scrollHeight - vh); }
    function frame() {
      queued = false;
      var y = window.scrollY, p = clamp(y / max), h = clamp(y / (vh * 0.8));
      if (stars) stars.style.opacity = (0.9 * (1 - clamp(y / (vh * 0.6)))).toFixed(3);
      if (hero) { hero.style.opacity = (1 - h).toFixed(3); hero.style.transform = "translate3d(0," + (h * 18).toFixed(2) + "vh,0)"; }
      if (scene) {
        var r = scene.getBoundingClientRect();
        if (r.top < vh) {
          var f = clamp((vh - r.top) / r.height);
          for (var i = 0; i < layers.length; i++)
            layers[i].style.transform = "translate3d(0," + ((1 - f) * layers[i].getAttribute("data-depth")).toFixed(1) + "px,0)";
        }
      }
    }
    function queue() { if (!queued) { queued = true; requestAnimationFrame(frame); } }
    addEventListener("scroll", queue, { passive: true });
    addEventListener("resize", function () { measure(); queue(); });
    measure();
    frame();

    var items = document.querySelectorAll(".reveal");
    if (!("IntersectionObserver" in window)) {
      for (var j = 0; j < items.length; j++) items[j].classList.add("in");
      return;
    }
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); } });
    }, { rootMargin: "0px 0px -8% 0px" });
    for (var k = 0; k < items.length; k++) io.observe(items[k]);
  });
})();
