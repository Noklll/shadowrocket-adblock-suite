/**
 * @file alight-motion-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for Alight Motion
 *   (`us-central1-alight-creative.cloudfunctions.net`).
 *   - Sanitizes Firebase Cloud Functions JSON-RPC envelopes (`{ result: { ... } }` or `{ data: ... }`)
 *     to strip `ads`, `adPlacements`, `interstitialAds`, `rewardedAdPrompts`, `promoBanners`,
 *     `upsellModals`, and telemetry collection flags while keeping `result` non-null so the
 *     Firebase Callable SDK never throws `INTERNAL` deserialization errors.
 *
 * @supported_arguments
 *   blockPromos=true
 *   debug=false
 */

(function alightMotionResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    blockPromos: true,
    debug: false
  };

  var AD_KEYS = [
    "ads",
    "adPlacements",
    "adConfig",
    "interstitialAds",
    "rewardedAds",
    "rewardedAdPrompts",
    "bannerAds",
    "adNetworks",
    "telemetry",
    "analyticsConfig"
  ];

  var PROMO_KEYS = [
    "promoBanners",
    "promotions",
    "upsellModals",
    "marketingPopups",
    "inAppMessages"
  ];

  function parseArguments(raw, defaults) {
    var out = { blockPromos: defaults.blockPromos, debug: defaults.debug };
    if (!raw) return out;
    if (typeof raw === "object") {
      if ("blockPromos" in raw) out.blockPromos = toBool(raw.blockPromos, defaults.blockPromos);
      if ("debug" in raw) out.debug = toBool(raw.debug, defaults.debug);
      return out;
    }
    if (typeof raw === "string") {
      var s = raw.trim();
      if (!s) return out;
      if (s.charAt(0) === "{") {
        try { return parseArguments(JSON.parse(s), defaults); } catch (_) {}
      }
      var parts = s.split(/[&,]/);
      for (var i = 0; i < parts.length; i++) {
        var kv = parts[i].split(/[=:]/);
        if (kv.length >= 2) {
          var k = decodeURIComponent(kv[0].trim());
          var v = decodeURIComponent(kv.slice(1).join("=").trim()).replace(/^['"]|['"]$/g, "");
          if (k in out) out[k] = toBool(v, defaults[k]);
        }
      }
    }
    return out;
  }

  function toBool(v, def) {
    if (typeof v === "boolean") return v;
    var s = String(v).toLowerCase();
    if (s === "true" || s === "1" || s === "yes") return true;
    if (s === "false" || s === "0" || s === "no") return false;
    return def;
  }

  function sanitizeContainer(obj, args) {
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return false;
    var modified = false;

    for (var i = 0; i < AD_KEYS.length; i++) {
      var k = AD_KEYS[i];
      if (Object.prototype.hasOwnProperty.call(obj, k)) {
        if (Array.isArray(obj[k])) {
          if (obj[k].length > 0) {
            obj[k] = [];
            modified = true;
          }
        } else if (obj[k] !== null && obj[k] !== undefined) {
          delete obj[k];
          modified = true;
        }
      }
    }

    if (args.blockPromos) {
      for (var j = 0; j < PROMO_KEYS.length; j++) {
        var pk = PROMO_KEYS[j];
        if (Object.prototype.hasOwnProperty.call(obj, pk)) {
          if (Array.isArray(obj[pk])) {
            if (obj[pk].length > 0) {
              obj[pk] = [];
              modified = true;
            }
          } else {
            delete obj[pk];
            modified = true;
          }
        }
      }
    }

    if (obj.showAds === true) {
      obj.showAds = false;
      modified = true;
    }
    if (obj.telemetryEnabled === true) {
      obj.telemetryEnabled = false;
      modified = true;
    }

    return modified;
  }

  var doneCalled = false;
  function safeDone(payload) {
    if (doneCalled) return;
    doneCalled = true;
    if (typeof $done === "function") $done(payload || {});
  }

  try {
    if (typeof $response === "undefined" || !$response || typeof $response.body !== "string") {
      safeDone({});
      return;
    }

    var trimmed = $response.body.trim();
    if (!trimmed || trimmed.charAt(0) !== "{") {
      safeDone({});
      return;
    }

    var args = parseArguments(typeof $argument !== "undefined" ? $argument : null, DEFAULT_ARGS);
    var payload = JSON.parse(trimmed);
    var modified = sanitizeContainer(payload, args);

    if (payload.result && typeof payload.result === "object") {
      if (sanitizeContainer(payload.result, args)) modified = true;
    }
    if (payload.data && typeof payload.data === "object") {
      if (sanitizeContainer(payload.data, args)) modified = true;
    }

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[AlightMotion-Response] Sanitized Cloud Function response");
    }

    safeDone({ body: JSON.stringify(payload) });
  } catch (err) {
    safeDone({});
  }
})();
