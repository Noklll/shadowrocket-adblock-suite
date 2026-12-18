/**
 * @file scripts.test.js
 * @description Executes every Shadowrocket JSC script inside an isolated `node:vm` context
 *   simulating Shadowrocket's JavaScriptCore environment (`$request`, `$response`, `$argument`, `$done`)
 *   across valid JSON, binary Protobuf `Uint8Array`, clean payloads, empty bodies, and malformed data.
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const fixtures = require("./fixtures/mock-payloads");

const ROOT_DIR = path.resolve(__dirname, "..");

/**
 * Runs a Shadowrocket JS script inside a fresh VM sandbox and asserts `$done()` is called exactly once.
 */
function runJscScript(relScriptPath, env = {}) {
  const fullPath = path.join(ROOT_DIR, relScriptPath);
  const code = fs.readFileSync(fullPath, "utf8");

  let doneCount = 0;
  let donePayload = undefined;
  const logs = [];

  const sandbox = {
    Uint8Array,
    TextDecoder,
    TextEncoder,
    console: {
      log: (...args) => logs.push(args.join(" "))
    },
    $done: (res) => {
      doneCount++;
      donePayload = res;
    }
  };

  if ("$request" in env) sandbox.$request = env.$request;
  if ("$response" in env) sandbox.$response = env.$response;
  if ("$argument" in env) sandbox.$argument = env.$argument;

  vm.runInNewContext(code, sandbox, { filename: relScriptPath, timeout: 1000 });

  assert.equal(doneCount, 1, `${relScriptPath} must call $done() exactly once (called ${doneCount} times)`);
  assert.equal(typeof donePayload, "object", `${relScriptPath} must pass an object to $done()`);
  const normalized =
    donePayload && typeof donePayload === "object"
      ? Object.assign({}, donePayload)
      : donePayload;
  return { result: normalized, logs };
}

test("YouTube Request Script: Strips ad signals, avoids hardcoded 'vi', supports configurable forceLocale, and passes binary protobuf", () => {
  const script = "scripts/request/youtube-request.js";

  // 1. Default argument preserves client's original locale ("en") while stripping ad signals
  const { result: res1 } = runJscScript(script, {
    $argument: "lang=en&forceLocale=false&stripAdSignals=true&debug=false",
    $request: {
      url: "https://youtubei.googleapis.com/youtubei/v1/player",
      headers: {
        "Content-Type": "application/json",
        "If-None-Match": '"etag-123"',
        "X-YouTube-Ad-Signals": "sig"
      },
      body: JSON.stringify(fixtures.youtubeRequestJson)
    }
  });

  assert.ok(res1.headers, "Expected modified headers");
  assert.equal(res1.headers["If-None-Match"], undefined);
  assert.equal(res1.headers["X-YouTube-Ad-Signals"], undefined);
  const parsed1 = JSON.parse(res1.body);
  assert.equal(parsed1.context.adSignalsInfo, undefined);
  assert.equal(parsed1.context.client.advertisingId, undefined);
  assert.equal(parsed1.adParams, undefined);
  assert.equal(parsed1.context.client.hl, "en");
  assert.equal(parsed1.videoId, "dQw4w9WgXcQ");

  // 2. Explicit forceLocale=true overrides hl cleanly to configured language
  const { result: res2 } = runJscScript(script, {
    $argument: "lang=ja&forceLocale=true",
    $request: {
      url: "https://www.youtube.com/youtubei/v1/browse",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ context: { client: { hl: "fr" } } })
    }
  });
  assert.equal(JSON.parse(res2.body).context.client.hl, "ja");

  // 3. Binary protobuf Uint8Array request body passes through untouched without throwing
  const { result: resProto } = runJscScript(script, {
    $request: {
      url: "https://youtubei.googleapis.com/youtubei/v1/player",
      headers: { "Content-Type": "application/x-protobuf" },
      body: new Uint8Array([0x0a, 0x04, 0x08, 0x01, 0x10, 0x02])
    }
  });
  assert.equal(resProto.body, undefined, "Binary protobuf request body must not be corrupted");
});

