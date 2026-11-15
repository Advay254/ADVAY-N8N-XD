// Public site behaviour. Classic script: it must run before first paint so content that
// reveals on scroll is never seen hidden and then shown. Everything works without it.
(function () {
  var root = document.documentElement;
  var reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (!reduce && 'IntersectionObserver' in window) root.classList.add('js');

  document.addEventListener('DOMContentLoaded', function () {
    var hdr = document.querySelector('.hdr');
    if (hdr) {
      var on = function () { hdr.classList.toggle('is-scrolled', window.scrollY > 4); };
      window.addEventListener('scroll', on, { passive: true }); on();
    }

    var items = document.querySelectorAll('[data-reveal]');
    if (root.classList.contains('js') && items.length) {
      var io = new IntersectionObserver(function (entries) {
        entries.forEach(function (e) { if (e.isIntersecting) { e.target.classList.add('is-in'); io.unobserve(e.target); } });
      }, { rootMargin: '0px 0px -8% 0px', threshold: 0.08 });
      items.forEach(function (el) { io.observe(el); });
    }

    document.querySelectorAll('[data-copy]').forEach(function (btn) {
      btn.addEventListener('click', function () {
        var pre = document.getElementById(btn.getAttribute('data-copy'));
        if (!pre || !navigator.clipboard) return;
        navigator.clipboard.writeText(pre.textContent).then(function () {
          var old = btn.textContent; btn.textContent = 'Copied'; btn.classList.add('is-done');
          if (navigator.vibrate) navigator.vibrate([10, 40, 16]);
          setTimeout(function () { btn.textContent = old; btn.classList.remove('is-done'); }, 1400);
        }, function () {});
      });
    });
  });
})();
