/**
 * @file youtube-response.js
 * @description Shadowrocket JSC HTTP-Response sanitizer & background playback enabler for
 *   YouTube & YouTube Music (`youtubei.googleapis.com`, `www.youtube.com`, `music.youtube.com`).
 *   - Supports dual-mode `binary-body-mode=1` (`Uint8Array` Protobuf AND UTF-8 JSON bytes) as
 *     well as plain UTF-8 string JSON responses.
 *   - Strips pre-roll/mid-roll ad placements (`adPlacements`, `playerAds`, `adSlots`,
 *     `adBreakHeartbeatParams`, `pageadViewthroughconversion`), feed ad renderers, masthead ads,
 *     Shorts reel ads (`reel_watch_sequence`), and upsell/promo modals.
 *   - Restores YouTube & YouTube Music **background playback** and **Picture-in-Picture (PiP)**
 *     across `/youtubei/v1/player`, `/youtubei/v1/get_watch`, and `/youtubei/v1/account/get_setting`
 *     in both binary Protobuf and JSON responses.
 *   - Removes unwanted navigation tabs (`SPunlimited`, `FEuploads`, `FEmusic_immersive`,
 *     `FEimmersive`, `FEsamples`, optional `FEshorts`) in `/youtubei/v1/guide` (binary & JSON).
 *   - Eliminates hardcoded `"vi"` locale overrides: configurable via `argument=` with `"en"` /
 *     device-neutral defaults.
 *   - Fail-safe `try/catch` + bounds-checked Protobuf wire parser with `$done({})` fallback and
 *     dirty-flag tracking to avoid unnecessary re-serialization.
 *
 * @note Binary Protobuf Wire Tags Covered (Zero-Dependency Exact 53-bit Arithmetic Codec):
 *   - `/player` (`PlayerResponse`):
 *     * Strip field `7` (`adPlacements`), field `68` (`adSlots`), and `9 -> 18` (`playbackTracking.pageadViewthroughconversion`).
 *     * Mutate field `2` (`playabilityStatus`): set field `4` (`playableInBackground = true`),
 *       field `11 -> 64657230 -> 1` (`backgroundabilityRenderer.playableInBackground = true`),
 *       field `21 -> 151635310 -> {1: 1, 8: 1}` (`pictureInPictureAbility.active = true`).
 *   - `/get_watch` (`WatchResponse`):
 *     * Mutate embedded `PlayerResponse` at field `1` (`contents`) -> field `2` (`player`).
 *   - `/account/get_setting` (`SettingResponse`):
 *     * Inject/enable `88478200` (`backgroundPlayBackSettingRenderer`) in field `6` (`settingItems`)
 *       and enable PiP/background boolean setting (`clientSettingEnum.item = 151`) under `categoryId = 10135`.
 *   - `/guide` (`GuideResponse`):
 *     * Filter `labelItems` (field `4`) & `iconItems` (field `6`) -> `117866661` (`guideSectionRenderer`)
 *       -> `1` (`rendererItems`) -> `318370163` / `117501096` -> `1` (`browseId`).
 *   - `/browse`, `/next`, `/search`, `/reel/reel_watch_sequence`:
 *     * Sanitized recursively in JSON mode; opaque binary ElementRenderer frames safely pass through
 *       untouched via `$done({})` so app playback never stalls.
 *
 * @supported_arguments
 *   lang=en
 *   lyricLang=en
 *   captionLang=en
 *   backgroundPlay=true
 *   enablePiP=true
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
    backgroundPlay: true,
    enablePiP: true,
    blockUpload: true,
    blockImmersive: true,
    blockShorts: false,
    protoWireFilter: true,
    debug: false
  };

  var MAX_PROTO_FIELDS = 100000;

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

  function decodeUtf8(bytes) {
    if (typeof TextDecoder !== "undefined") {
      return new TextDecoder("utf-8").decode(bytes);
    }
    var chars = [];
    for (var i = 0; i < bytes.length; i++) chars.push(String.fromCharCode(bytes[i]));
    return decodeURIComponent(escape(chars.join("")));
  }

  function encodeUtf8(str) {
    if (typeof TextEncoder !== "undefined") {
      return new TextEncoder().encode(str);
    }
    var utf8 = unescape(encodeURIComponent(str));
    var out = new Uint8Array(utf8.length);
    for (var i = 0; i < utf8.length; i++) out[i] = utf8.charCodeAt(i);
    return out;
  }

  /* ============================================================================
   * Zero-Dependency Bounds-Checked Protobuf Wire Codec (53-bit Exact Arithmetic)
   * ========================================================================== */

  function concatBytes(chunks) {
    var total = 0;
    for (var i = 0; i < chunks.length; i++) total += chunks[i].length;
    var out = new Uint8Array(total);
    var pos = 0;
    for (var j = 0; j < chunks.length; j++) {
      out.set(chunks[j], pos);
      pos += chunks[j].length;
    }
    return out;
  }

  function encodeVarint(num) {
    var bytes = [];
    var n = Math.floor(num);
    while (n >= 0x80) {
      bytes.push((n % 0x80) | 0x80);
      n = Math.floor(n / 0x80);
    }
    bytes.push(n & 0x7f);
    return new Uint8Array(bytes);
  }

  function encodeVarintField(fieldNumber, val) {
    var tag = encodeVarint(fieldNumber * 8 + 0);
    var v = encodeVarint(val);
    return concatBytes([tag, v]);
  }

  function encodeBytesField(fieldNumber, payload) {
    var tag = encodeVarint(fieldNumber * 8 + 2);
    var len = encodeVarint(payload.length);
    return concatBytes([tag, len, payload]);
  }

  function readVarintNumber(buf, start, end) {
    var val = 0;
    var mult = 1;
    var count = 0;
    for (var i = start; i < end && count < 8; i++) {
      var b = buf[i];
      val += (b & 0x7f) * mult;
      mult *= 128;
      count++;
      if ((b & 0x80) === 0) return val;
    }
    return -1;
  }

  function parseProtoFields(buf, state) {
    if (!(buf instanceof Uint8Array)) return null;
    var fields = [];
    var offset = 0;
    var len = buf.length;
    var counter = state || { count: 0 };

    while (offset < len) {
      if (++counter.count > MAX_PROTO_FIELDS) return null;
      var start = offset;

      // Read tag varint (up to 6 bytes to safely cover 29-bit fieldNumber * 8 + 3-bit wireType)
      var tag = 0;
      var mult = 1;
      var b = 0;
      var tBytes = 0;
      do {
        if (offset >= len || tBytes >= 6) return null;
        b = buf[offset++];
        tag += (b & 0x7f) * mult;
        mult *= 128;
        tBytes++;
      } while ((b & 0x80) !== 0);

      var wire = tag % 8;
      var no = Math.floor(tag / 8);
      if (no <= 0 || no > 536870911) return null;

      var tagEnd = offset;
      var payloadStart = offset;

      if (wire === 0) {
        var vCount = 0;
        do {
          if (offset >= len || vCount >= 10) return null;
          b = buf[offset++];
          vCount++;
        } while ((b & 0x80) !== 0);
      } else if (wire === 1) {
        if (offset + 8 > len) return null;
        offset += 8;
      } else if (wire === 2) {
        var pLen = 0;
        var lMult = 1;
        var lBytes = 0;
        do {
          if (offset >= len || lBytes >= 5) return null;
          b = buf[offset++];
          pLen += (b & 0x7f) * lMult;
          lMult *= 128;
          lBytes++;
        } while ((b & 0x80) !== 0);
        payloadStart = offset;
        if (pLen < 0 || offset + pLen > len) return null;
        offset += pLen;
      } else if (wire === 5) {
        if (offset + 4 > len) return null;
        offset += 4;
      } else {
        // Wire types 3/4 (deprecated groups) or 6/7: fail safely
        return null;
      }

      fields.push({
        no: no,
        wire: wire,
        start: start,
        tagEnd: tagEnd,
        payloadStart: payloadStart,
        end: offset
      });
    }

    return fields;
  }

  /**
   * Ensures a nested message wrapper `outerTag -> innerTag` exists and sets scalar varint fields inside `innerTag`.
   */
  function upsertNestedAbility(buf, rendererTag, targetVarints, state) {
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;

    var chunks = [];
    var foundRenderer = false;
    var modified = false;

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.no !== rendererTag) {
        chunks.push(buf.subarray(f.start, f.end));
        continue;
      }
      if (f.wire !== 2) return null;
      foundRenderer = true;

      var innerBuf = buf.subarray(f.payloadStart, f.end);
      var innerFields = parseProtoFields(innerBuf, state);
      if (!innerFields) return null;

      var innerChunks = [];
      var seenKeys = {};
      var innerModified = false;

      for (var j = 0; j < innerFields.length; j++) {
        var inf = innerFields[j];
        if (Object.prototype.hasOwnProperty.call(targetVarints, inf.no)) {
          if (inf.wire !== 0) return null;
          var desired = targetVarints[inf.no];
          var current = readVarintNumber(innerBuf, inf.tagEnd, inf.end);
          if (!seenKeys[inf.no]) {
            seenKeys[inf.no] = true;
            if (current === desired) {
              innerChunks.push(innerBuf.subarray(inf.start, inf.end));
            } else {
              innerChunks.push(encodeVarintField(inf.no, desired));
              innerModified = true;
            }
          } else {
            // Deduplicate repeated scalar
            innerModified = true;
          }
        } else {
          innerChunks.push(innerBuf.subarray(inf.start, inf.end));
        }
      }

      for (var tk in targetVarints) {
        if (Object.prototype.hasOwnProperty.call(targetVarints, tk) && !seenKeys[tk]) {
          innerChunks.push(encodeVarintField(Number(tk), targetVarints[tk]));
          innerModified = true;
        }
      }

      if (innerModified) {
        chunks.push(encodeBytesField(rendererTag, concatBytes(innerChunks)));
        modified = true;
      } else {
        chunks.push(buf.subarray(f.start, f.end));
      }
    }

    if (!foundRenderer) {
      var newInnerChunks = [];
      for (var nk in targetVarints) {
        if (Object.prototype.hasOwnProperty.call(targetVarints, nk)) {
          newInnerChunks.push(encodeVarintField(Number(nk), targetVarints[nk]));
        }
      }
      chunks.push(encodeBytesField(rendererTag, concatBytes(newInnerChunks)));
      modified = true;
    }

    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  /**
   * Mutates `PlayabilityStatus` (PlayerResponse field 2) to enable background playback & PiP.
   */
  function mutatePlayabilityStatusProto(buf, args, state) {
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;

    var chunks = [];
    var modified = false;
    var hasPlayableInBg = false;
    var hasBgRenderer = false;
    var hasPipRenderer = false;

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.no === 1 && f.wire !== 0) return null;

      if (args.backgroundPlay && f.no === 4) {
        if (f.wire !== 0) return null;
        if (!hasPlayableInBg) {
          hasPlayableInBg = true;
          var cur = readVarintNumber(buf, f.tagEnd, f.end);
          if (cur === 1) {
            chunks.push(buf.subarray(f.start, f.end));
          } else {
            chunks.push(encodeVarintField(4, 1));
            modified = true;
          }
        } else {
          modified = true;
        }
        continue;
      }

      if (args.backgroundPlay && f.no === 11) {
        if (f.wire !== 2) return null;
        hasBgRenderer = true;
        var bgRes = upsertNestedAbility(buf.subarray(f.payloadStart, f.end), 64657230, { 1: 1 }, state);
        if (!bgRes) return null;
        if (bgRes.modified) {
          chunks.push(encodeBytesField(11, bgRes.bytes));
          modified = true;
        } else {
          chunks.push(buf.subarray(f.start, f.end));
        }
        continue;
      }

      if (args.enablePiP && f.no === 21) {
        if (f.wire !== 2) return null;
        hasPipRenderer = true;
        var pipRes = upsertNestedAbility(buf.subarray(f.payloadStart, f.end), 151635310, { 1: 1, 4: 0, 6: 0, 8: 1 }, state);
        if (!pipRes) return null;
        if (pipRes.modified) {
          chunks.push(encodeBytesField(21, pipRes.bytes));
          modified = true;
        } else {
          chunks.push(buf.subarray(f.start, f.end));
        }
        continue;
      }

      chunks.push(buf.subarray(f.start, f.end));
    }

    if (args.backgroundPlay && !hasPlayableInBg) {
      chunks.push(encodeVarintField(4, 1));
      modified = true;
    }
    if (args.backgroundPlay && !hasBgRenderer) {
      chunks.push(encodeBytesField(11, encodeBytesField(64657230, encodeVarintField(1, 1))));
      modified = true;
    }
    if (args.enablePiP && !hasPipRenderer) {
      var pipAbility = concatBytes([
        encodeVarintField(1, 1),
        encodeVarintField(4, 0),
        encodeVarintField(6, 0),
        encodeVarintField(8, 1)
      ]);
      chunks.push(encodeBytesField(21, encodeBytesField(151635310, pipAbility)));
      modified = true;
    }

    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  /**
   * Strips ad tracking URLs (field 18: pageadViewthroughconversion) from `PlaybackTracking` (field 9).
   */
  function stripPlaybackTrackingProto(buf, state) {
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;
    var chunks = [];
    var modified = false;
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.no === 18 && f.wire === 2) {
        modified = true;
      } else {
        chunks.push(buf.subarray(f.start, f.end));
      }
    }
    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  /**
   * Sanitizes a `PlayerResponse` protobuf (strips adPlacements=7, adSlots=68, ad tracking=9->18,
   * and enables backgroundPlay & PiP inside playabilityStatus=2).
   */
  function mutatePlayerProtobuf(buf, args, state) {
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;

    var hasPlayability = false;
    for (var check = 0; check < fields.length; check++) {
      if (fields[check].no === 2 && fields[check].wire === 2) {
        hasPlayability = true;
        break;
      }
    }
    if (!hasPlayability) {
      return { bytes: buf, modified: false };
    }

    var chunks = [];
    var modified = false;

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (args.protoWireFilter && (f.no === 7 || f.no === 68) && f.wire === 2) {
        modified = true;
        continue;
      }
      if (args.protoWireFilter && f.no === 9 && f.wire === 2) {
        var tr = stripPlaybackTrackingProto(buf.subarray(f.payloadStart, f.end), state);
        if (!tr) return null;
        if (tr.modified) {
          chunks.push(encodeBytesField(9, tr.bytes));
          modified = true;
        } else {
          chunks.push(buf.subarray(f.start, f.end));
        }
        continue;
      }
      if ((args.backgroundPlay || args.enablePiP) && f.no === 2 && f.wire === 2) {
        var ps = mutatePlayabilityStatusProto(buf.subarray(f.payloadStart, f.end), args, state);
        if (!ps) return null;
        if (ps.modified) {
          chunks.push(encodeBytesField(2, ps.bytes));
          modified = true;
        } else {
          chunks.push(buf.subarray(f.start, f.end));
        }
        continue;
      }
      chunks.push(buf.subarray(f.start, f.end));
    }

    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  /**
   * Mutates `/youtubei/v1/get_watch` (`WatchResponse`: field 1 `contents` -> field 2 `player`).
   */
  function mutateGetWatchProtobuf(buf, args, state) {
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;

    var chunks = [];
    var modified = false;

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.no !== 1 || f.wire !== 2) {
        chunks.push(buf.subarray(f.start, f.end));
        continue;
      }

      var contentBuf = buf.subarray(f.payloadStart, f.end);
      var contentFields = parseProtoFields(contentBuf, state);
      if (!contentFields) return null;

      var innerChunks = [];
      var innerModified = false;

      for (var j = 0; j < contentFields.length; j++) {
        var cf = contentFields[j];
        if (cf.no === 2 && cf.wire === 2) {
          var playerRes = mutatePlayerProtobuf(contentBuf.subarray(cf.payloadStart, cf.end), args, state);
          if (!playerRes) return null;
          if (playerRes.modified) {
            innerChunks.push(encodeBytesField(2, playerRes.bytes));
            innerModified = true;
          } else {
            innerChunks.push(contentBuf.subarray(cf.start, cf.end));
          }
        } else {
          innerChunks.push(contentBuf.subarray(cf.start, cf.end));
        }
      }

      if (innerModified) {
        chunks.push(encodeBytesField(1, concatBytes(innerChunks)));
        modified = true;
      } else {
        chunks.push(buf.subarray(f.start, f.end));
      }
    }

    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  function buildPipSettingSubEntry() {
    // SubSetting (61331416: settingBooleanRenderer) toggling clientSettingEnum.item = 151
    var enumMsg = encodeVarintField(1, 151);
    var enableData = concatBytes([encodeBytesField(1, enumMsg), encodeVarintField(3, 1)]);
    var disableData = concatBytes([encodeBytesField(1, enumMsg), encodeVarintField(3, 0)]);
    var enableEp = encodeBytesField(81212182, encodeBytesField(1, enableData));
    var disableEp = encodeBytesField(81212182, encodeBytesField(1, disableData));
    var boolRenderer = concatBytes([
      encodeBytesField(5, enableEp),
      encodeBytesField(6, disableEp)
    ]);
    return encodeBytesField(3, encodeBytesField(61331416, boolRenderer));
  }

  function buildBackgroundPlaybackSettingItem() {
    // SettingItem (field 6) -> 88478200 (backgroundPlayBackSettingRenderer)
    var iconMsg = encodeVarintField(1, 1093);
    var bgRenderer = concatBytes([
      encodeVarintField(2, 1), // backgroundPlayback = true
      encodeVarintField(3, 1), // download = true
      encodeVarintField(9, 1), // downloadQualitySelection = true
      encodeVarintField(10, 1), // smartDownload = true
      encodeBytesField(14, iconMsg) // icon.iconType = 1093
    ]);
    return encodeBytesField(6, encodeBytesField(88478200, bgRenderer));
  }

  function hasClientSettingItem151(categoryBuf, state) {
    var fields = parseProtoFields(categoryBuf, state);
    if (!fields) return false;
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.no !== 3 || f.wire !== 2) continue;
      var sub = parseProtoFields(categoryBuf.subarray(f.payloadStart, f.end), state);
      if (!sub) continue;
      for (var j = 0; j < sub.length; j++) {
        if (sub[j].no !== 61331416 || sub[j].wire !== 2) continue;
        var brBuf = categoryBuf.subarray(f.payloadStart, f.end).subarray(sub[j].payloadStart, sub[j].end);
        var brFields = parseProtoFields(brBuf, state);
        if (!brFields) continue;
        for (var k = 0; k < brFields.length; k++) {
          if (brFields[k].no !== 5 || brFields[k].wire !== 2) continue;
          var epBuf = brBuf.subarray(brFields[k].payloadStart, brFields[k].end);
          var epFields = parseProtoFields(epBuf, state);
          if (!epFields) continue;
          for (var m = 0; m < epFields.length; m++) {
            if (epFields[m].no !== 81212182 || epFields[m].wire !== 2) continue;
            var scBuf = epBuf.subarray(epFields[m].payloadStart, epFields[m].end);
            var scFields = parseProtoFields(scBuf, state);
            if (!scFields) continue;
            for (var n = 0; n < scFields.length; n++) {
              if (scFields[n].no !== 1 || scFields[n].wire !== 2) continue;
              var sdBuf = scBuf.subarray(scFields[n].payloadStart, scFields[n].end);
              var sdFields = parseProtoFields(sdBuf, state);
              if (!sdFields) continue;
              for (var p = 0; p < sdFields.length; p++) {
                if (sdFields[p].no !== 1 || sdFields[p].wire !== 2) continue;
                var ceBuf = sdBuf.subarray(sdFields[p].payloadStart, sdFields[p].end);
                var ceFields = parseProtoFields(ceBuf, state);
                if (!ceFields) continue;
                for (var q = 0; q < ceFields.length; q++) {
                  if (ceFields[q].no === 1 && ceFields[q].wire === 0) {
                    if (readVarintNumber(ceBuf, ceFields[q].tagEnd, ceFields[q].end) === 151) {
                      return true;
                    }
                  }
                }
              }
            }
          }
        }
      }
    }
    return false;
  }

  /**
   * Mutates `/youtubei/v1/account/get_setting` (`SettingResponse`) to unlock background playback
   * and Picture-in-Picture settings for YouTube & YouTube Music iOS.
   */
  function mutateGetSettingProtobuf(buf, args, state) {
    if (!args.backgroundPlay && !args.enablePiP) {
      return { bytes: buf, modified: false };
    }
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;

    var chunks = [];
    var modified = false;
    var hasBgSettingItem = false;

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if (f.no !== 6 || f.wire !== 2) {
        chunks.push(buf.subarray(f.start, f.end));
        continue;
      }

      var itemBuf = buf.subarray(f.payloadStart, f.end);
      var itemFields = parseProtoFields(itemBuf, state);
      if (!itemFields) return null;

      var itemChunks = [];
      var itemModified = false;

      for (var j = 0; j < itemFields.length; j++) {
        var inf = itemFields[j];
        if (inf.no === 88478200 && inf.wire === 2 && args.backgroundPlay) {
          hasBgSettingItem = true;
          var bgUpdate = upsertNestedAbility(itemBuf, 88478200, { 2: 1, 3: 1, 9: 1, 10: 1 }, state);
          if (!bgUpdate) return null;
          if (bgUpdate.modified) {
            itemChunks = [bgUpdate.bytes];
            itemModified = true;
            break;
          } else {
            itemChunks.push(itemBuf.subarray(inf.start, inf.end));
          }
        } else if (inf.no === 66930374 && inf.wire === 2 && args.enablePiP) {
          var catBuf = itemBuf.subarray(inf.payloadStart, inf.end);
          var catFields = parseProtoFields(catBuf, state);
          if (!catFields) return null;
          var isTargetCategory = false;
          for (var c = 0; c < catFields.length; c++) {
            if (catFields[c].no === 4 && catFields[c].wire === 0 &&
                readVarintNumber(catBuf, catFields[c].tagEnd, catFields[c].end) === 10135) {
              isTargetCategory = true;
              break;
            }
          }
          if (isTargetCategory && !hasClientSettingItem151(catBuf, state)) {
            var updatedCat = concatBytes([catBuf, buildPipSettingSubEntry()]);
            itemChunks.push(encodeBytesField(66930374, updatedCat));
            itemModified = true;
          } else {
            itemChunks.push(itemBuf.subarray(inf.start, inf.end));
          }
        } else {
          itemChunks.push(itemBuf.subarray(inf.start, inf.end));
        }
      }

      if (itemModified) {
        chunks.push(encodeBytesField(6, concatBytes(itemChunks)));
        modified = true;
      } else {
        chunks.push(buf.subarray(f.start, f.end));
      }
    }

    if (args.backgroundPlay && !hasBgSettingItem) {
      chunks.push(buildBackgroundPlaybackSettingItem());
      modified = true;
    }

    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  function getBlockedGuideBrowseIds(args) {
    var blocked = { SPunlimited: true };
    if (args.blockUpload) blocked.FEuploads = true;
    if (args.blockImmersive) {
      blocked.FEmusic_immersive = true;
      blocked.FEimmersive = true;
      blocked.FEsamples = true;
    }
    if (args.blockShorts) blocked.FEshorts = true;
    return blocked;
  }

  function extractGuideEntryBrowseId(rendererItemBuf, state) {
    var fields = parseProtoFields(rendererItemBuf, state);
    if (!fields) return "";
    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if ((f.no === 318370163 || f.no === 117501096) && f.wire === 2) {
        var entryBuf = rendererItemBuf.subarray(f.payloadStart, f.end);
        var entryFields = parseProtoFields(entryBuf, state);
        if (!entryFields) continue;
        for (var j = 0; j < entryFields.length; j++) {
          if (entryFields[j].no === 1 && entryFields[j].wire === 2) {
            return decodeUtf8(entryBuf.subarray(entryFields[j].payloadStart, entryFields[j].end));
          }
        }
      }
    }
    return "";
  }

  /**
   * Mutates `/youtubei/v1/guide` (`GuideResponse`) to hide Upload, Upgrade (`SPunlimited`),
   * Samples/Immersive, and optional Shorts pivot tabs in binary Protobuf mode.
   */
  function mutateGuideProtobuf(buf, args, state) {
    var blocked = getBlockedGuideBrowseIds(args);
    var fields = parseProtoFields(buf, state);
    if (!fields) return null;

    var chunks = [];
    var modified = false;

    for (var i = 0; i < fields.length; i++) {
      var f = fields[i];
      if ((f.no !== 4 && f.no !== 6) || f.wire !== 2) {
        chunks.push(buf.subarray(f.start, f.end));
        continue;
      }

      var itemBuf = buf.subarray(f.payloadStart, f.end);
      var itemFields = parseProtoFields(itemBuf, state);
      if (!itemFields) return null;

      var itemChunks = [];
      var itemModified = false;

      for (var j = 0; j < itemFields.length; j++) {
        var inf = itemFields[j];
        if (inf.no !== 117866661 || inf.wire !== 2) {
          itemChunks.push(itemBuf.subarray(inf.start, inf.end));
          continue;
        }
        var secBuf = itemBuf.subarray(inf.payloadStart, inf.end);
        var secFields = parseProtoFields(secBuf, state);
        if (!secFields) return null;

        var secChunks = [];
        var secModified = false;

        for (var k = 0; k < secFields.length; k++) {
          var sf = secFields[k];
          if (sf.no === 1 && sf.wire === 2) {
            var browseId = extractGuideEntryBrowseId(secBuf.subarray(sf.payloadStart, sf.end), state);
            if (browseId && blocked[browseId]) {
              secModified = true;
              continue;
            }
          }
          secChunks.push(secBuf.subarray(sf.start, sf.end));
        }

        if (secModified) {
          itemChunks.push(encodeBytesField(117866661, concatBytes(secChunks)));
          itemModified = true;
        } else {
          itemChunks.push(itemBuf.subarray(inf.start, inf.end));
        }
      }

      if (itemModified) {
        chunks.push(encodeBytesField(f.no, concatBytes(itemChunks)));
        modified = true;
      } else {
        chunks.push(buf.subarray(f.start, f.end));
      }
    }

    return { bytes: modified ? concatBytes(chunks) : buf, modified: modified };
  }

  /* ============================================================================
   * JSON Mode Sanitization & Background Playback Helpers
   * ========================================================================== */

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

    if (pivotId === "SPunlimited" || browseId === "SPunlimited") {
      return true;
    }
    if (args.blockUpload && (pivotId === "FEuploads" || browseId === "FEuploads" || hasCreationEndpoint)) {
      return true;
    }
    if (args.blockImmersive && (pivotId === "FEimmersive" || browseId === "FEimmersive" ||
        pivotId === "FEmusic_immersive" || browseId === "FEmusic_immersive" ||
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

    if (item.command && item.command.reelWatchEndpoint &&
        item.command.reelWatchEndpoint.adClientParams &&
        item.command.reelWatchEndpoint.adClientParams.isAd === true) {
      return true;
    }

    for (var k in item) {
      if (!Object.prototype.hasOwnProperty.call(item, k)) continue;
      if (AD_RENDERER_KEYS[k]) return true;
      if (args.blockShorts && SHORTS_RENDERER_KEYS[k]) return true;
    }

    if (item.richItemRenderer && item.richItemRenderer.content) {
      var rc = item.richItemRenderer.content;
      for (var rk in rc) {
        if (Object.prototype.hasOwnProperty.call(rc, rk)) {
          if (AD_RENDERER_KEYS[rk]) return true;
          if (args.blockShorts && SHORTS_RENDERER_KEYS[rk]) return true;
        }
      }
    }

    if (args.blockShorts && item.richSectionRenderer && item.richSectionRenderer.content) {
      var sc = item.richSectionRenderer.content;
      if (sc.reelShelfRenderer) return true;
      if (sc.richShelfRenderer && sc.richShelfRenderer.isShorts) return true;
    }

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

  function enableJsonPlayabilityBackground(ps, args) {
    if (!ps || typeof ps !== "object" || Array.isArray(ps)) return false;
    var modified = false;

    if (args.backgroundPlay) {
      if (ps.playableInBackground !== true) {
        ps.playableInBackground = true;
        modified = true;
      }
      if (!ps.background || !ps.background.backgroundabilityRenderer ||
          ps.background.backgroundabilityRenderer.playableInBackground !== true) {
        ps.background = ps.background && typeof ps.background === "object" ? ps.background : {};
        ps.background.backgroundabilityRenderer =
          ps.background.backgroundabilityRenderer && typeof ps.background.backgroundabilityRenderer === "object"
            ? ps.background.backgroundabilityRenderer
            : {};
        ps.background.backgroundabilityRenderer.playableInBackground = true;
        modified = true;
      }
      if (!ps.miniplayer || !ps.miniplayer.miniplayerRenderer ||
          ps.miniplayer.miniplayerRenderer.playbackMode !== "PLAYBACK_MODE_ALLOW") {
        ps.miniplayer = { miniplayerRenderer: { playbackMode: "PLAYBACK_MODE_ALLOW" } };
        modified = true;
      }
    }

    if (args.enablePiP) {
      if (!ps.pictureInPicture || !ps.pictureInPicture.pictureInPictureRenderer ||
          ps.pictureInPicture.pictureInPictureRenderer.playableInPip !== true) {
        ps.pictureInPicture = { pictureInPictureRenderer: { playableInPip: true } };
        modified = true;
      }
    }

    return modified;
  }

  function normalizeCaptionTracks(captions, args) {
    if (!captions || typeof captions !== "object") return false;
    var tracklist = captions.playerCaptionsTracklistRenderer;
    if (!tracklist || typeof tracklist !== "object") return false;

    var targetLang = args.captionLang || args.lang || "en";
    if (!targetLang || targetLang === "auto" || targetLang === "off") return false;

    var modified = false;
    if (Array.isArray(tracklist.translationLanguages)) {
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

    for (var t = 0; t < TOP_LEVEL_AD_KEYS.length; t++) {
      var tk = TOP_LEVEL_AD_KEYS[t];
      if (Object.prototype.hasOwnProperty.call(node, tk)) {
        delete node[tk];
        modified = true;
      }
    }

    if (node.playabilityStatus && typeof node.playabilityStatus === "object") {
      if (enableJsonPlayabilityBackground(node.playabilityStatus, args)) {
        modified = true;
      }
    }

    if (node.playbackTracking && typeof node.playbackTracking === "object" &&
        "pageadViewthroughconversion" in node.playbackTracking) {
      delete node.playbackTracking.pageadViewthroughconversion;
      modified = true;
    }

    if (node.captions && normalizeCaptionTracks(node.captions, args)) {
      modified = true;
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
        var protoState = { count: 0 };
        var protoOut = null;

        if (/\/youtubei\/v1\/player(?:[/?#]|$)/.test(reqUrl)) {
          protoOut = mutatePlayerProtobuf(body, args, protoState);
        } else if (/\/youtubei\/v1\/get_watch(?:[/?#]|$)/.test(reqUrl)) {
          protoOut = mutateGetWatchProtobuf(body, args, protoState);
        } else if (/\/youtubei\/v1\/account\/get_setting(?:[/?#]|$)/.test(reqUrl)) {
          protoOut = mutateGetSettingProtobuf(body, args, protoState);
        } else if (/\/youtubei\/v1\/guide(?:[/?#]|$)/.test(reqUrl)) {
          protoOut = mutateGuideProtobuf(body, args, protoState);
        }

        if (protoOut && protoOut.modified) {
          if (args.debug && typeof console !== "undefined") {
            console.log("[YouTube-Response] Applied binary Protobuf mutation on: " + reqUrl);
          }
          safeDone({ body: protoOut.bytes });
          return;
        }
        safeDone({});
        return;
      }

      body = decodeUtf8(body);
    }

    if (typeof body !== "string" || contentType.indexOf("protobuf") !== -1) {
      safeDone({});
      return;
    }

    // Strip optional XSSI prefix `)]}'\n` if present on web/music endpoints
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

    // 1. Strip auxiliaryUi upsell/promo messages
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

    // 2. Strip overlay ads & enforcement popups
    if (Array.isArray(data.messages)) {
      var beforeLen = data.messages.length;
      data.messages = data.messages.filter(function (msg) {
        return !(msg && (msg.mealbarPromoRenderer || msg.upsellDialogRenderer || msg.interstitialPromoRenderer));
      });
      if (data.messages.length !== beforeLen) modified = true;
    }

    // 3. Recursively strip ads, enable backgroundPlay/PiP on playabilityStatus, and filter pivot tabs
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
      safeDone({ body: encodeUtf8(outText) });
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