test("YouTube Response Script: Sanitizes JSON ads/upsells, XSSI prefixes, pivot toggles, AND binary Protobuf PlayerResponse tags", () => {
  const script = "scripts/response/youtube-response.js";

  // 1. JSON PlayerResponse sanitization
  const { result: playerRes } = runJscScript(script, {
    $argument: "lang=en&captionLang=en&blockUpload=true&blockImmersive=true&blockShorts=false",
    $request: { url: "https://www.youtube.com/youtubei/v1/player" },
    $response: {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fixtures.youtubePlayerJson)
    }
  });
  const cleanPlayer = JSON.parse(playerRes.body);
  assert.equal(cleanPlayer.adPlacements, undefined);
  assert.equal(cleanPlayer.playerAds, undefined);
  assert.equal(cleanPlayer.adSlots, undefined);
  assert.equal(cleanPlayer.adBreakHeartbeatParams, undefined);
  assert.equal(cleanPlayer.auxiliaryUi.messageRenderers.upsellDialogRenderer, undefined);
  assert.equal(cleanPlayer.auxiliaryUi.messageRenderers.mealbarPromoRenderer, undefined);
  assert.equal(cleanPlayer.playabilityStatus.status, "OK");
  assert.equal(cleanPlayer.playabilityStatus.playableInBackground, true);
  assert.equal(cleanPlayer.playabilityStatus.background.backgroundabilityRenderer.playableInBackground, true);
  assert.equal(cleanPlayer.playabilityStatus.miniplayer.miniplayerRenderer.playbackMode, "PLAYBACK_MODE_ALLOW");
  assert.equal(cleanPlayer.playabilityStatus.pictureInPicture.pictureInPictureRenderer.playableInPip, true);
  assert.ok(cleanPlayer.streamingData.hlsManifestUrl);
  assert.equal(cleanPlayer.captions.playerCaptionsTracklistRenderer.translationLanguages[0].languageCode, "en");

  // 2. Guide & Browse with XSSI prefix `)]}'\n` and configurable blockShorts=true
  const xssiBody = ")]}'\n" + JSON.stringify(fixtures.youtubeGuideAndBrowseJson);
  const { result: browseRes } = runJscScript(script, {
    $argument: "blockUpload=true&blockImmersive=true&blockShorts=true",
    $request: { url: "https://www.youtube.com/youtubei/v1/browse" },
    $response: {
      headers: { "Content-Type": "application/json" },
      body: xssiBody
    }
  });
  assert.ok(browseRes.body.startsWith(")]}'\n"), "Must preserve XSSI prefix");
  const cleanBrowse = JSON.parse(browseRes.body.slice(5));
  const pivots = cleanBrowse.items[0].pivotBarRenderer.items.map(
    (x) => (x.pivotBarItemRenderer || x.pivotBarIconOnlyItemRenderer).pivotIdentifier
  );
  assert.deepEqual(pivots, ["FEwhat_to_watch", "FElibrary"]);
  const gridItems = cleanBrowse.contents.richGridRenderer.contents;
  assert.equal(gridItems.length, 1);
  assert.equal(gridItems[0].richItemRenderer.content.videoRenderer.videoId, "legit_video_1");

  // 3. Binary Protobuf PlayerResponse (`binary-body-mode=1`): strips tags 7, 68, and 9->18, and enables bgPlay + PiP
  const playabilityBytes = fixtures.encodeProtoBytesField(
    2,
    fixtures.concatUint8Arrays([
      fixtures.encodeProtoVarintField(1, 0), // status = OK
      fixtures.encodeProtoVarintField(4, 0) // playableInBackground = false
    ])
  );
  const streamingBytes = fixtures.encodeProtoBytesField(4, new Uint8Array([0x0a, 0x03, 0x68, 0x6c, 0x73]));
  const adPlacementBytes = fixtures.encodeProtoBytesField(7, new Uint8Array([0x0a, 0x02, 0x61, 0x64]));
  const trackingBytes = fixtures.encodeProtoBytesField(
    9,
    fixtures.concatUint8Arrays([
      fixtures.encodeProtoBytesField(1, new Uint8Array([0x0a, 0x02, 0x6f, 0x6b])),
      fixtures.encodeProtoBytesField(18, new Uint8Array([0x0a, 0x02, 0x61, 0x64])) // pageadViewthroughconversion
    ])
  );
  const adSlotBytes = fixtures.encodeProtoBytesField(68, new Uint8Array([0x12, 0x02, 0x73, 0x31]));
  const protoPlayerPayload = fixtures.concatUint8Arrays([
    playabilityBytes,
    adPlacementBytes,
    streamingBytes,
    trackingBytes,
    adSlotBytes
  ]);

  const { result: protoRes } = runJscScript(script, {
    $argument: "protoWireFilter=true&backgroundPlay=true&enablePiP=true",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: protoPlayerPayload
    }
  });
  assert.ok(protoRes.body instanceof Uint8Array, "Expected sanitized Uint8Array back");

  // Verify idempotency: running a second pass on the mutated PlayerResponse returns {} (clean!)
  const { result: protoSecondPass } = runJscScript(script, {
    $argument: "protoWireFilter=true&backgroundPlay=true&enablePiP=true",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: protoRes.body
    }
  });
  assert.deepEqual(protoSecondPass, {}, "Mutated binary PlayerResponse should be idempotent on second pass");

  // 4. Binary Protobuf `/youtubei/v1/get_watch` (`contents = 1 -> player = 2`, preserving `next = 3`)
  const nextBytes = fixtures.encodeProtoBytesField(3, new Uint8Array([0x08, 0x2a]));
  const getWatchPayload = fixtures.encodeProtoBytesField(
    1,
    fixtures.concatUint8Arrays([fixtures.encodeProtoBytesField(2, protoPlayerPayload), nextBytes])
  );
  const { result: watchRes } = runJscScript(script, {
    $argument: "protoWireFilter=true&backgroundPlay=true&enablePiP=true",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/get_watch?prettyPrint=false" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: getWatchPayload
    }
  });
  assert.ok(watchRes.body instanceof Uint8Array, "Expected mutated get_watch Uint8Array");
  const { result: watchSecondPass } = runJscScript(script, {
    $argument: "protoWireFilter=true&backgroundPlay=true&enablePiP=true",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/get_watch?prettyPrint=false" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: watchRes.body
    }
  });
  assert.deepEqual(watchSecondPass, {}, "Mutated binary get_watch should be idempotent on second pass");

  // 5. Binary Protobuf `/youtubei/v1/account/get_setting` (adds backgroundPlayBackSettingRenderer & item 151 PiP toggle)
  const category10135 = fixtures.encodeProtoBytesField(66930374, fixtures.encodeProtoVarintField(4, 10135));
  const getSettingPayload = fixtures.encodeProtoBytesField(6, category10135);
  const { result: settingRes } = runJscScript(script, {
    $argument: "backgroundPlay=true&enablePiP=true",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/account/get_setting" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: getSettingPayload
    }
  });
  assert.ok(settingRes.body instanceof Uint8Array);
  assert.ok(settingRes.body.length > getSettingPayload.length, "Expected injected background & PiP setting entries");
  const { result: settingSecondPass } = runJscScript(script, {
    $argument: "backgroundPlay=true&enablePiP=true",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/account/get_setting" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: settingRes.body
    }
  });
  assert.deepEqual(settingSecondPass, {}, "Mutated binary get_setting should be idempotent on second pass");

  // 6. Binary Protobuf `/youtubei/v1/guide` (tests >2^28 tag 318370163 & strips SPunlimited, FEuploads, FEmusic_immersive)
  const encStr = (s) => new TextEncoder().encode(s);
  const mkGuideItem = (browseId) =>
    fixtures.encodeProtoBytesField(
      1,
      fixtures.encodeProtoBytesField(318370163, fixtures.encodeProtoBytesField(1, encStr(browseId)))
    );
  const guidePayload = fixtures.encodeProtoBytesField(
    6,
    fixtures.encodeProtoBytesField(
      117866661,
      fixtures.concatUint8Arrays([
        mkGuideItem("FEwhat_to_watch"),
        mkGuideItem("SPunlimited"),
        mkGuideItem("FEuploads"),
        mkGuideItem("FEmusic_immersive"),
        mkGuideItem("FElibrary")
      ])
    )
  );
  const { result: guideRes } = runJscScript(script, {
    $argument: "blockUpload=true&blockImmersive=true&blockShorts=false",
    $request: { url: "https://youtubei.googleapis.com/youtubei/v1/guide" },
    $response: {
      headers: { "Content-Type": "application/x-protobuf" },
      body: guidePayload
    }
  });
  assert.ok(guideRes.body instanceof Uint8Array);
  const guideText = new TextDecoder().decode(guideRes.body);
  assert.ok(guideText.includes("FEwhat_to_watch"));
  assert.ok(guideText.includes("FElibrary"));
  assert.ok(!guideText.includes("SPunlimited"));
  assert.ok(!guideText.includes("FEuploads"));
  assert.ok(!guideText.includes("FEmusic_immersive"));

  // 7. Dual-mode binary-body-mode=1 when `/youtubei/v1/player` returns JSON bytes (e.g. music.youtube.com)
  const jsonBytesInput = new TextEncoder().encode(JSON.stringify(fixtures.youtubePlayerJson));
  const { result: dualRes } = runJscScript(script, {
    $request: { url: "https://music.youtube.com/youtubei/v1/player" },
    $response: {
      headers: { "Content-Type": "application/json; charset=UTF-8" },
      body: jsonBytesInput
    }
  });
  assert.ok(dualRes.body instanceof Uint8Array);
  const decodedDual = JSON.parse(new TextDecoder().decode(dualRes.body));
  assert.equal(decodedDual.adPlacements, undefined);
  assert.equal(decodedDual.playabilityStatus.playableInBackground, true);
  assert.equal(decodedDual.videoDetails.videoId, "dQw4w9WgXcQ");
});

