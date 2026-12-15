/**
 * @file soundcloud-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for SoundCloud Mobile API
 *   (`api-mobile.soundcloud.com`).
 *   - Filters `collection` arrays across `/stream`, `/selections`, `/discover`, and `/search`
 *     to strip `ad`, `promoted`, `visual_ad`, `audio_ad`, `interstitial`, and `upsell` items.
 *   - Removes inline `ad_calls`, `visual_ads`, `audio_ads`, `interstitial_ads`, and tracking
 *     beacons from track/playback/config JSON payloads while preserving `media.transcodings`
 *     stream URLs intact.
 *
 * @supported_arguments
 *   blockUpsell=true
 *   debug=false
 */

(function soundcloudResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    blockUpsell: true,
    debug: false
  };

  var AD_KEYS = [
    "ad_calls",
    "ads",
    "audio_ads",
    "visual_ads",
    "interstitial_ads",
    "ad_timer",
    "ad_delivery",
    "tracking_urls",
    "impression_urls",
    "click_tracking_urls",
    "error_tracking_urls"
  ];

  var UPSELL_KEYS = [
    "upsell",
    "upsell_banners",
    "go_upsell",
    "promotional_banners",
    "paywall_modals"
  ];

  function parseArguments(raw, defaults) {
    var out = {};
    var k;
    for (k in defaults) {
      if (Object.prototype.hasOwnProperty.call(defaults, k)) out[k] = defaults[k];
    }
    if (!raw) return out;
    if (typeof raw === "object") {
      for (k in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, k)) out[k] = coerceBool(raw[k], defaults[k]);
      }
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
        var p = parts[i].trim();
        var eq = p.indexOf("=");
        if (eq === -1) eq = p.indexOf(":");
        if (eq === -1) continue;
        var key = decodeURIComponent(p.slice(0, eq).trim());
        var val = decodeURIComponent(p.slice(eq + 1).trim()).replace(/^['"]|['"]$/g, "");
        out[key] = coerceBool(val, defaults[key]);
      }
    }
    return out;
  }

  function coerceBool(val, def) {
    if (typeof def !== "boolean") return val;
    if (typeof val === "boolean") return val;
    var l = String(val).toLowerCase();
    if (l === "true" || l === "1" || l === "yes") return true;
    if (l === "false" || l === "0" || l === "no") return false;
    return def;
  }

  function isSoundCloudAdItem(item, blockUpsell) {
    if (!item || typeof item !== "object") return false;
    var kind = String(item.kind || item.type || "").toLowerCase();
    if (kind === "ad" || kind === "audio_ad" || kind === "visual_ad" ||
        kind === "promoted" || kind === "sponsored" || kind === "interstitial_ad") {
      return true;
    }
    if (blockUpsell && (kind === "upsell" || kind === "upsell_card" || kind === "subscription_upsell")) {
      return true;
    }
    if (item.promoted_by || item.is_promoted === true || item.ad_data || item.visual_ad || item.audio_ad) {
      return true;
    }
    return false;
  }

  function sanitizeSoundCloud(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 10) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        if (isSoundCloudAdItem(node[i], args.blockUpsell)) {
          node.splice(i, 1);
          modified = true;
        } else if (node[i] && typeof node[i] === "object") {
          if (sanitizeSoundCloud(node[i], args, depth + 1)) modified = true;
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

    if (args.blockUpsell) {
      for (var u = 0; u < UPSELL_KEYS.length; u++) {
        var uk = UPSELL_KEYS[u];
        if (Object.prototype.hasOwnProperty.call(node, uk)) {
          delete node[uk];
          modified = true;
        }
      }
    }

    if (Array.isArray(node.collection)) {
      var prevLen = node.collection.length;
      node.collection = node.collection.filter(function (entry) {
        return !isSoundCloudAdItem(entry, args.blockUpsell);
      });
      if (node.collection.length !== prevLen) modified = true;
    }

    for (var prop in node) {
      if (!Object.prototype.hasOwnProperty.call(node, prop)) continue;
      if (node[prop] && typeof node[prop] === "object") {
        if (sanitizeSoundCloud(node[prop], args, depth + 1)) modified = true;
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
    var modified = sanitizeSoundCloud(data, args, 0);

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[SoundCloud-Response] Stripped ad/promoted entries");
    }

    safeDone({ body: JSON.stringify(data) });
  } catch (err) {
    safeDone({});
  }
})();
