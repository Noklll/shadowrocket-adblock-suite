/**
 * @file truecaller-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for Truecaller (`premium*.truecaller.com`).
 *   - Strips intrusive promotional campaigns, interstitial ad placements, upsell popups,
 *     and analytics configurations while preserving caller-ID lookup and spam-protection payloads.
 *
 * @supported_arguments
 *   blockPromos=true
 *   debug=false
 */

(function truecallerResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    blockPromos: true,
    debug: false
  };

  var AD_KEYS = [
    "ads",
    "adPlacements",
    "ad_placements",
    "interstitials",
    "afterCallAds",
    "houseAds",
    "adKeywords",
    "telemetry",
    "tracking"
  ];

  var PROMO_KEYS = [
    "campaigns",
    "promotions",
    "adFreeUpsellBanners",
    "upsellBanners",
    "popups",
    "promotionalDialogs"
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

  function sanitizeTruecaller(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 7) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = 0; i < node.length; i++) {
        if (node[i] && typeof node[i] === "object") {
          if (sanitizeTruecaller(node[i], args, depth + 1)) modified = true;
        }
      }
      return modified;
    }

    for (var a = 0; a < AD_KEYS.length; a++) {
      var ak = AD_KEYS[a];
      if (Object.prototype.hasOwnProperty.call(node, ak)) {
        if (Array.isArray(node[ak])) {
          if (node[ak].length > 0) {
            node[ak] = [];
            modified = true;
          }
        } else if (node[ak] !== null && node[ak] !== undefined) {
          delete node[ak];
          modified = true;
        }
      }
    }

    if (args.blockPromos) {
      for (var p = 0; p < PROMO_KEYS.length; p++) {
        var pk = PROMO_KEYS[p];
        if (Object.prototype.hasOwnProperty.call(node, pk)) {
          if (Array.isArray(node[pk])) {
            if (node[pk].length > 0) {
              node[pk] = [];
              modified = true;
            }
          } else {
            delete node[pk];
            modified = true;
          }
        }
      }
    }

    for (var key in node) {
      if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
      if (node[key] && typeof node[key] === "object") {
        if (sanitizeTruecaller(node[key], args, depth + 1)) modified = true;
      }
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
    if (!trimmed || (trimmed.charAt(0) !== "{" && trimmed.charAt(0) !== "[")) {
      safeDone({});
      return;
    }

    var args = parseArguments(typeof $argument !== "undefined" ? $argument : null, DEFAULT_ARGS);
    var data = JSON.parse(trimmed);
    var modified = sanitizeTruecaller(data, args, 0);

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[Truecaller-Response] Stripped ad/promo campaigns");
    }

    safeDone({ body: JSON.stringify(data) });
  } catch (err) {
    safeDone({});
  }
})();