test("Spotify Request & Response Scripts: Strip caching/ad headers and HPTO/ad slots while preserving albums & auth", () => {
  const { result: reqRes } = runJscScript("scripts/request/spotify-request.js", {
    $argument: "lang=auto",
    $request: {
      url: "https://spclient.wg.spotify.com/user-customization-service/v1/customize",
      headers: {
        Authorization: "Bearer secret_token",
        "Client-Token": "ct_123",
        "If-None-Match": '"etag_sp"',
        "X-Spotify-Ads-Context": "ad_ctx",
        "Accept-Language": "en-US"
      }
    }
  });
  assert.equal(reqRes.headers.Authorization, "Bearer secret_token");
  assert.equal(reqRes.headers["Client-Token"], "ct_123");
  assert.equal(reqRes.headers["If-None-Match"], undefined);
  assert.equal(reqRes.headers["X-Spotify-Ads-Context"], undefined);
  assert.equal(reqRes.headers["Accept-Language"], "en-US");

  const { result: respRes } = runJscScript("scripts/response/spotify-response.js", {
    $argument: "lyricLang=en&blockPromos=true",
    $response: {
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(fixtures.spotifyHomeJson)
    }
  });
  const spData = JSON.parse(respRes.body);
  assert.equal(spData.ads_enabled, false);
  assert.equal(spData.hpto_enabled, false);
  assert.equal(spData.hpto, undefined);
  assert.deepEqual(spData.ad_slots, []);
  assert.equal(spData.upsell, undefined);
  assert.equal(spData.sections.length, 1);
  assert.equal(spData.sections[0].id, "recently-played");
});

