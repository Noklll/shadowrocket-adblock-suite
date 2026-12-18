# Shadowrocket AdBlock & API Filter Suite

Production-grade, modular **Shadowrocket (`.sgmodule`) + Ruleset (`.list`) + JavaScriptCore (JSC)** repository engineered for multi-layer mobile ad blocking, telemetry elimination, QUIC-to-HTTP/2 fallback control, and fault-tolerant API request/response sanitization on iOS—without breaking app functionality or draining battery.

---

## 1. Multi-Layer Architecture

| Layer | Shadowrocket Section | Engineering Purpose |
| :--- | :--- | :--- |
| **Layer 1** | `[Rule]` + `rules/adblock-mobile.list` | Blocks mobile ad SDKs (DoubleClick, Google AdServices/IMA, AppLovin, Unity Ads, IronSource, Pangle/ByteDance, Meta Audience Network, Mintegral, Vungle, AdsWizz) and app telemetry domains at the DNS/socket layer using `REJECT-NO-DROP` so SDKs receive immediate TCP RST / ICMP unreachable instead of spinning in battery-draining timeout retry loops. Deep-link (`branch.io`, `app.link`) and push (`onesignal.com`) hosts are intentionally preserved. |
| **Layer 2** | `[Rule]` (`AND` + `PROTOCOL,UDP`) | Rejects UDP/443 QUIC (`HTTP/3`) traffic across all 11 core MITM-inspected apps (`googlevideo.com`, `youtubei.googleapis.com`, `www`/`music`/`m`/`s.youtube.com`, `spotify.com`, `api-mobile.soundcloud.com`, `us-central1-alight-creative.cloudfunctions.net`, `api.picsart.com`, `api-sub.meitu.com`, `premium*.truecaller.com`, `api-account.kinemasters.com`, `intsig.net`, `api.mr.pixocial.com`, `newbeee-api.beautyplus.com`, `api.revenuecat.com`) so clients fall back cleanly to TCP/HTTP2. |
| **Layer 3** | `[URL Rewrite]` & `[Map Local]` | Short-circuits ad-serving and telemetry endpoints (`pagead`, `ptracking`, `api/stats/ads`, `qoe?adcontext=`, `initplayback` `&oad`, `/youtubei/v1/(player/)?ad_break`, `ctier=L` 302 redirects, splash/campaign endpoints) with instant `reject-200` or schema-valid `200` JSON mock payloads so media players and SDKs never stall. |
| **Layer 4** | `[Header Rewrite]` | Strips conditional cache headers (`If-None-Match`, `If-Modified-Since`, `X-RevenueCat-ETag`) natively in Shadowrocket's C++ HTTP engine so servers return fresh `200` bodies instead of `304 Not Modified`—eliminating redundant JS header-deletion scripts (`deleteHeader.js`). |
| **Layer 5** | `[Script]` (`scripts/request/` & `scripts/response/`) | Zero-dependency, fail-safe JSC scripts wrapped in `try/catch` with `$done({})` fallback and **dirty-flag optimization** (skipping `JSON.stringify` when payloads are already clean to save Network Extension RAM and battery). |

---

## 2. Repository Structure

