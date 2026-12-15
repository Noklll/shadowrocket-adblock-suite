/**
 * @file revenuecat-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for Locket & RevenueCat SDK endpoints
 *   (`api.revenuecat.com`).
 *   - Paired with Layer 4 `[Header Rewrite]` (`header-del X-RevenueCat-ETag` & `If-None-Match`),
 *     eliminating the redundant baseline `deleteHeader.js` HTTP-request script.
 *   - Scrubs cross-app attribution & ad-tracking identifiers from `subscriber.subscriber_attributes`
 *     (`$idfa`, `$idfv`, `$gpsAdId`, `$appsflyerId`, `$adjustId`, `$facebookAnonId`,
 *     `$amplitudeDeviceId`, `$mixpanelDistinctId`, `$clevertapId`, `$airbridgeDeviceId`, etc.).
 *   - Strips inline ad placements, paywall upsell experiments, and marketing banners while
 *     strictly preserving the canonical RevenueCat `subscriber` schema (`entitlements`,
 *     `subscriptions`, `non_subscriptions`, `original_app_user_id`) so client SDKs never crash.
 *   - Strips `X-RevenueCat-ETag` / `ETag` from response headers when modified so the local SDK
 *     cache does not persist stale ETag tokens.
 *
 * @supported_arguments
 *   stripTrackingAttrs=true
 *   stripPaywallUpsells=true
 *   debug=false
 */

(function revenuecatResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    stripTrackingAttrs: true,
    stripPaywallUpsells: true,
    debug: false
  };

  var TRACKING_ATTRIBUTE_KEYS = {
    "$idfa": true,
    "$idfv": true,
    "$gpsAdId": true,
    "$amazonAdId": true,
    "$ip": true,
    "$appsflyerId": true,
    "$appsflyerSharingFilter": true,
    "$adjustId": true,
    "$kochavaDeviceId": true,
    "$branchId": true,
    "$tenjinId": true,
    "$singularDeviceId": true,
    "$facebookAnonId": true,
    "$fbAnonId": true,
    "$mparticleId": true,
    "$amplitudeDeviceId": true,
    "$amplitudeUserId": true,
    "$mixpanelDistinctId": true,
    "$segmentId": true,
    "$clevertapId": true,
    "$airshipChannelId": true,
    "$brazeAliasName": true,
    "$adGroup": true,
    "$ad": true,
    "$campaign": true,
    "$creative": true,
    "$keyword": true,
    "$mediaSource": true
  };

  var AD_AND_UPSELL_KEYS = [
    "ads",
    "ad_placements",
    "ad_config",
    "upsell_banners",
    "paywall_experiments",
    "experiments",
    "marketing_banners",
    "telemetry"
  ];

  function parseArguments(raw, defaults) {
    var out = {
      stripTrackingAttrs: defaults.stripTrackingAttrs,
      stripPaywallUpsells: defaults.stripPaywallUpsells,
      debug: defaults.debug
    };
    if (!raw) return out;
    if (typeof raw === "object") {
      for (var k in out) {
        if (k in raw) out[k] = toBool(raw[k], defaults[k]);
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
        var kv = parts[i].split(/[=:]/);
        if (kv.length >= 2) {
          var key = decodeURIComponent(kv[0].trim());
          var val = decodeURIComponent(kv.slice(1).join("=").trim()).replace(/^['"]|['"]$/g, "");
          if (key in out) out[key] = toBool(val, defaults[key]);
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

  function cleanResponseHeaders(headers) {
    if (!headers || typeof headers !== "object") return { headers: null, modified: false };
    var out = {};
    var modified = false;
    for (var k in headers) {
      if (!Object.prototype.hasOwnProperty.call(headers, k)) continue;
      var lower = k.toLowerCase();
      if (lower === "x-revenuecat-etag" || lower === "etag") {
        modified = true;
        continue;
      }
      out[k] = headers[k];
    }
    return { headers: out, modified: modified };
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
    if (!data || typeof data !== "object") {
      safeDone({});
      return;
    }

    var bodyModified = false;

    // 1. Scrub ad-attribution & device-fingerprinting subscriber_attributes
    if (args.stripTrackingAttrs && data.subscriber && typeof data.subscriber === "object") {
      var attrs = data.subscriber.subscriber_attributes;
      if (attrs && typeof attrs === "object") {
        for (var attrKey in attrs) {
          if (!Object.prototype.hasOwnProperty.call(attrs, attrKey)) continue;
          if (TRACKING_ATTRIBUTE_KEYS[attrKey] || /^(\$ad|ad_|tracking_|analytics_)/i.test(attrKey)) {
            delete attrs[attrKey];
            bodyModified = true;
          }
        }
      }

      // Ensure required RevenueCat schema collections remain valid objects so SDKs never fail validation
      if (!data.subscriber.entitlements || typeof data.subscriber.entitlements !== "object") {
        data.subscriber.entitlements = {};
        bodyModified = true;
      }
      if (!data.subscriber.subscriptions || typeof data.subscriber.subscriptions !== "object") {
        data.subscriber.subscriptions = {};
        bodyModified = true;
      }
      if (!data.subscriber.non_subscriptions || typeof data.subscriber.non_subscriptions !== "object") {
        data.subscriber.non_subscriptions = {};
        bodyModified = true;
      }
    }

    // 2. Strip ad placements & paywall upsell experiment metadata
    if (args.stripPaywallUpsells) {
      for (var i = 0; i < AD_AND_UPSELL_KEYS.length; i++) {
        var uk = AD_AND_UPSELL_KEYS[i];
        if (Object.prototype.hasOwnProperty.call(data, uk)) {
          delete data[uk];
          bodyModified = true;
        }
        if (data.subscriber && Object.prototype.hasOwnProperty.call(data.subscriber, uk)) {
          delete data.subscriber[uk];
          bodyModified = true;
        }
      }
    }

    var headerCheck = cleanResponseHeaders($response.headers);

    if (!bodyModified && !headerCheck.modified) {
      safeDone({});
      return;
    }

    var result = {};
    if (headerCheck.modified && headerCheck.headers) {
      result.headers = headerCheck.headers;
    }
    if (bodyModified) {
      result.body = JSON.stringify(data);
    }

    if (args.debug && typeof console !== "undefined") {
      var url = (typeof $request !== "undefined" && $request && $request.url) ? $request.url : "";
      console.log("[RevenueCat-Response] Sanitized payload for: " + url);
    }

    safeDone(result);
  } catch (err) {
    safeDone({});
  }
})();