test("Per-App Response Sanitizers: SoundCloud, Alight Motion, PicsArt, Wink, Truecaller, KineMaster, CamScanner, BeautyPlus, RevenueCat", () => {
  // SoundCloud
  const sc = JSON.parse(
    runJscScript("scripts/response/soundcloud-response.js", {
      $response: { body: JSON.stringify(fixtures.soundcloudStreamJson) }
    }).result.body
  );
  assert.equal(sc.collection.length, 1);
  assert.equal(sc.collection[0].id, 101);
  assert.deepEqual(sc.ad_calls, []);
  assert.equal(sc.upsell_banners, undefined);
  assert.ok(sc.next_href);

  // Alight Motion
  const am = JSON.parse(
    runJscScript("scripts/response/alight-motion-response.js", {
      $response: { body: JSON.stringify(fixtures.alightMotionJson) }
    }).result.body
  );
  assert.equal(am.result.showAds, false);
  assert.equal(am.result.telemetryEnabled, false);
  assert.deepEqual(am.result.ads, []);
  assert.deepEqual(am.result.rewardedAdPrompts, []);
  assert.deepEqual(am.result.promoBanners, []);
  assert.equal(am.result.projectQuota, 50);

  // PicsArt
  const pa = JSON.parse(
    runJscScript("scripts/response/picsart-response.js", {
      $response: { body: JSON.stringify(fixtures.picsartJson) }
    }).result.body
  );
  assert.equal(pa.status, "success");
  assert.equal(pa.ads_enabled, false);
  assert.equal(pa.ad_config, undefined);
  assert.deepEqual(pa.popups, []);
  assert.equal(pa.response.length, 1);
  assert.equal(pa.response[0].id, "sticker_1");

  // Wink
  const wk = JSON.parse(
    runJscScript("scripts/response/wink-response.js", {
      $response: { body: JSON.stringify(fixtures.winkJson) }
    }).result.body
  );
  assert.equal(wk.code, 0);
  assert.equal(wk.data.splash_ad, undefined);
  assert.equal(wk.data.popup_info, undefined);
  assert.equal(wk.data.banner_list.length, 1);
  assert.equal(wk.data.banner_list[0].id, "tool_1");

  // Truecaller
  const tc = JSON.parse(
    runJscScript("scripts/response/truecaller-response.js", {
      $response: { body: JSON.stringify(fixtures.truecallerJson) }
    }).result.body
  );
  assert.equal(tc.profile.firstName, "Alex");
  assert.deepEqual(tc.ads, []);
  assert.deepEqual(tc.campaigns, []);
  assert.deepEqual(tc.adFreeUpsellBanners, []);

  // KineMaster
  const km = JSON.parse(
    runJscScript("scripts/response/kinemaster-response.js", {
      $response: { body: JSON.stringify(fixtures.kinemasterJson) }
    }).result.body
  );
  assert.equal(km.show_ads, false);
  assert.deepEqual(km.ads, []);
  assert.deepEqual(km.promo_popups, []);
  assert.equal(km.assets_count, 42);

  // CamScanner
  const cs = JSON.parse(
    runJscScript("scripts/response/camscanner-response.js", {
      $response: { body: JSON.stringify(fixtures.camscannerJson) }
    }).result.body
  );
  assert.equal(cs.ret, 0);
  assert.equal(cs.data.ad_switch, 0);
  assert.deepEqual(cs.data.splash_ads, []);
  assert.equal(cs.data.doc_list_ad, undefined);
  assert.equal(cs.data.docs.length, 1);
  assert.equal(cs.data.docs[0].doc_id, "d1");

  // BeautyPlus
  const bp = JSON.parse(
    runJscScript("scripts/response/beautyplus-response.js", {
      $response: { body: JSON.stringify(fixtures.beautyplusJson) }
    }).result.body
  );
  assert.equal(bp.code, 0);
  assert.equal(bp.data.splash_ad, undefined);
  assert.equal(bp.data.floating_icon_ad, undefined);
  assert.deepEqual(bp.data.home_banners, []);
  assert.equal(bp.data.effects.length, 1);
  assert.equal(bp.data.effects[0].id, "eff_1");

  // Locket / RevenueCat
  const rcExec = runJscScript("scripts/response/revenuecat-response.js", {
    $request: { url: "https://api.revenuecat.com/v1/subscribers/user_locket_42" },
    $response: {
      headers: {
        "Content-Type": "application/json",
        "X-RevenueCat-ETag": '"rc_etag_999"',
        "X-Request-Id": "req_1"
      },
      body: JSON.stringify(fixtures.revenuecatJson)
    }
  });
  assert.equal(rcExec.result.headers["X-RevenueCat-ETag"], undefined);
  assert.equal(rcExec.result.headers["X-Request-Id"], "req_1");
  const rc = JSON.parse(rcExec.result.body);
  assert.equal(rc.ad_placements, undefined);
  assert.equal(rc.experiments, undefined);
  assert.equal(rc.subscriber.upsell_banners, undefined);
  const attrs = rc.subscriber.subscriber_attributes;
  assert.ok(attrs["$displayName"], "Must preserve non-tracking $displayName attribute");
  assert.equal(attrs["$idfa"], undefined);
  assert.equal(attrs["$idfv"], undefined);
  assert.equal(attrs["$appsflyerId"], undefined);
  assert.equal(attrs["$adjustId"], undefined);
  assert.equal(attrs["$facebookAnonId"], undefined);
  assert.equal(attrs["$mixpanelDistinctId"], undefined);
  assert.equal(attrs["ad_campaign_source"], undefined);
  assert.deepEqual(rc.subscriber.entitlements, {});
  assert.deepEqual(rc.subscriber.subscriptions, {});
});