```text
.
├── conf/
│   └── shadowrocket-base.conf              # Clean optional base .conf (MITM enabled, no CA secrets)
├── modules/
│   ├── all-in-one.sgmodule                 # Unified module covering all 11 core target apps
│   └── apps/
│       ├── youtube-adblock.sgmodule        # 1. YouTube & YouTube Music (googlevideo, youtubei, www/music/m/s.youtube)
│       ├── spotify-adblock.sgmodule        # 2. Spotify (spclient.wg.spotify.com, *spclient.spotify.com)
│       ├── soundcloud-adblock.sgmodule     # 3. SoundCloud (api-mobile.soundcloud.com)
│       ├── alight-motion.sgmodule          # 4. Alight Motion (us-central1-alight-creative.cloudfunctions.net)
│       ├── picsart.sgmodule                # 5. PicsArt (api.picsart.com)
│       ├── wink.sgmodule                   # 6. Wink (api-sub.meitu.com)
│       ├── truecaller.sgmodule             # 7. Truecaller (premium*.truecaller.com)
│       ├── kinemaster.sgmodule             # 8. KineMaster (api-account.kinemasters.com)
│       ├── camscanner.sgmodule             # 9. CamScanner (api.intsig.net, api-cs*.intsig.net)
│       ├── beautyplus.sgmodule             # 10. BeautyPlus (api.mr.pixocial.com, newbeee-api.beautyplus.com)
│       ├── locket-revenuecat.sgmodule      # 11. Locket / RevenueCat (api.revenuecat.com)
│       └── sub-store.sgmodule              # 12. Optional Add-on: Sub-Store (sub.store, isolated)
├── rules/
│   └── adblock-mobile.list                 # Standalone pure-domain mobile ad/tracker RULE-SET
├── scripts/
│   ├── request/
│   │   ├── youtube-request.js              # InnerTube ad-signal stripper & optional locale normalizer
│   │   └── spotify-request.js              # spclient conditional cache & ad-header cleaner
│   ├── response/
│   │   ├── youtube-response.js             # Dual-mode JSON + Protobuf wire-tag ad & UI declutter filter
│   │   ├── spotify-response.js             # HPTO, ad_slots, Pendragon & upsell sanitizer
│   │   ├── soundcloud-response.js          # Stream collection ad/promoted item & ad_calls filter
│   │   ├── alight-motion-response.js       # Cloud Functions JSON-RPC result ad/promo sanitizer
│   │   ├── picsart-response.js             # Native ad card, ad_config & marketing modal sanitizer
│   │   ├── wink-response.js                # Splash ad, popup_info & banner_list sanitizer
│   │   ├── truecaller-response.js          # After-call ad, interstitial & campaign sanitizer
│   │   ├── kinemaster-response.js          # Ad banner, promo popup & notice modal sanitizer
│   │   ├── camscanner-response.js          # Splash ad, doc_list_ad & cross-promo app sanitizer
│   │   ├── beautyplus-response.js          # Open-screen splash, floating icon ad & banner sanitizer
│   │   └── revenuecat-response.js          # Attribution ID ($idfa/$appsflyerId/$adjustId) & upsell scrubber
│   └── tools/
│       └── set-repo-url.js                 # CLI helper to rewrite raw hosting URLs across all modules
├── tests/
│   ├── fixtures/mock-payloads.js           # Realistic JSON & binary Protobuf test fixtures
│   ├── sgmodule-syntax.test.js             # Directive syntax, local file existence & CA leak checks
│   ├── regex-redos.test.js                 # URL match accuracy & 10k-char ReDoS stress benchmarks
│   └── scripts.test.js                     # VM-isolated JSC runtime unit tests
└── package.json
```

---

## 3. Importing into Shadowrocket (and Self-Hosting Forks)

### Quick Import URLs (`Noklll/shadowrocket-adblock-suite` — Branch `initial-suite`)
- **All-in-One Module (Recommended):**
  ```text
  https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/modules/all-in-one.sgmodule
  ```
- **Clean Base Configuration Template (Optional):**
  ```text
  https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/conf/shadowrocket-base.conf
  ```
- **Standalone Mobile Ad Ruleset (`RULE-SET`):**
  ```text
  https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/rules/adblock-mobile.list
  ```
- **Optional Sub-Store Add-on:**
  ```text
  https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/modules/apps/sub-store.sgmodule
  ```

### Step 1: Enable Safe HTTPS Decryption (MITM) on iOS
> **Security Rule:** Never import a module or `.conf` file containing hardcoded `ca-p12` or `ca-passphrase` credentials. Always generate your own private CA key locally on your iOS device so the private key never leaves your iPhone/iPad Keychain.

