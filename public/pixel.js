// Meta Pixel, counting visits to shop pages. It is only added when the owner connects Meta,
// and never to a page whose address holds an order or payment link. Sales are sent by the server.
// Loader as published at developers.facebook.com/docs/meta-pixel/get-started/.
(() => {
  const id = document.currentScript?.dataset.pixel;
  if (!id || window.fbq || navigator.globalPrivacyControl) return;
  const fbq = (...args) => { if (fbq.callMethod) fbq.callMethod(...args); else fbq.queue.push(args); };
  fbq.push = fbq;
  fbq.loaded = true;
  fbq.version = '2.0';
  fbq.queue = [];
  window.fbq = fbq;
  window._fbq = fbq;
  const s = document.createElement('script');
  s.async = true;
  s.src = 'https://connect.facebook.net/en_US/fbevents.js';
  document.head.appendChild(s);
  fbq('init', id);
  fbq('track', 'PageView');
})();