test("Fault-Tolerance & Battery Optimization: Clean responses skip re-serialization and malformed/empty payloads safely call $done({})", () => {
  const allScripts = [
    "scripts/request/youtube-request.js",
    "scripts/request/spotify-request.js",
    "scripts/response/youtube-response.js",
    "scripts/response/spotify-response.js",
    "scripts/response/soundcloud-response.js",
    "scripts/response/alight-motion-response.js",
    "scripts/response/picsart-response.js",
    "scripts/response/wink-response.js",
    "scripts/response/truecaller-response.js",
    "scripts/response/kinemaster-response.js",
    "scripts/response/camscanner-response.js",
    "scripts/response/beautyplus-response.js",
    "scripts/response/revenuecat-response.js"
  ];

  const cleanJson = JSON.stringify({ status: "ok", user: { id: 1, name: "Clean" } });

  for (const script of allScripts) {
    // 1. Clean payload with no ads/tracking headers -> dirty-flag optimization returns {}
    const { result: cleanRes } = runJscScript(script, {
      $request: { url: "https://example.com/clean", headers: { Accept: "application/json" }, body: cleanJson },
      $response: { status: 200, headers: { "Content-Type": "application/json" }, body: cleanJson }
    });
    assert.deepEqual(cleanRes, {}, `${script} should return empty {} on already-clean payloads to save memory/battery`);

    // 2. Empty string body -> {}
    const { result: emptyRes } = runJscScript(script, {
      $request: { url: "https://example.com/empty", headers: {}, body: "" },
      $response: { status: 204, headers: {}, body: "" }
    });
    assert.deepEqual(emptyRes, {});

    // 3. Malformed / truncated JSON -> {} without throwing
    const { result: badJsonRes } = runJscScript(script, {
      $argument: "debug=true",
      $request: { url: "https://example.com/bad", headers: { "Content-Type": "application/json" }, body: "{truncated:" },
      $response: { status: 502, headers: { "Content-Type": "application/json" }, body: "{truncated:" }
    });
    assert.deepEqual(badJsonRes, {});

    // 4. Upstream HTML 502 error page -> {}
    const { result: htmlRes } = runJscScript(script, {
      $request: { url: "https://example.com/502", headers: {}, body: "<html>502 Bad Gateway</html>" },
      $response: { status: 502, headers: { "Content-Type": "text/html" }, body: "<html>502 Bad Gateway</html>" }
    });
    assert.deepEqual(htmlRes, {});

    // 5. Missing $request / $response globals -> {}
    const { result: missingGlobalsRes } = runJscScript(script, {});
    assert.deepEqual(missingGlobalsRes, {});

    // 6. Corrupted binary Uint8Array body -> {}
    const { result: badBinaryRes } = runJscScript(script, {
      $request: { url: "https://youtubei.googleapis.com/youtubei/v1/player", body: new Uint8Array([0xff, 0xff, 0xff]) },
      $response: { headers: { "Content-Type": "application/x-protobuf" }, body: new Uint8Array([0xff, 0xff, 0xff]) }
    });
    assert.deepEqual(badBinaryRes, {});
  }
});
