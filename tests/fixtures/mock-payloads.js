/**
 * @file mock-payloads.js
 * @description Realistic HTTP request/response fixtures for testing all 13 Shadowrocket JSC scripts.
 */

"use strict";

/**
 * Helper to encode a minimal valid Protobuf length-delimited field `(fieldNumber << 3) | 2`.
 */
function encodeVarint(num) {
  const bytes = [];
  let n = Math.floor(num);
  while (n >= 0x80) {
    bytes.push((n % 0x80) | 0x80);
    n = Math.floor(n / 0x80);
  }
  bytes.push(n & 0x7f);
  return new Uint8Array(bytes);
}

function encodeProtoVarintField(fieldNumber, value) {
  const tagVarint = encodeVarint(fieldNumber * 8 + 0);
  const valVarint = encodeVarint(value);
  return concatUint8Arrays([tagVarint, valVarint]);
}

function encodeProtoBytesField(fieldNumber, payloadBytes) {
  const tagVarint = encodeVarint(fieldNumber * 8 + 2);
  const lenVarint = encodeVarint(payloadBytes.length);
  return concatUint8Arrays([tagVarint, lenVarint, payloadBytes]);
}

function concatUint8Arrays(arrays) {
  let total = 0;
  for (const a of arrays) total += a.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

module.exports = {
  encodeProtoVarintField,
  encodeProtoBytesField,
  encodeVarint,
  concatUint8Arrays,

  youtubeRequestJson: {
    context: {
      client: {
        hl: "en",
        gl: "US",
        clientName: "IOS",
        clientVersion: "20.10.2",
        advertisingId: "00000000-1111-2222-3333-444444444444",
        adTrackingEnabled: true
      },
      adSignalsInfo: {
        params: [{ key: "bid", value: "123" }]
      }
    },
    videoId: "dQw4w9WgXcQ",
    adParams: "ad_tag_1"
  },

  youtubePlayerJson: {
    playabilityStatus: { status: "OK" },
    streamingData: {
      hlsManifestUrl: "https://manifest.googlevideo.com/api/manifest/hls_variant/id/abc"
    },
    adPlacements: [{ adPlacementRenderer: { config: {} } }],
    playerAds: [{ playerLegacyDesktopWatchAdsRenderer: {} }],
    adSlots: [{ adSlotRenderer: { slotId: "SLOT_1" } }],
    adBreakHeartbeatParams: "heartbeat_token",
    auxiliaryUi: {
      messageRenderers: {
        upsellDialogRenderer: { title: "Try YouTube Premium" },
        mealbarPromoRenderer: { messageTexts: ["Upgrade"] }
      }
    },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [{ baseUrl: "https://www.youtube.com/api/timedtext?lang=es", languageCode: "es" }],
        translationLanguages: [{ languageCode: "es", languageName: { simpleText: "Spanish" } }]
      }
    },
    videoDetails: {
      videoId: "dQw4w9WgXcQ",
      title: "Sample Video"
    }
  },

  youtubeGuideAndBrowseJson: {
    items: [
      {
        pivotBarRenderer: {
          items: [
            { pivotBarItemRenderer: { pivotIdentifier: "FEwhat_to_watch", title: "Home" } },
            { pivotBarItemRenderer: { pivotIdentifier: "FEshorts", title: "Shorts" } },
            { pivotBarIconOnlyItemRenderer: { pivotIdentifier: "FEuploads", navigationEndpoint: { creationEntryEndpoint: {} } } },
            { pivotBarItemRenderer: { pivotIdentifier: "FEimmersive", title: "Samples" } },
            { pivotBarItemRenderer: { pivotIdentifier: "FElibrary", title: "You" } }
          ]
        }
      }
    ],
    contents: {
      richGridRenderer: {
        contents: [
          { richItemRenderer: { content: { adSlotRenderer: { adId: "feed_ad_1" } } } },
          { richItemRenderer: { content: { videoRenderer: { videoId: "legit_video_1" } } } },
          { richSectionRenderer: { content: { reelShelfRenderer: { title: "Shorts" } } } },
          { elementRenderer: { newElement: { type: { componentType: "promoted_video_ad.eml" } } } }
        ]
      }
    }
  },

  spotifyHomeJson: {
    greeting: "Good evening",
    ads_enabled: true,
    hpto_enabled: true,
    hpto: { bannerUrl: "https://ads.spotify.com/takeover.jpg" },
    ad_slots: [{ slot_id: "home_above_fold" }],
    upsell: { title: "Get Premium" },
    sections: [
      { id: "recently-played", type: "shelf", items: [{ uri: "spotify:album:123" }] },
      { id: "home-hpto-ad", type: "hpto", is_sponsored: true, items: [] },
      { id: "promo-1", type: "premium_upsell", items: [] }
    ]
  },

  soundcloudStreamJson: {
    collection: [
      { kind: "track", id: 101, title: "Lo-Fi Beats", media: { transcodings: [{ url: "https://api-mobile.soundcloud.com/stream/101" }] } },
      { kind: "ad", id: 999, ad_data: { network: "adswizz" } },
      { kind: "track", id: 102, title: "Sponsored Song", is_promoted: true, promoted_by: "BrandX" },
      { kind: "upsell", id: 888, title: "Try SoundCloud Go+" }
    ],
    ad_calls: [{ url: "https://delivery.adswizz.com/ad" }],
    upsell_banners: [{ id: "go_plus" }],
    next_href: "https://api-mobile.soundcloud.com/stream?offset=10"
  },

  alightMotionJson: {
    result: {
      projectQuota: 50,
      showAds: true,
      telemetryEnabled: true,
      ads: [{ placement: "export_interstitial" }],
      rewardedAdPrompts: [{ id: "watermark_ad" }],
      promoBanners: [{ id: "holiday_sale" }],
      presetsEnabled: true
    }
  },

  picsartJson: {
    status: "success",
    ads_enabled: true,
    ad_config: { provider: "applovin" },
    popups: [{ id: "gold_upsell" }],
    response: [
      { id: "sticker_1", type: "sticker", url: "https://cdn.picsart.com/1.png" },
      { id: "ad_card_1", type: "native_ad", is_ad: true },
      { id: "upsell_1", type: "paywall_card" }
    ]
  },

  winkJson: {
    code: 0,
    data: {
      vip_features: ["hd_repair"],
      splash_ad: { ad_id: "splash_01", duration: 5 },
      popup_info: { dialog_id: "promo_99" },
      banner_list: [
        { id: "tool_1", type: "feature", title: "AI Repair" },
        { id: "ad_banner_1", type: "ad", is_ad: 1 }
      ]
    }
  },

  truecallerJson: {
    profile: { firstName: "Alex", spamProtectionEnabled: true },
    ads: [{ slot: "after_call" }],
    interstitials: [{ id: "int_1" }],
    campaigns: [{ id: "camp_1" }],
    adFreeUpsellBanners: [{ id: "upsell_tc" }]
  },

  kinemasterJson: {
    account_type: "standard",
    show_ads: true,
    assets_count: 42,
    ads: [{ unit: "home_top" }],
    promo_popups: [{ id: "new_year_promo" }],
    notice_modals: [{ id: "modal_1" }]
  },

  camscannerJson: {
    ret: 0,
    data: {
      sync_token: "tok_abc123",
      ad_switch: 1,
      splash_ads: [{ id: "cs_splash" }],
      doc_list_ad: { provider: "mintegral" },
      recommend_apps: [{ pkg: "com.other.app" }],
      docs: [
        { doc_id: "d1", title: "Invoice.pdf" },
        { doc_id: "ad_row", is_ad: 1 }
      ]
    }
  },

  beautyplusJson: {
    code: 0,
    data: {
      filters_version: "2026.12",
      splash_ad: { id: "bp_open_ad" },
      floating_icon_ad: { icon: "https://ad.pixocial.com/float.png" },
      home_banners: [{ id: "promo_bp" }],
      effects: [
        { id: "eff_1", name: "Natural Glow" },
        { id: "eff_ad", type: "ad", is_ad: true }
      ]
    }
  },

  revenuecatJson: {
    request_date: "2026-12-14T23:50:00Z",
    request_date_ms: 1797292200000,
    ad_placements: [{ id: "locket_paywall_ad" }],
    experiments: { exp_1: { variant: "b" } },
    subscriber: {
      original_app_user_id: "user_locket_42",
      entitlements: {},
      subscriptions: {},
      non_subscriptions: {},
      upsell_banners: [{ id: "gold_locket" }],
      subscriber_attributes: {
        "$displayName": { value: "Sam", updated_at_ms: 1797292000000 },
        "$idfa": { value: "AAAA-BBBB-CCCC", updated_at_ms: 1797292000000 },
        "$idfv": { value: "DDDD-EEEE-FFFF", updated_at_ms: 1797292000000 },
        "$appsflyerId": { value: "af_123", updated_at_ms: 1797292000000 },
        "$adjustId": { value: "adj_456", updated_at_ms: 1797292000000 },
        "$facebookAnonId": { value: "fb_789", updated_at_ms: 1797292000000 },
        "$mixpanelDistinctId": { value: "mp_000", updated_at_ms: 1797292000000 },
        "ad_campaign_source": { value: "tiktok_ads", updated_at_ms: 1797292000000 }
      }
    }
  }
};
