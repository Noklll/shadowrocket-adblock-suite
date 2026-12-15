/**
 * @file youtube-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer for YouTube InnerTube & Web APIs.
 *   - Removes pre-roll/mid-roll ad placements (`adPlacements`, `playerAds`, `adSlots`,
 *     `adBreakHeartbeatParams`), feed ad renderers, masthead ads, and upsell/promo modals.
 *   - Eliminates hardcoded `"vi"` locale overrides: all parameters are configurable via
 *     `argument=` with English (`"en"`) / device-neutral defaults.
 *   - Supports UI decluttering toggles: `blockUpload`, `blockImmersive`, `blockShorts`, `debug`.
 *   - Uses dirty-flag tracking (`modified`) to skip `JSON.stringify` when a payload is already
 *     clean, reducing Network Extension memory usage and battery drain on iOS.
 *
 * @note Protobuf vs. JSON Schema Requirement:
 *   - JSON endpoints (`www.youtube.com/youtubei/v1/*`, `m.youtube.com`, or requests with JSON
 *     accept headers) return UTF-8 JSON trees sanitized recursively below.
 *   - Native iOS YouTube clients also use `application/x-protobuf` (`binary-body-mode=true`).
 *     * Top-level `youtube.api.innertube.PlayerResponse` ad fields (`adPlacements = 7`,
 *       `adSlots = 68`) can be stripped at the wire level via `stripProtobufTopLevelTags()`
 *       without external dependencies because they are top-level length-delimited fields (wireType 2)
 *       distinct from `playabilityStatus = 2` and `streamingData = 4`.
 *     * Deeply nested binary endpoints (`BrowseResponse`, `NextResponse`, `GuideResponse`,
 *       `SearchResponse`) embed ads inside opaque `ElementRenderer` (`172660663`) / `eml` trees;
 *       mutating those in binary mode requires a compiled `.proto` runtime (e.g., `@bufbuild/protobuf`
 *       with `youtube/response/{browse,next,guide,search}.proto`). Unknown or nested binary payloads
 *       safely pass through via `$done({})` so playback never stalls.
 *
 * @supported_arguments
 *   lang=en
 *   lyricLang=en
 *   captionLang=en
 *   blockUpload=true
 *   blockImmersive=true
 *   blockShorts=false
 *   protoWireFilter=true
 *   debug=false
 */

