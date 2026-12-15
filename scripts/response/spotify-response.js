/**
 * @file spotify-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for Spotify spclient APIs
 *   (`spclient.wg.spotify.com`, `*-spclient.spotify.com`).
 *   - Strips home-screen takeover ads (`hpto`), display ad slots, audio/video ad configs,
 *     promotional upsell banners, sponsored playlist cards, and telemetry flags from JSON payloads.
 *   - Configurable via `argument=` (`lyricLang=en`, `blockPromos=true`, `debug=false`),
 *     removing hardcoded `"vi"` locale overrides.
 *
 * @note Protobuf vs. JSON Architecture:
 *   - Spotify `home-dac-viewservice`, `ads/v{N}/ads`, `pendragon` (in-app messaging/modals),
 *     and JSON `user-customization-service` / `partner` responses return UTF-8 JSON sanitized below.
 *   - Certain `bootstrap/v1/bootstrap` and `user-customization-service/v1/customize` calls
 *     use `application/x-protobuf` (`spotify.ucs.proto.v0.UcsResponseWrapper` -> `UcsResponse`
 *     -> `AccountAttributesResponse` map). Mutating binary `AccountAttributes` requires a
 *     compiled `.proto` schema (`UcsResponseWrapper` tag 1 -> `ResolveSuccess` tag 1 ->
 *     `AccountAttributes` map). Binary protobuf bodies safely pass through via `$done({})`
 *     without risking framing errors while Layer 1-4 rules suppress ad delivery & ETag caching.
 *
 * @supported_arguments
 *   lyricLang=en
 *   blockPromos=true
 *   debug=false
 */

(function spotifyResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    lyricLang: "en",
    blockPromos: true,
    debug: false
  };

  var AD_OBJECT_KEYS = [
    "ads",
    "ad_slots",
    "adSlots",
    "hpto",
    "ad_config",
    "adConfig",
    "sponsored",
    "sponsored_content",
    "brand_ads",
    "audio_ads",
    "video_ads",
    "leaderboard_ads",
    "in_app_messages",
    "pendragon_messages",
    "telemetry"
  ];

  var PROMO_KEYS = [
    "upsell",
    "upsells",
    "promotional_cards",
    "promo_banners",
    "banners",
    "marketing_cards"
  ];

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
        var part = parts[i].trim();
        if (!part) continue;
        var eq = part.indexOf("=");
        if (eq === -1) eq = part.indexOf(":");
        if (eq === -1) continue;
        var key = decodeURIComponent(part.slice(0, eq).trim());
        var val = decodeURIComponent(part.slice(eq + 1).trim()).replace(/^['"]|['"]$/g, "");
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

  function getHeaderCaseInsensitive(headers, targetName) {
    if (!headers || typeof headers !== "object") return "";
    var target = targetName.toLowerCase();
    for (var k in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === target) {
        return String(headers[k] || "");
      }
    }
    return "";
  }

  function isSponsoredSection(item, blockPromos) {
    if (!item || typeof item !== "object") return false;
    var typeStr = String(item.type || item.component_type || item.section_type || item.id || "");
    if (/(?:^|[_.-])(ad|ads|hpto|sponsored|brand_ad|display_ad|audio_ad|video_ad)(?:$|[_.-])/i.test(typeStr)) {
      return true;
    }
    if (item.is_sponsored === true || item.isAd === true || item.ad_data || item.adSlot) {
      return true;
    }
    if (blockPromos && /(?:^|[_.-])(upsell|promo_banner|paywall_banner|premium_upsell)(?:$|[_.-])/i.test(typeStr)) {
      return true;
    }
    return false;
  }

  function sanitizeSpotifyObject(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 12) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        if (isSponsoredSection(node[i], args.blockPromos)) {
          node.splice(i, 1);
          modified = true;
        } else if (node[i] && typeof node[i] === "object") {
          if (sanitizeSpotifyObject(node[i], args, depth + 1)) {
            modified = true;
          }
        }
      }
      return modified;
    }

    for (var a = 0; a < AD_OBJECT_KEYS.length; a++) {
      var k = AD_OBJECT_KEYS[a];
      if (Object.prototype.hasOwnProperty.call(node, k)) {
        if (Array.isArray(node[k])) {
          if (node[k].length > 0) {
            node[k] = [];
            modified = true;
          }
        } else if (node[k] !== null && node[k] !== undefined) {
          delete node[k];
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

    // Neutralize explicit ad-enable boolean flags inside config maps without forging billing receipts
    var adDisableFlags = ["ads_enabled", "hpto_enabled", "preroll_ads_enabled", "watch_feed_ads_enabled"];
    for (var f = 0; f < adDisableFlags.length; f++) {
      var fk = adDisableFlags[f];
      if (node[fk] === true || node[fk] === "true" || node[fk] === 1) {
        node[fk] = typeof node[fk] === "string" ? "false" : false;
        modified = true;
      }
    }

    for (var prop in node) {
      if (!Object.prototype.hasOwnProperty.call(node, prop)) continue;
      if (node[prop] && typeof node[prop] === "object") {
        if (sanitizeSpotifyObject(node[prop], args, depth + 1)) {
          modified = true;
        }
      }
    }

    return modified;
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
    if (typeof $response === "undefined" || !$response || !$response.body) {
      safeDone({});
      return;
    }

    if ($response.body instanceof Uint8Array || typeof $response.body !== "string") {
      safeDone({});
      return;
    }

    var contentType = getHeaderCaseInsensitive($response.headers, "Content-Type").toLowerCase();
    if (contentType.indexOf("protobuf") !== -1) {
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
    var modified = sanitizeSpotifyObject(data, args, 0);

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      var url = (typeof $request !== "undefined" && $request && $request.url) ? $request.url : "";
      console.log("[Spotify-Response] Sanitized JSON payload for: " + url);
    }

    safeDone({ body: JSON.stringify(data) });
  } catch (err) {
    safeDone({});
  }
})();
