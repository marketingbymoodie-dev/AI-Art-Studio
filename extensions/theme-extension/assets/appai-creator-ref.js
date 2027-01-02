/**
 * Petposterous affiliate link: ?ref=<creator username>, or ?ref=<username>&ch=ad.
 * First landing stores the handle, channel, and the time it was set.
 * Later visits keep that handle. The cookie lifetime comes from
 * /apps/appai/creator-ref/config (CREATOR_AFFILIATE_WINDOW_DAYS, default 60).
 * The cart attributes become the paid order's note attributes.
 */
;(function () {
  'use strict';
  if (window.__APPAI_CREATOR_REF__) return;
  window.__APPAI_CREATOR_REF__ = true;

  var COOKIE = 'appai_creator_ref';
  var CHANNEL_COOKIE = 'appai_creator_ch';
  var ATTRIBUTE = '_creator_username';
  var CHANNEL_ATTRIBUTE = '_creator_channel';
  var REF_AT_ATTRIBUTE = '_creator_ref_at';
  var active = null;

  function readCookie(name) {
    var parts = (document.cookie || '').split(';');
    for (var i = 0; i < parts.length; i++) {
      var p = parts[i].replace(/^\s+/, '');
      if (p.indexOf(name + '=') === 0) return decodeURIComponent(p.slice(name.length + 1));
    }
    return '';
  }

  function normalize(raw) {
    var u = String(raw || '').trim().toLowerCase().replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '');
    if (!/^[a-z0-9](?:[a-z0-9-]{1,30}[a-z0-9])?$/.test(u)) return '';
    return u;
  }

  function parseStored(raw) {
    if (!raw) return null;
    if (raw.indexOf('v1.') === 0) {
      var bits = raw.split('.');
      var username = normalize(bits[1]);
      if (!username) return null;
      return {
        username: username,
        refAt: Number(bits[2]) || 0,
        channel: bits[3] === 'ad' ? 'ad' : 'organic',
      };
    }
    var legacy = normalize(raw);
    if (!legacy) return null;
    return { username: legacy, refAt: 0, channel: readCookie(CHANNEL_COOKIE) === 'ad' ? 'ad' : 'organic' };
  }

  function writeStored(ref, maxAge) {
    var value = 'v1.' + ref.username + '.' + ref.refAt + '.' + ref.channel;
    document.cookie = COOKIE + '=' + encodeURIComponent(value) + '; Path=/; Max-Age=' + maxAge + '; SameSite=Lax';
    document.cookie = CHANNEL_COOKIE + '=' + ref.channel + '; Path=/; Max-Age=' + maxAge + '; SameSite=Lax';
  }

  function remember(windowDays) {
    var maxAge = windowDays * 86400;
    var existing = parseStored(readCookie(COOKIE));
    if (existing && existing.username) {
      if (!existing.refAt) {
        existing.refAt = Math.floor(Date.now() / 1000);
        writeStored(existing, maxAge);
      }
      return existing;
    }
    var ref = '';
    var channel = 'organic';
    try {
      var params = new URLSearchParams(window.location.search);
      ref = params.get('ref') || '';
      if ((params.get('ch') || '') === 'ad') channel = 'ad';
    } catch (e) {}
    var username = normalize(ref);
    if (!username) return null;
    var created = { username: username, refAt: Math.floor(Date.now() / 1000), channel: channel };
    writeStored(created, maxAge);
    return created;
  }

  function stamp(ref) {
    fetch('/cart.js', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
      .then(function (r) { return r.json(); })
      .then(function (cart) {
        var attrs = cart && cart.attributes ? cart.attributes : {};
        var sameUser = String(attrs[ATTRIBUTE] || '') === ref.username;
        var sameChannel = String(attrs[CHANNEL_ATTRIBUTE] || '') === ref.channel;
        var sameAt = String(attrs[REF_AT_ATTRIBUTE] || '') === String(ref.refAt);
        if (sameUser && sameChannel && sameAt) return null;
        return fetch('/cart/update.js', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({
            attributes: {
              _creator_username: ref.username,
              _creator_channel: ref.channel,
              _creator_ref_at: String(ref.refAt),
            },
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

  function beacon(kind) {
    if (!active) return;
    fetch('/apps/appai/creator-ref/event', {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        kind: kind,
        username: active.username,
        channel: active.channel,
        refAt: active.refAt,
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
            beacon('atc');
          }
        } catch (e) {}
        return res;
      });
    };
  }

  fetch('/apps/appai/creator-ref/config', { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    .then(function (r) { return r.json(); })
    .then(function (cfg) {
      var days = Number(cfg && cfg.windowDays);
      if (!days || days < 1) return;
      active = remember(days);
      if (!active) return;
      stamp(active);
      beacon('visit');
    })
    .catch(function () {});
})();