(function youtubeResponseHandler() {
  "use strict";

  var DEFAULT_ARGS = {
    lang: "en",
    lyricLang: "en",
    captionLang: "en",
    blockUpload: true,
    blockImmersive: true,
    blockShorts: false,
    protoWireFilter: true,
    debug: false
  };

  var TOP_LEVEL_AD_KEYS = [
    "adPlacements",
    "playerAds",
    "adSlots",
    "adBreakHeartbeatParams",
    "adSafetyReason",
    "serializedThirdPartyEmbedConfig"
  ];

  var AD_RENDERER_KEYS = {
    adSlotRenderer: true,
    adBreakServiceRenderer: true,
    promotedSparklesWebRenderer: true,
    promotedSparklesTextSearchRenderer: true,
    promotedVideoRenderer: true,
    inFeedAdLayoutRenderer: true,
    displayAdRenderer: true,
    statementBannerRenderer: true,
    mastheadAdRenderer: true,
    brandVideoSingletonRenderer: true,
    brandVideoShelfRenderer: true,
    videoMastheadAdRenderer: true,
    compactPromotedItemRenderer: true,
    compactPromotedVideoRenderer: true,
    actionCompanionAdRenderer: true,
     companionAdRenderer: true,
    linearAdSequenceRenderer: true,
    instreamVideoAdRenderer: true,
    playerLegacyDesktopWatchAdsRenderer: true,
    mealbarPromoRenderer: true,
    interstitialPromoRenderer: true,
    upsellDialogRenderer: true,
    abandonedWatchNotificationRenderer: true
  };

  var SHORTS_RENDERER_KEYS = {
    reelShelfRenderer: true,
    reelItemRenderer: true,
    shortsLockupViewModel: true
  };

  // PlayerResponse top-level Protobuf field tags safe to strip (adPlacements = 7, adSlots = 68)
  var PLAYER_PROTO_AD_TAGS = {
    7: true,
    68: true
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
        var part = parts[i].trim();
        if (!part) continue;
        var idx = part.indexOf("=");
        if (idx === -1) idx = part.indexOf(":");
        if (idx === -1) continue;
        var key = decodeURIComponent(part.slice(0, idx).trim());
        var val = decodeURIComponent(part.slice(idx + 1).trim()).replace(/^['"]|['"]$/g, "");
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

  function getHeaderCaseInsensitive(headers, name) {
    if (!headers || typeof headers !== "object") return "";
    var target = name.toLowerCase();
    for (var k in headers) {
      if (Object.prototype.hasOwnProperty.call(headers, k) && k.toLowerCase() === target) {
        return String(headers[k] || "");
      }
    }
    return "";
  }

  /**
   * Bounds-checked, zero-dependency Protobuf wire-format top-level tag stripper.
   * Returns { bytes: Uint8Array, modified: boolean } or null if wire framing is invalid.
   */
  function stripProtobufTopLevelTags(buf, blockedTags) {
    if (!(buf instanceof Uint8Array) || buf.length === 0) return null;
    var chunks = [];
    var offset = 0;
    var len = buf.length;
    var modified = false;

    while (offset < len) {
      var fieldStart = offset;
      // Read tag varint (up to 5 bytes for 32-bit tag)
      var tag = 0;
      var shift = 0;
      var byteVal = 0;
      var varintBytes = 0;
      do {
        if (offset >= len || varintBytes >= 5) return null;
        byteVal = buf[offset++];
        tag |= (byteVal & 0x7f) << shift;
        shift += 7;
        varintBytes++;
      } while ((byteVal & 0x80) !== 0);

      var wireType = tag & 0x07;
      var fieldNumber = tag >>> 3;
      if (fieldNumber <= 0) return null;

      if (wireType === 0) {
        // Varint value (up to 10 bytes)
        var vCount = 0;
        do {
          if (offset >= len || vCount >= 10) return null;
          byteVal = buf[offset++];
          vCount++;
        } while ((byteVal & 0x80) !== 0);
      } else if (wireType === 1) {
        // 64-bit fixed
        if (offset + 8 > len) return null;
        offset += 8;
      } else if (wireType === 2) {
        // Length-delimited
        var payloadLen = 0;
        var lShift = 0;
        var lBytes = 0;
        do {
          if (offset >= len || lBytes >= 5) return null;
          byteVal = buf[offset++];
          payloadLen |= (byteVal & 0x7f) << lShift;
          lShift += 7;
          lBytes++;
        } while ((byteVal & 0x80) !== 0);
        if (payloadLen < 0 || offset + payloadLen > len) return null;
        offset += payloadLen;
      } else if (wireType === 5) {
        // 32-bit fixed
        if (offset + 4 > len) return null;
        offset += 4;
      } else {
        // Unsupported/deprecated wire type (3 or 4): abort safely
        return null;
      }

      if (blockedTags[fieldNumber]) {
        modified = true;
      } else {
        chunks.push(buf.subarray(fieldStart, offset));
      }
    }

    if (!modified) {
      return { bytes: buf, modified: false };
    }

    var totalLen = 0;
    for (var i = 0; i < chunks.length; i++) {
      totalLen += chunks[i].length;
    }
    var out = new Uint8Array(totalLen);
    var pos = 0;
    for (var j = 0; j < chunks.length; j++) {
      out.set(chunks[j], pos);
      pos += chunks[j].length;
    }
    return { bytes: out, modified: true };
  }

  function isBlockedPivotItem(item, args) {
    if (!item || typeof item !== "object") return false;
    var renderer = item.pivotBarItemRenderer || item.pivotBarIconOnlyItemRenderer || item;
    if (!renderer || typeof renderer !== "object") return false;

    var pivotId = String(renderer.pivotIdentifier || renderer.targetId || "");
    var browseId = "";
    if (renderer.navigationEndpoint && renderer.navigationEndpoint.browseEndpoint) {
      browseId = String(renderer.navigationEndpoint.browseEndpoint.browseId || "");
    }
    var hasCreationEndpoint = Boolean(
      renderer.navigationEndpoint &&
      (renderer.navigationEndpoint.creationEntryEndpoint ||
       renderer.navigationEndpoint.uploadEndpoint ||
       renderer.navigationEndpoint.reelCreationEndpoint)
    );

    if (args.blockUpload && (pivotId === "FEuploads" || browseId === "FEuploads" || hasCreationEndpoint)) {
      return true;
    }
    if (args.blockImmersive && (pivotId === "FEimmersive" || browseId === "FEimmersive" ||
        pivotId === "FEsamples" || browseId === "FEsamples")) {
      return true;
    }
    if (args.blockShorts && (pivotId === "FEshorts" || browseId === "FEshorts" ||
        Boolean(renderer.navigationEndpoint && renderer.navigationEndpoint.reelWatchEndpoint))) {
      return true;
    }
    return false;
  }

  function isAdOrBlockedItem(item, args) {
    if (!item || typeof item !== "object") return false;

    for (var k in item) {
      if (!Object.prototype.hasOwnProperty.call(item, k)) continue;
      if (AD_RENDERER_KEYS[k]) return true;
      if (args.blockShorts && SHORTS_RENDERER_KEYS[k]) return true;
    }

    // Check richItemRenderer -> content wrapper
    if (item.richItemRenderer && item.richItemRenderer.content) {
      var rc = item.richItemRenderer.content;
      for (var rk in rc) {
        if (Object.prototype.hasOwnProperty.call(rc, rk)) {
          if (AD_RENDERER_KEYS[rk]) return true;
          if (args.blockShorts && SHORTS_RENDERER_KEYS[rk]) return true;
        }
      }
    }

    // Check richSectionRenderer -> richShelfRenderer (Shorts shelf)
    if (args.blockShorts && item.richSectionRenderer && item.richSectionRenderer.content) {
      var sc = item.richSectionRenderer.content;
      if (sc.reelShelfRenderer) return true;
      if (sc.richShelfRenderer && sc.richShelfRenderer.isShorts) return true;
    }

    // Check ElementRenderer EML strings for ad/promo templates
    if (item.elementRenderer && item.elementRenderer.newElement && item.elementRenderer.newElement.type) {
      var emlType = String(item.elementRenderer.newElement.type.componentType ||
                           item.elementRenderer.newElement.type || "");
      if (/ad_slot|promoted_|_ad\.eml|masthead_ad|shopping_ad|brand_promo/i.test(emlType)) {
        return true;
      }
      if (args.blockShorts && /shorts_shelf|reel_shelf/i.test(emlType)) {
        return true;
      }
    }

    return isBlockedPivotItem(item, args);
  }

  function normalizeCaptionTracks(captions, args) {
    if (!captions || typeof captions !== "object") return false;
    var tracklist = captions.playerCaptionsTracklistRenderer;
    if (!tracklist || typeof tracklist !== "object") return false;

    var targetLang = args.captionLang || args.lang || "en";
    if (!targetLang || targetLang === "auto") return false;

    var modified = false;
    if (Array.isArray(tracklist.translationLanguages)) {
      // Ensure preferred target language (e.g. "en") is marked safely without hardcoding "vi"
      var hasTarget = false;
      for (var i = 0; i < tracklist.translationLanguages.length; i++) {
        var entry = tracklist.translationLanguages[i];
        if (entry && entry.languageCode === targetLang) {
          hasTarget = true;
          break;
        }
      }
      if (!hasTarget && targetLang === "en") {
        tracklist.translationLanguages.unshift({
          languageCode: "en",
          languageName: { simpleText: "English" }
        });
        modified = true;
      }
    }

    if (Array.isArray(tracklist.audioTracks)) {
      for (var j = 0; j < tracklist.audioTracks.length; j++) {
        var at = tracklist.audioTracks[j];
        if (at && typeof at === "object" && at.captionsInitialState === "CAPTIONS_INITIAL_STATE_OFF_RECOMMENDED") {
          // Preserve user choice; do not force foreign subtitles
        }
      }
    }
    return modified;
  }

  function sanitizeNode(node, args, depth) {
    if (!node || typeof node !== "object" || depth > 18) return false;
    var modified = false;

    if (Array.isArray(node)) {
      for (var i = node.length - 1; i >= 0; i--) {
        if (isAdOrBlockedItem(node[i], args)) {
          node.splice(i, 1);
          modified = true;
        } else if (node[i] && typeof node[i] === "object") {
          if (sanitizeNode(node[i], args, depth + 1)) {
            modified = true;
          }
        }
      }
      return modified;
    }

    for (var key in node) {
      if (!Object.prototype.hasOwnProperty.call(node, key)) continue;

      if (AD_RENDERER_KEYS[key] || (args.blockShorts && SHORTS_RENDERER_KEYS[key])) {
        delete node[key];
        modified = true;
        continue;
      }

      var val = node[key];
      if (val && typeof val === "object") {
        if (sanitizeNode(val, args, depth + 1)) {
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
    if (typeof $response === "undefined" || !$response) {
      safeDone({});
      return;
    }

    var args = parseArguments(typeof $argument !== "undefined" ? $argument : null, DEFAULT_ARGS);
    var reqUrl = (typeof $request !== "undefined" && $request && $request.url) ? String($request.url) : "";
    var body = $response.body;

    if (body === undefined || body === null) {
      safeDone({});
      return;
    }

    var contentType = getHeaderCaseInsensitive($response.headers, "Content-Type").toLowerCase();
    var isBinaryInput = body instanceof Uint8Array;

    // Dedicated ad_break endpoint safeguard
    if (/\/youtubei\/v1\/(?:player\/)?ad_break(?:[/?#]|$)/.test(reqUrl)) {
      safeDone({ body: isBinaryInput ? new Uint8Array(0) : "{}" });
      return;
    }

    // Binary mode (`binary-body-mode=1`): distinguish binary Protobuf vs UTF-8 JSON bytes
    if (isBinaryInput) {
      var looksLikeJsonBytes =
        contentType.indexOf("json") !== -1 ||
        (contentType.indexOf("protobuf") === -1 && body.length > 1 && (body[0] === 0x7b || body[0] === 0x5b || body[0] === 0x29));

      if (!looksLikeJsonBytes) {
        if (args.protoWireFilter && /\/youtubei\/v1\/player(?:[/?#]|$)/.test(reqUrl)) {
          var stripped = stripProtobufTopLevelTags(body, PLAYER_PROTO_AD_TAGS);
          if (stripped && stripped.modified) {
            if (args.debug && typeof console !== "undefined") {
              console.log("[YouTube-Response] Stripped top-level Protobuf ad tags on /player");
            }
            safeDone({ body: stripped.bytes });
            return;
          }
        }
        safeDone({});
        return;
      }

      // Decode UTF-8 JSON bytes when binary-body-mode=1 intercepts a JSON response
      if (typeof TextDecoder !== "undefined") {
        body = new TextDecoder("utf-8").decode(body);
      } else {
        var chars = [];
        for (var bi = 0; bi < body.length; bi++) chars.push(String.fromCharCode(body[bi]));
        body = decodeURIComponent(escape(chars.join("")));
      }
    }

    if (typeof body !== "string" || contentType.indexOf("protobuf") !== -1) {
      safeDone({});
      return;
    }

    // Strip optional XSSI prefix `)]}'\n` if present on web endpoints
    var xssiPrefix = "";
    var jsonStr = body;
    if (jsonStr.slice(0, 4) === ")]}'") {
      var nlIdx = jsonStr.indexOf("\n");
      if (nlIdx !== -1) {
        xssiPrefix = jsonStr.slice(0, nlIdx + 1);
        jsonStr = jsonStr.slice(nlIdx + 1);
      }
    }

    var trimmed = jsonStr.trim();
    if (!trimmed || (trimmed.charAt(0) !== "{" && trimmed.charAt(0) !== "[")) {
      safeDone({});
      return;
    }

    var data = JSON.parse(trimmed);
    if (!data || typeof data !== "object") {
      safeDone({});
      return;
    }

    var modified = false;

    // 1. Strip top-level player ad fields
    for (var t = 0; t < TOP_LEVEL_AD_KEYS.length; t++) {
      var adKey = TOP_LEVEL_AD_KEYS[t];
      if (adKey in data) {
        delete data[adKey];
        modified = true;
      }
    }

    // 2. Strip auxiliaryUi upsell/promo messages
    if (data.auxiliaryUi && data.auxiliaryUi.messageRenderers) {
      var mr = data.auxiliaryUi.messageRenderers;
      var promoKeys = ["upsellDialogRenderer", "mealbarPromoRenderer", "interstitialPromoRenderer", "bkaEnforcementMessageViewModel"];
      for (var p = 0; p < promoKeys.length; p++) {
        if (promoKeys[p] in mr) {
          delete mr[promoKeys[p]];
          modified = true;
        }
      }
    }

    // 3. Strip overlay ads & enforcement popups
    if (Array.isArray(data.messages)) {
      var beforeLen = data.messages.length;
      data.messages = data.messages.filter(function (msg) {
        return !(msg && (msg.mealbarPromoRenderer || msg.upsellDialogRenderer || msg.interstitialPromoRenderer));
      });
      if (data.messages.length !== beforeLen) modified = true;
    }

    // 4. Normalize captions metadata (device-neutral / configurable lang, never hardcoded "vi")
    if (data.captions && normalizeCaptionTracks(data.captions, args)) {
      modified = true;
    }

    // 5. Recursively strip feed/search/guide ad renderers and configured pivot tabs
    if (sanitizeNode(data, args, 0)) {
      modified = true;
    }

    if (!modified) {
      safeDone({});
      return;
    }

    if (args.debug && typeof console !== "undefined") {
      console.log("[YouTube-Response] Sanitized JSON response for: " + reqUrl);
    }

    var outText = xssiPrefix + JSON.stringify(data);
    if (isBinaryInput) {
      var outBytes;
      if (typeof TextEncoder !== "undefined") {
        outBytes = new TextEncoder().encode(outText);
      } else {
        var utf8 = unescape(encodeURIComponent(outText));
        outBytes = new Uint8Array(utf8.length);
        for (var oi = 0; oi < utf8.length; oi++) outBytes[oi] = utf8.charCodeAt(oi);
      }
      safeDone({ body: outBytes });
      return;
    }

    safeDone({ body: outText });
  } catch (err) {
    if (typeof console !== "undefined" && typeof $argument !== "undefined" && String($argument).indexOf("debug=true") !== -1) {
      console.log("[YouTube-Response] Safe fallback on error: " + (err && err.message ? err.message : String(err)));
    }
    safeDone({});
  }
})();
