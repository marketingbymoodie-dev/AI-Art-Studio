/**
 * Petposterous affiliate link: ?ref=<creator username>, or ?ref=<username>&ch=ad.
 * First landing stores the handle and channel. Later visits keep that handle.
 * The cart attribute becomes the paid order's note attribute.
 */
;(function () {
  'use strict';
  if (window.__APPAI_CREATOR_REF__) return;
  window.__APPAI_CREATOR_REF__ = true;

  var COOKIE = 'appai_creator_ref';
  var CHANNEL_COOKIE = 'appai_creator_ch';
  var ATTRIBUTE = '_creator_username';
  var CHANNEL_ATTRIBUTE = '_creator_channel';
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

  function writeChannel(channel) {
    document.cookie = CHANNEL_COOKIE + '=' + (channel === 'ad' ? 'ad' : 'organic') + '; Path=/; Max-Age=' + MAX_AGE + '; SameSite=Lax';
  }

  function readChannel() {
    return readCookie(CHANNEL_COOKIE) === 'ad' ? 'ad' : 'organic';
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
    var channel = 'organic';
    try {
      if ((new URLSearchParams(window.location.search).get('ch') || '') === 'ad') channel = 'ad';
    } catch (e) {}
    writeCookie(username);
    writeChannel(channel);
    return username;
  }

  function stamp(username) {
    fetch('/cart.js', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (cart) {
        var attrs = cart && cart.attributes ? cart.attributes : {};
        var current = String(attrs[ATTRIBUTE] || '');
        var channel = readChannel();
        if (current === username && String(attrs[CHANNEL_ATTRIBUTE] || '') === channel) return null;
        return fetch('/cart/update.js', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            attributes: { _creator_username: username, _creator_channel: channel },
          }),
        });
      })
      .catch(function () {});
  }

  function sessionId() {
    try {
      var key = 'appai_creator_ref_session';
      var existing = sessionStorage.getItem(key);
      if (existing) return existing;
      var id = window.crypto && crypto.randomUUID ? crypto.randomUUID() : '';
      if (!id) return '';
      sessionStorage.setItem(key, id);
      return id;
    } catch (e) {
      return '';
    }
  }

  function beacon(kind, username) {
    fetch('/apps/appai/creator-ref/event', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        kind: kind,
        username: username,
        channel: readChannel(),
        sessionId: sessionId(),
      }),
      keepalive: true,
    }).catch(function () {});
  }

  if (window.fetch) {
    var origFetch = window.fetch;
    window.fetch = function (input, init) {
      var url = typeof input === 'string' ? input : (input && input.url) || '';
      var method = (init && init.method) || (input && input.method) || 'GET';
      return origFetch.apply(this, arguments).then(function (res) {
        try {
          if (String(method).toUpperCase() === 'POST' && /\/cart\/add(\.js)?([?#]|$)/.test(String(url)) && res && res.ok) {
            var who = normalize(readCookie(COOKIE));
            if (who) beacon('atc', who);
          }
        } catch (e) {}
        return res;
      });
    };
  }

  var username = remember();
  if (username) {
    stamp(username);
    beacon('visit', username);
  }
})();
