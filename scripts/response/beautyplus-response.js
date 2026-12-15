/**
 * @file beautyplus-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for BeautyPlus / Pixocial
 *   (`api.mr.pixocial.com`, `newbeee-api.beautyplus.com`).
 *   - Strips open-screen splash ads (`splash_ad`), floating icon promos (`floating_icon_ad`),
 *     interstitial lists, home feed ad banners, and tracking beacons while preserving
 *     AR filter/effect asset catalogs.
 *
 * @supported_arguments
 *   blockPromos=true
 *   debug=false
 */

(function beautyplusResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    blockPromos: true,
    debug: false
  };

  var AD_KEYS = [
    "splash_ad",
    "open_ad",
    "ads",
    "ad_list",
    "popup_ads",
    "interstitial_list",
    "floating_icon_ad",
    "ad_config",
    "tracking",
    "stat_info"
  ];

  var PROMO_KEYS = [
    "home_banners",
    "recommend_banners",
    "marketing_popups",
    "upsell_modals",
    "promo_cards"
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

  function sanitizeBeautyPlus(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 8) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        var el = node[i];
        if (el && typeof el === "object" && (el.is_ad === true || el.is_ad === 1 || el.type === "ad")) {
          node.splice(i, 1);
          modified = true;
        } else if (el && typeof el === "object") {
          if (sanitizeBeautyPlus(el, args, depth + 1)) modified = true;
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
        if (sanitizeBeautyPlus(node[key], args, depth + 1)) modified = true;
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
    if (!trimmed || trimmed.charAt(0) !== "{") {
      safeDone({});
      return;
    }

    var args = parseArguments(typeof $argument !== "undefined" ? $argument : null, DEFAULT_ARGS);
    var data = JSON.parse(trimmed);
    var modified = sanitizeBeautyPlus(data, args, 0);

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[BeautyPlus-Response] Sanitized Pixocial/BeautyPlus response");
    }

    safeDone({ body: JSON.stringify(data) });
  } catch (err) {
    safeDone({});
  }
})();
