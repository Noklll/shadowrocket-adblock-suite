/**
 * @file spotify-request.js
 * @description Shadowrocket JSC HTTP-Request modifier for Spotify spclient endpoints.
 *   - Strips conditional caching validators (`If-None-Match`, `If-Modified-Since`) as a
 *     defense-in-depth backup to Layer 4 `[Header Rewrite]` so customization/bootstrap
 *     responses return fresh `200` payloads rather than `304 Not Modified`.
 *   - Strips Spotify ad-targeting headers (`X-Spotify-Ads-*`) while strictly preserving
 *     `Authorization`, `Client-Token`, and `Spotify-App-Version`.
 *   - Supports configurable locale via `$argument` (`lang=auto` by default, or `en`, etc.,
 *     eliminating legacy hardcoded `"vi"` locale headers).
 *
 * @supported_arguments
 *   lang=auto          (Default "auto" preserves device Accept-Language; set "en" to override)
 *   debug=false
 */

(function spotifyRequestHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    lang: "auto",
    debug: false
  };

  function parseArguments(raw, defaults) {
    var out = {};
    var k;
    for (k in defaults) {
      if (Object.prototype.hasOwnProperty.call(defaults, k)) {
        out[k] = defaults[k];
      }
    }
    if (!raw) return out;
    if (typeof raw === "object") {
      for (k in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, k)) {
          out[k] = coerceValue(raw[k], defaults[k]);
        }
      }
      return out;
    }
    if (typeof raw === "string") {
      var trimmed = raw.trim();
      if (!trimmed) return out;
      if (trimmed.charAt(0) === "{") {
        try {
          return parseArguments(JSON.parse(trimmed), defaults);
        } catch (_) {}
      }
      var parts = trimmed.split(/[&,]/);
      for (var i = 0; i < parts.length; i++) {
        var item = parts[i].trim();
        if (!item) continue;
        var eq = item.indexOf("=");
        if (eq === -1) eq = item.indexOf(":");
        if (eq === -1) continue;
        var key = decodeURIComponent(item.slice(0, eq).trim());
        var val = decodeURIComponent(item.slice(eq + 1).trim()).replace(/^['"]|['"]$/g, "");
        out[key] = coerceValue(val, defaults[key]);
      }
    }
    return out;
  }

  function coerceValue(val, defaultVal) {
    if (typeof defaultVal === "boolean") {
      if (typeof val === "boolean") return val;
      var s = String(val).toLowerCase();
      if (s === "true" || s === "1" || s === "yes") return true;
      if (s === "false" || s === "0" || s === "no") return false;
      return defaultVal;
    }
    return val;
  }

  var doneCalled = false;
  function safeDone(payload) {
    if (doneCalled) return;
    doneCalled = true;
    if (typeof $done === "function") {
      $done(payload || {});
    }
  }

  try {
    if (typeof $request === "undefined" || !$request || !$request.headers) {
      safeDone({});
      return;
    }

    var args = parseArguments(typeof $argument !== "undefined" ? $argument : null, DEFAULT_ARGS);
    var srcHeaders = $request.headers;
    var cleanHeaders = {};
    var modified = false;

    for (var key in srcHeaders) {
      if (!Object.prototype.hasOwnProperty.call(srcHeaders, key)) continue;
      var lower = key.toLowerCase();

      // Remove conditional ETag/timestamp validators & ad-tracking request headers
      if (lower === "if-none-match" ||
          lower === "if-modified-since" ||
          lower.indexOf("x-spotify-ads-") === 0 ||
          lower === "x-spotify-ad-id" ||
          lower === "x-ad-id") {
        modified = true;
        continue;
      }

      if (args.lang && args.lang !== "auto" && lower === "accept-language") {
        if (srcHeaders[key] !== args.lang) {
          cleanHeaders[key] = String(args.lang);
          modified = true;
          continue;
        }
      }

      cleanHeaders[key] = srcHeaders[key];
    }

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[Spotify-Request] Cleaned headers for: " + ($request.url || ""));
    }

    safeDone({ headers: cleanHeaders });
  } catch (err) {
    safeDone({});
  }
})();
