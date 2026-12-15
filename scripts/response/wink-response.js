/**
 * @file wink-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for Wink / Meitu (`api-sub.meitu.com`).
 *   - Strips cold-start splash ads (`splash_ad`, `open_screen_ad`), floating promo banners,
 *     popups (`popup_info`, `marketing_dialog`), and telemetry fields inside `{ code: 0, data: ... }`
 *     envelopes without disturbing video enhancement or template payloads.
 *
 * @supported_arguments
 *   blockPromos=true
 *   debug=false
 */

(function winkResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    blockPromos: true,
    debug: false
  };

  var AD_KEYS = [
    "ad_info",
    "ad_list",
    "ads",
    "splash_ad",
    "open_screen_ad",
    "interstitial_ad",
    "floating_ad",
    "ad_positions",
    "stat_urls",
    "track_urls"
  ];

  var PROMO_KEYS = [
    "popup_info",
    "popup_list",
    "marketing_dialog",
    "promo_banners",
    "activity_popup",
    "upsell_banner"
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

  function sanitizeMeituNode(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 8) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        var item = node[i];
        if (item && typeof item === "object" && (item.is_ad === 1 || item.is_ad === true || item.ad_type)) {
          node.splice(i, 1);
          modified = true;
        } else if (item && typeof item === "object") {
          if (sanitizeMeituNode(item, args, depth + 1)) modified = true;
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

      if (Array.isArray(node.banner_list)) {
        var before = node.banner_list.length;
        node.banner_list = node.banner_list.filter(function (b) {
          return !(b && (b.is_ad || b.ad_id || b.type === "ad" || b.type === "upsell"));
        });
        if (node.banner_list.length !== before) modified = true;
      }
    }

    for (var key in node) {
      if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
      if (node[key] && typeof node[key] === "object") {
        if (sanitizeMeituNode(node[key], args, depth + 1)) modified = true;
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
    var modified = sanitizeMeituNode(data, args, 0);

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[Wink-Response] Sanitized Meitu/Wink response");
    }

    safeDone({ body: JSON.stringify(data) });
  } catch (err) {
    safeDone({});
  }
})();
