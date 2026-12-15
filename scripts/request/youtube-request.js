/**
 * @file youtube-request.js
 * @description Shadowrocket JSC HTTP-Request modifier for YouTube InnerTube APIs.
 *   - Strips client ad-targeting & attribution fields from JSON InnerTube requests.
 *   - Supports configurable locale via $argument (defaulting to device-neutral / "en",
 *     eliminating hardcoded "vi" locale overrides from legacy configs).
 *   - Fail-safe passthrough ($done({})) for binary Protobuf requests, empty bodies,
 *     or malformed payloads so video playback never stalls.
 *
 * @note Protobuf vs. JSON Architecture:
 *   - Web/m.youtube.com and JSON InnerTube calls send `application/json` bodies containing
 *     `context.client`, `context.adSignalsInfo`, and `playbackContext`.
 *   - Native iOS YouTube requests frequently send `application/x-protobuf` binary payloads
 *     (`youtube.api.innertube.InnerTubeContext` field 1). Full nested mutation of request
 *     protobufs requires a compiled `.proto` schema (`InnerTubeContext` -> `ClientInfo` tag 1,
 *     `AdSignalsInfo` tag 9). When binary protobuf is detected, this script safely passes
 *     through without risking wire corruption while Layer 1-3 rules & response filtering
 *     handle ad removal.
 *
 * @supported_arguments
 *   lang=en            (Set "auto" to preserve client's original hl; "en" or ISO code if forceLocale=true)
 *   forceLocale=false  (Only override context.client.hl when explicitly set to true)
 *   captionLang=en     (Preferred caption language hint)
 *   stripAdSignals=true
 *   debug=false
 */

(function youtubeRequestHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    lang: "en",
    forceLocale: false,
    captionLang: "en",
    stripAdSignals: true,
    debug: false
  };

  function parseArguments(raw, defaults) {
    var out = {};
    var key;
    for (key in defaults) {
      if (Object.prototype.hasOwnProperty.call(defaults, key)) {
        out[key] = defaults[key];
      }
    }
    if (!raw) return out;

    if (typeof raw === "object") {
      for (key in raw) {
        if (Object.prototype.hasOwnProperty.call(raw, key)) {
          out[key] = coerceValue(raw[key], defaults[key]);
        }
      }
      return out;
    }

    if (typeof raw === "string") {
      var trimmed = raw.trim();
      if (!trimmed) return out;
      if (trimmed.charAt(0) === "{") {
        try {
          var parsedJson = JSON.parse(trimmed);
          return parseArguments(parsedJson, defaults);
        } catch (_) {
          // Fall back to key=value parsing
        }
      }
      var pairs = trimmed.split(/[&,]/);
      for (var i = 0; i < pairs.length; i++) {
        var part = pairs[i].trim();
        if (!part) continue;
        var sepIdx = part.indexOf("=");
        if (sepIdx === -1) sepIdx = part.indexOf(":");
        if (sepIdx === -1) continue;
        var k = decodeURIComponent(part.slice(0, sepIdx).trim());
        var v = decodeURIComponent(part.slice(sepIdx + 1).trim());
        if ((v.charAt(0) === '"' && v.charAt(v.length - 1) === '"') ||
            (v.charAt(0) === "'" && v.charAt(v.length - 1) === "'")) {
          v = v.slice(1, -1);
        }
        out[k] = coerceValue(v, defaults[k]);
      }
    }
    return out;
  }

  function coerceValue(val, defaultVal) {
    if (typeof defaultVal === "boolean") {
      if (typeof val === "boolean") return val;
      var lower = String(val).toLowerCase();
      if (lower === "true" || lower === "1" || lower === "yes") return true;
      if (lower === "false" || lower === "0" || lower === "no") return false;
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

  function deleteHeaderCaseInsensitive(headers, targetName) {
    if (!headers || typeof headers !== "object") return false;
    var target = targetName.toLowerCase();
    var removed = false;
    for (var k in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === target) {
        delete headers[k];
        removed = true;
      }
    }
    return removed;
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
    if (typeof $request === "undefined" || !$request) {
      safeDone({});
      return;
    }

    var args = parseArguments(typeof $argument !== "undefined" ? $argument : null, DEFAULT_ARGS);
    var headers = $request.headers ? Object.assign({}, $request.headers) : null;
    var headersModified = false;

    if (headers) {
      // Strip conditional cache validators & ad attribution headers
      if (deleteHeaderCaseInsensitive(headers, "If-None-Match")) headersModified = true;
      if (deleteHeaderCaseInsensitive(headers, "X-Goog-Visitor-Id-Ad-Tracking")) headersModified = true;
      if (deleteHeaderCaseInsensitive(headers, "X-YouTube-Ad-Signals")) headersModified = true;
    }

    var body = $request.body;
    var contentType = getHeaderCaseInsensitive(headers, "Content-Type").toLowerCase();

    // Binary Protobuf or empty body: never attempt JSON.parse on Uint8Array or x-protobuf
    if (!body || typeof body !== "string" || contentType.indexOf("protobuf") !== -1) {
      if (headersModified) {
        safeDone({ headers: headers });
      } else {
        safeDone({});
      }
      return;
    }

    var trimmedBody = body.trim();
    if (!trimmedBody || trimmedBody.charAt(0) !== "{") {
      safeDone(headersModified ? { headers: headers } : {});
      return;
    }

    var data = JSON.parse(trimmedBody);
    if (!data || typeof data !== "object") {
      safeDone(headersModified ? { headers: headers } : {});
      return;
    }

    var bodyModified = false;

    if (args.stripAdSignals) {
      if (data.context && typeof data.context === "object") {
        if ("adSignalsInfo" in data.context) {
          delete data.context.adSignalsInfo;
          bodyModified = true;
        }
        if (data.context.client && typeof data.context.client === "object") {
          var adClientFields = ["advertisingId", "adTrackingEnabled", "limitAdTracking"];
          for (var i = 0; i < adClientFields.length; i++) {
            if (adClientFields[i] in data.context.client) {
              delete data.context.client[adClientFields[i]];
              bodyModified = true;
            }
          }
        }
      }
      var topAdFields = ["adParams", "adSignalsInfo", "adBreakParams", "serializedThirdPartyEmbedConfig"];
      for (var j = 0; j < topAdFields.length; j++) {
        if (topAdFields[j] in data) {
          delete data[topAdFields[j]];
          bodyModified = true;
        }
      }
    }

    // Optional locale normalization (never forces "vi"; only applies if forceLocale=true and lang != "auto")
    if (args.forceLocale && args.lang && args.lang !== "auto") {
      if (data.context && data.context.client && typeof data.context.client === "object") {
        if (data.context.client.hl !== args.lang) {
          data.context.client.hl = String(args.lang);
          bodyModified = true;
        }
      }
    }

    if (!bodyModified && !headersModified) {
      safeDone({});
      return;
    }

    var result = {};
    if (headersModified) result.headers = headers;
    if (bodyModified) result.body = JSON.stringify(data);

    if (args.debug && typeof console !== "undefined") {
      console.log("[YouTube-Request] Sanitized request: " + ($request.url || ""));
    }

    safeDone(result);
  } catch (err) {
    if (typeof console !== "undefined" && typeof $argument !== "undefined" && String($argument).indexOf("debug=true") !== -1) {
      console.log("[YouTube-Request] Fallback passthrough on error: " + (err && err.message ? err.message : String(err)));
    }
    safeDone({});
  }
})();