1. Open **Shadowrocket** -> **Config** tab -> tap **`ⓘ`** next to your active configuration.
2. Scroll down to **HTTPS Decryption**, toggle it **ON**, and enable **MitM over HTTP/2** (every `.sgmodule` in this suite also sets `[MITM] enable = true` and `h2 = true`).
3. Tap **Generate New CA Certificate** -> tap **Install Certificate** (Safari will prompt to download a `.mobileconfig` profile; tap **Allow**).
4. Open iOS **Settings** -> **General** -> **VPN & Device Management** -> tap the downloaded **Shadowrocket** profile -> tap **Install** and enter your device passcode.
5. Open iOS **Settings** -> **General** -> **About** -> scroll to the bottom -> **Certificate Trust Settings** -> toggle **Enable Full Trust for Root Certificates** **ON** for your Shadowrocket CA.
6. Return to Shadowrocket's **HTTPS Decryption** screen and confirm the certificate shows as **Trusted** (green checkmark), then tap **Save** (`✓`).

### Step 2: Import Modules & Toggle Apps
1. Ensure Shadowrocket **Home** -> **Global Routing** is set to **Config**.
2. Go to **Config** -> **Module** -> tap **`+`** (top right):
   - **Full Suite (Recommended):** Paste `https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/modules/all-in-one.sgmodule`.
   - **Selective Per-App Mode:** Instead of `all-in-one.sgmodule`, import only the individual `modules/apps/<app>.sgmodule` files you want (e.g., `https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/modules/apps/youtube-adblock.sgmodule`) and toggle them independently in the **Module** list.
   - **Optional Sub-Store:** Import `modules/apps/sub-store.sgmodule` only if you actively use `https://sub.store` / `https://sub.xream.eu.org` for subscription management.
3. *(Optional)* To use `rules/adblock-mobile.list` directly inside any custom `.conf` profile without modules (or import `conf/shadowrocket-base.conf` as a fresh base config):
   ```ini
   [Rule]
   RULE-SET,https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/rules/adblock-mobile.list,REJECT-NO-DROP
   ```

### Troubleshooting (`rule manager mitm disable` & `FINAL,DIRECT`)
If your Shadowrocket PacketTunnel log shows `rule manager mitm disable` or `FINAL,DIRECT` on API/telemetry hosts:
1. **Update & Re-compile Config:** In **Config -> Module**, swipe left on `all-in-one` and tap **Update**, then tap your active `.conf` file -> **Use Config** (`Compile`) so Shadowrocket refreshes remote rulesets/scripts and applies `[MITM] enable = true` + `h2 = true`.
2. **Verify Local CA Trust:** `rule manager mitm disable` also triggers if HTTPS Decryption lacks an installed/trusted local CA certificate under **iOS Settings -> General -> About -> Certificate Trust Settings**. Generating and trusting your CA once in Step 1 clears it permanently.
3. **Verify Global Routing:** Set **Home -> Global Routing** to **Config** (module `[Rule]` and `[URL Rewrite]` rules only run in `Config` routing mode).
4. **How `youtubei.googleapis.com` Appears in Logs:** Seeing `youtubei.googleapis.com` route via `DIRECT` or `PROXY` on TCP/443 is expected—routing rules decide *where* TCP connects, while `[MITM]` + `[Script]` / `[URL Rewrite]` / `[Map Local]` decrypt and filter the HTTPS payloads *inside* that connection. Pure telemetry domains such as `app-analytics-services.com` and `app-measurement.com` match `[Rule]` `REJECT-NO-DROP` before ever reaching `FINAL,DIRECT`.

### Optional: Self-Hosting a Fork
If you fork this repository under another GitHub account or mirror it on jsDelivr, rewrite all raw script/ruleset URLs across every `.sgmodule` file in one command:
```bash
npm run set-repo -- https://raw.githubusercontent.com/<YOUR_GITHUB_USER>/<YOUR_REPO>/<BRANCH>
```

---

## 4. Script Arguments & Customization

All hardcoded `"vi"` (Vietnamese) locale settings from baseline configs have been removed. You can customize script behavior via the `argument="..."` field inside `[Script]`:

