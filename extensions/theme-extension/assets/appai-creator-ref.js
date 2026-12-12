/**
 * Petposterous affiliate link: petposterous.com/?ref=<creator username>.
 * First landing stores the handle. Later visits keep that handle.
 * The cart attribute becomes the paid order's note attribute.
 */
;(function () {
  'use strict';
  if (window.__APPAI_CREATOR_REF__) return;
  window.__APPAI_CREATOR_REF__ = true;
  if (window.Shopify && window.Shopify.designMode) return;

  var COOKIE = 'appai_creator_ref';
  var ATTRIBUTE = '_creator_username';
  var MAX_AGE = 2592000;

  function readCookie(name) {
    var parts = (document.cookie || '').split(';');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].replace(/^\s+/, '');
      if (p.indexOf(name + '=') === 0) return decodeURIComponent(p.slice(name.length + 1));
    }
    return '';
  }

  function writeCookie(value) {
    document.cookie = COOKIE + '=' + encodeURIComponent(value) + '; Path=/; Max-Age=' + MAX_AGE + '; SameSite=Lax';
  }

  function normalize(raw) {
    var u = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
    if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(u)) return '';
    return u;
  }

  function remember() {
    var existing = normalize(readCookie(COOKIE));
    if (existing) return existing;
    var ref = '';
    try { ref = new URLSearchParams(window.location.search).get('ref') || ''; } catch (e) {}
    var username = normalize(ref);
    if (!username) return '';
    writeCookie(username);
    return username;
  }

  function stamp(username) {
    fetch('/cart.js', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (cart) {
        var current = cart && cart.attributes ? String(cart.attributes[ATTRIBUTE] || '') : '';
        if (current === username) return null;
        return fetch('/cart/update.js', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ attributes: { _creator_username: username } }),
        });
      })
      .catch(function () {});
  }

  var username = remember();
  if (username) stamp(username);
})();
