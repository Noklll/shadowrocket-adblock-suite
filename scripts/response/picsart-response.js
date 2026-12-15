/**
 * @file picsart-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for PicsArt API (`api.picsart.com`).
 *   - Strips inline feed ads, sponsored templates, interstitial ad configs, marketing popups,
 *     upsell banners, and tracking beacons from PicsArt JSON envelopes (`{ status: "success", response: ... }`)
 *     while preserving editor assets, stickers, fonts, and user project payloads.
 *
 * @supported_arguments
 *   blockPromos=true
 *   debug=false
 */

(function picsartResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    blockPromos: true,
    debug: false
  };

  var AD_KEYS = [
    "ads",
    "ad_config",
    "ad_placements",
    "ad_units",
    "interstitial_config",
    "rewarded_ad_config",
    "sponsored_items",
    "tracking_urls",
    "impression_trackers",
    "telemetry"
  ];

  var PROMO_KEYS = [
    "popups",
    "marketing_banners",
    "upsell_cards",
    "promo_modals",
    "paywall_banners",
    "campaign_banners"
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

  function isPicsArtAdItem(item, blockPromos) {
    if (!item || typeof item !== "object") return false;
    var t = String(item.type || item.card_type || item.item_type || "").toLowerCase();
    if (t === "ad" || t === "native_ad" || t === "banner_ad" || t === "sponsored") return true;
    if (blockPromos && (t === "upsell" || t === "promo_banner" || t === "paywall_card")) return true;
    if (item.is_ad === true || item.is_sponsored === true || item.ad_network) return true;
    return false;
  }

  function sanitizePicsArtNode(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 8) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        if (isPicsArtAdItem(node[i], args.blockPromos)) {
          node.splice(i, 1);
          modified = true;
        } else if (node[i] && typeof node[i] === "object") {
          if (sanitizePicsArtNode(node[i], args, depth + 1)) modified = true;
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

    if (node.ads_enabled === true) {
      node.ads_enabled = false;
      modified = true;
    }

    for (var key in node) {
      if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
      if (node[key] && typeof node[key] === "object") {
        if (sanitizePicsArtNode(node[key], args, depth + 1)) modified = true;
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
    var modified = sanitizePicsArtNode(data, args, 0);

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[PicsArt-Response] Sanitized ad/promo fields");
    }

    safeDone({ body: JSON.stringify(data) });
  } catch (err) {
    safeDone({});
  }
})();