### YouTube & YouTube Music (`youtube-request.js` / `youtube-response.js`)
| Parameter | Default | Description |
| :--- | :--- | :--- |
| `lang` | `en` | Target locale code when `forceLocale=true` (`auto` preserves client default). |
| `forceLocale` | `false` | When `false`, preserves your device's native YouTube UI language (`context.client.hl`). |
| `captionLang` | `en` | Preferred auto-translation language entry in `captionTracks` (`en`, `auto`, `off`). |
| `lyricLang` | `en` | Preferred lyric translation language (`en`). |
| `backgroundPlay` | `true` | Enables YouTube & YouTube Music background audio playback on `/player`, `/get_watch`, and `/account/get_setting`. |
| `enablePiP` | `true` | Enables iOS Picture-in-Picture (PiP) support on `playabilityStatus` and `/account/get_setting`. |
| `blockUpload` | `true` | Hides the bottom navigation `+` Upload/Creation pivot button (`FEuploads`). |
| `blockImmersive` | `true` | Hides Immersive/Samples navigation tabs (`FEimmersive`, `FEmusic_immersive`, `FEsamples`). |
| `blockShorts` | `false` | Set to `true` to hide the Shorts bottom tab (`FEshorts`) and Shorts feed shelves. |
| `protoWireFilter` | `true` | Enables bounds-checked wire-level stripping of Protobuf ad tags (`7`, `68`, `9->18`) on `/player` and `/get_watch`. |
| `debug` | `false` | Set to `true` to emit diagnostic log entries to Shadowrocket's script console. |

### Other App Scripts
- `spotify-request.js`: `lang=auto&debug=false`
- `spotify-response.js`: `lyricLang=en&blockPromos=true&debug=false`
- `soundcloud-response.js`: `blockUpsell=true&debug=false`
- `revenuecat-response.js`: `stripTrackingAttrs=true&stripPaywallUpsells=true&debug=false`
- `alight-motion`, `picsart`, `wink`, `truecaller`, `kinemaster`, `camscanner`, `beautyplus`: `blockPromos=true&debug=false`

---

## 5. Protobuf vs. JSON Notes

- **YouTube & YouTube Music (`youtubei.googleapis.com`, `www.youtube.com`, `music.youtube.com`):** Handled in dual-mode (`requires-body=1,max-size=-1,binary-body-mode=1`) across `player`, `get_watch`, `account/get_setting`, `browse`, `next`, `search`, `guide`, `reel/reel_watch_sequence`, and `(player/)?ad_break`. On binary Protobuf responses, `youtube-response.js` uses a bounds-checked 53-bit wire codec to strip ad placements (`7`, `68`) and ad-tracking beacons (`9->18`), enable `playabilityStatus` background playback (`4=1`, `11->64657230->1=1`) and PiP (`21->151635310->{1:1, 8:1}`) on both `/player` and `/get_watch`, unlock background & PiP settings on `/account/get_setting`, and filter upgrade/upload/samples tabs on `/guide`. Opaque nested binary `ElementRenderer` frames safely pass through via `$done({})`.
- **Spotify (`spclient.wg.spotify.com`):** JSON endpoints (`home-dac-viewservice`, `dac-api`, `partner`) are sanitized in JS while `ad-logic`, `ads/v*/ads`, and `pendragon` are intercepted at Layer 3. Binary `UcsResponseWrapper` protobuf responses safely pass through untouched.

---

## 6. Verification & Unit Testing

Run the zero-dependency Node.js verification suite (requires Node.js 18+):

```bash
npm test
```

The test suite verifies:
1. Every `.sgmodule` directive (`[Rule]`, `[URL Rewrite]`, `[Header Rewrite]`, `[Map Local]`, `[Script]`, `[MITM]`) and `rules/adblock-mobile.list`.
2. Positive/negative URL matching accuracy and ReDoS resistance against 10,000-character adversarial inputs across all regexes.
3. Execution of all 13 JSC scripts inside an isolated `node:vm` sandbox across valid JSON, binary Protobuf `Uint8Array`, clean responses, empty bodies, HTML 502 error pages, and malformed inputs.
4. Zero `ca-p12`, `ca-passphrase`, or private key material anywhere in the repository.
