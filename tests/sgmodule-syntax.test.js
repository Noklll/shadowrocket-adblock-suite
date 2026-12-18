/**
 * @file sgmodule-syntax.test.js
 * @description Validates every `.sgmodule` file, `rules/adblock-mobile.list`, and repository
 *   security invariants (zero `ca-p12` / `ca-passphrase` leaks, Sub-Store isolation,
 *   local script-path existence, and valid Shadowrocket directive syntax).
 */

"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

const ROOT_DIR = path.resolve(__dirname, "..");
const REPO_URL_PREFIX = "https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/";

const ALLOWED_SECTIONS = new Set([
  "Rule",
  "URL Rewrite",
  "Header Rewrite",
  "Map Local",
  "Script",
  "MITM",
  "Host"
]);

const BUILTIN_POLICIES = new Set([
  "DIRECT",
  "PROXY",
  "REJECT",
  "REJECT-NO-DROP",
  "REJECT-DROP",
  "REJECT-200",
  "REJECT-DICT",
  "REJECT-ARRAY",
  "REJECT-IMG",
  "REJECT-TINYGIF",
  "REJECT-VIDEO"
]);

const VALID_URL_REWRITE_TYPES = new Set([
  "header",
  "302",
  "307",
  "reject",
  "reject-200",
  "reject-dict",
  "reject-array",
  "reject-img",
  "reject-tinygif"
]);

const VALID_HEADER_ACTIONS = new Set([
  "header-del",
  "header-add",
  "header-replace",
  "header-replace-regex"
]);

function getAllSgmoduleFiles() {
  const files = [path.join(ROOT_DIR, "modules", "all-in-one.sgmodule")];
  const appsDir = path.join(ROOT_DIR, "modules", "apps");
  for (const name of fs.readdirSync(appsDir).sort()) {
    if (name.endsWith(".sgmodule")) {
      files.push(path.join(appsDir, name));
    }
  }
  return files;
}

/**
 * Splits comma-separated `key=value` parameters on a `[Script]` line while respecting quotes.
 */
function splitCommaOutsideQuotes(str) {
  const parts = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === "," && !inQuotes) {
      parts.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (inQuotes) {
    throw new Error(`Unclosed double quote in script parameters: ${str}`);
  }
  if (current.trim()) parts.push(current.trim());
  return parts;
}

const PROJECT_DIRS = new Set(["conf", "modules", "rules", "scripts", "tests"]);

function collectAllRepoFiles(dir, acc = [], isRoot = true) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === ".git" || entry.name === "node_modules") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (isRoot && !PROJECT_DIRS.has(entry.name)) continue;
      collectAllRepoFiles(full, acc, false);
    } else {
      acc.push(full);
    }
  }
  return acc;
}

test("Security Invariant: Zero sensitive CA certificate data (ca-p12 / ca-passphrase) anywhere in repository", () => {
  const allFiles = collectAllRepoFiles(ROOT_DIR);
  assert.ok(allFiles.length >= 25, "Expected complete repository file tree");

  for (const file of allFiles) {
    const rel = path.relative(ROOT_DIR, file);
    assert.ok(!file.endsWith(".p12"), `Forbidden .p12 certificate file found: ${rel}`);

    // Skip test/README mentions where the forbidden terms are documented or asserted
    if (rel.startsWith("tests/") || rel === "README.md" || rel === ".gitignore") continue;

    const content = fs.readFileSync(file, "utf8");
    assert.ok(
      !/ca-p12|ca-passphrase|BEGIN PKCS12|BEGIN RSA PRIVATE KEY|BEGIN PRIVATE KEY/i.test(content),
      `Sensitive certificate directive or private key found in ${rel}`
    );
  }
});

test("Ruleset Validation: rules/adblock-mobile.list conforms to pure domain RULE-SET syntax", () => {
  const listPath = path.join(ROOT_DIR, "rules", "adblock-mobile.list");
  assert.ok(fs.existsSync(listPath), "rules/adblock-mobile.list must exist");

  const lines = fs.readFileSync(listPath, "utf8").split(/\r?\n/);
  let activeRules = 0;
  const seen = new Set();
  const seenValueTypes = new Map();

  lines.forEach((rawLine, idx) => {
    const lineNo = idx + 1;
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) return;

    const parts = line.split(",").map((s) => s.trim());
    assert.equal(
      parts.length,
      2,
      `Line ${lineNo} in adblock-mobile.list must have exactly 2 columns (TYPE,VALUE without policy): "${line}"`
    );

    const [type, value] = parts;
    assert.ok(
      ["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD"].includes(type),
      `Line ${lineNo}: Unsupported or DNS-leaking rule type "${type}" in adblock-mobile.list`
    );
    assert.ok(
      /^[a-zA-Z0-9._-]+$/.test(value) && value.length >= 4,
      `Line ${lineNo}: Invalid domain value "${value}"`
    );
    // Ensure we never block deep links, push notifications, or any functional API domain for the 11 target apps
    const protectedFunctionalHosts = [
      "branch.io",
      "app.link",
      "onesignal.com",
      "firebaseinstallations.googleapis.com",
      "fcmtoken.googleapis.com",
      "googlevideo.com",
      "youtubei.googleapis.com",
      "youtube.com",
      "spotify.com",
      "api-mobile.soundcloud.com",
      "api.revenuecat.com",
      "cloudfunctions.net",
      "api.picsart.com",
      "api-sub.meitu.com",
      "truecaller.com",
      "kinemasters.com",
      "intsig.net",
      "pixocial.com",
      "beautyplus.com"
    ];
    const lowerVal = value.toLowerCase();
    for (const protectedHost of protectedFunctionalHosts) {
      const blocksFunctional =
        (type === "DOMAIN" && lowerVal === protectedHost) ||
        (type === "DOMAIN-SUFFIX" && (protectedHost === lowerVal || protectedHost.endsWith(`.${lowerVal}`))) ||
        (type === "DOMAIN-KEYWORD" && protectedHost.includes(lowerVal));
      assert.ok(
        !blocksFunctional,
        `Line ${lineNo}: Rule "${line}" conflicts with functional host "${protectedHost}"`
      );
    }
    const dedupKey = `${type},${lowerVal}`;
    assert.ok(!seen.has(dedupKey), `Duplicate rule in adblock-mobile.list at line ${lineNo}: ${dedupKey}`);
    seen.add(dedupKey);

    if (type === "DOMAIN" || type === "DOMAIN-SUFFIX") {
      const prevType = seenValueTypes.get(lowerVal);
      assert.ok(
        !prevType || prevType === type,
        `Line ${lineNo}: Conflicting DOMAIN vs DOMAIN-SUFFIX for "${lowerVal}" in adblock-mobile.list`
      );
      seenValueTypes.set(lowerVal, type);
    }
    activeRules++;
  });

  assert.ok(activeRules >= 90, `Expected comprehensive adblock ruleset (>=90 entries), got ${activeRules}`);
  for (const requiredTelemetry of [
    "DOMAIN-SUFFIX,app-analytics-services.com",
    "DOMAIN-SUFFIX,app-analytics-services-att.com",
    "DOMAIN-SUFFIX,app-measurement.com",
    "DOMAIN-SUFFIX,moloco.com",
    "DOMAIN-SUFFIX,adsmoloco.com",
    "DOMAIN-SUFFIX,moengage.com",
    "DOMAIN,analytics.locketcamera.com",
    "DOMAIN,events-api.soundcloud.com"
  ]) {
    assert.ok(seen.has(requiredTelemetry), `adblock-mobile.list must include ${requiredTelemetry}`);
  }
});

function wildcardToRegex(pattern) {
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

function splitTopLevelCommas(str) {
  const items = [];
  let current = "";
  let depth = 0;
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === "(") depth++;
    else if (ch === ")" && depth > 0) depth--;
    if (ch === "," && depth === 0) {
      items.push(current.trim());
      current = "";
    } else {
      current += ch;
    }
  }
  if (current.trim()) items.push(current.trim());
  return items;
}

function domainSubRuleMatches(subExpr, host) {
  const commaIdx = subExpr.indexOf(",");
  if (commaIdx < 0) return false;
  const rType = subExpr.slice(0, commaIdx).trim();
  const rVal = subExpr.slice(commaIdx + 1).trim().toLowerCase();
  const h = host.toLowerCase();
  if (rType === "DOMAIN") return h === rVal;
  if (rType === "DOMAIN-SUFFIX") return h === rVal || h.endsWith(`.${rVal}`);
  if (rType === "DOMAIN-KEYWORD") return h.includes(rVal);
  return false;
}

function extractQuicUdpMatchers(content) {
  const matchers = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    const m = line.match(/^AND,\((.+)\),REJECT(?:-NO-DROP|-DROP)?$/);
    if (!m) continue;
    const clauses = splitTopLevelCommas(m[1]).map((c) => c.replace(/^\((.+)\)$/, "$1").trim());
    const hasUdp = clauses.some((c) => /^PROTOCOL,\s*UDP$/i.test(c));
    if (!hasUdp) continue;
    const domainClauses = clauses.filter((c) => !/^PROTOCOL,/i.test(c));
    if (domainClauses.length === 0) continue;
    matchers.push((host) => domainClauses.every((dc) => domainSubRuleMatches(dc, host)));
  }
  return matchers;
}

test("SGModule Validation: All .sgmodule files strictly obey Shadowrocket directive grammar", () => {
  const moduleFiles = getAllSgmoduleFiles();
  assert.equal(moduleFiles.length, 13, "Expected all-in-one.sgmodule + 12 per-app modules");

  for (const modPath of moduleFiles) {
    const rel = path.relative(ROOT_DIR, modPath);
    const content = fs.readFileSync(modPath, "utf8");
    const lines = content.split(/\r?\n/);

    assert.match(content, /^#!name=.+/m, `${rel} missing #!name metadata`);
    assert.match(content, /^#!desc=.+/m, `${rel} missing #!desc metadata`);
    assert.match(content, /^#!system=ios$/m, `${rel} missing #!system=ios metadata`);

    let currentSection = null;
    let hasMitm = false;
    let mitmEnableTrue = false;
    let mitmH2True = false;
    const mitmHosts = [];
    const seenRuleKeys = new Set();
    const seenRuleValueTypes = new Map();

    lines.forEach((rawLine, idx) => {
      const lineNo = idx + 1;
      const line = rawLine.trim();
      if (!line || line.startsWith("#")) return;

      const sectionMatch = line.match(/^\[([^\]]+)\]$/);
      if (sectionMatch) {
        currentSection = sectionMatch[1];
        assert.ok(
          ALLOWED_SECTIONS.has(currentSection),
          `${rel}:${lineNo} uses invalid or non-standard section [${currentSection}]`
        );
        if (currentSection === "MITM") hasMitm = true;
        return;
      }

      assert.ok(currentSection, `${rel}:${lineNo} has directive outside any [Section]: "${line}"`);

      if (currentSection === "Rule") {
        if (line.startsWith("AND,")) {
          const andMatch = line.match(/^AND,\(\((.+)\)\),([A-Z0-9-]+)$/);
          assert.ok(andMatch, `${rel}:${lineNo} malformed AND logical rule: "${line}"`);
          const policy = andMatch[2];
          assert.ok(BUILTIN_POLICIES.has(policy), `${rel}:${lineNo} unknown policy "${policy}"`);
        } else {
          const parts = line.split(",").map((p) => p.trim());
          assert.equal(parts.length, 3, `${rel}:${lineNo} expected 3-column [Rule]: "${line}"`);
          const [rType, rVal, rPolicy] = parts;
          assert.ok(
            ["DOMAIN", "DOMAIN-SUFFIX", "DOMAIN-KEYWORD", "RULE-SET"].includes(rType),
            `${rel}:${lineNo} unexpected rule type "${rType}"`
          );
          assert.ok(BUILTIN_POLICIES.has(rPolicy), `${rel}:${lineNo} unknown policy "${rPolicy}"`);

          const lowerVal = rVal.toLowerCase();
          const dedupKey = `${rType},${lowerVal},${rPolicy}`;
          assert.ok(!seenRuleKeys.has(dedupKey), `${rel}:${lineNo} duplicate [Rule] entry: ${line}`);
          seenRuleKeys.add(dedupKey);

          if (rType === "DOMAIN" || rType === "DOMAIN-SUFFIX") {
            const prevType = seenRuleValueTypes.get(lowerVal);
            assert.ok(
              !prevType || prevType === rType,
              `${rel}:${lineNo} conflicting DOMAIN vs DOMAIN-SUFFIX rule for "${lowerVal}"`
            );
            seenRuleValueTypes.set(lowerVal, rType);
          }

          if (rType === "RULE-SET" && rVal.startsWith(REPO_URL_PREFIX)) {
            const localRulePath = path.join(ROOT_DIR, rVal.slice(REPO_URL_PREFIX.length));
            assert.ok(fs.existsSync(localRulePath), `${rel}:${lineNo} missing local RULE-SET file: ${localRulePath}`);
          }
        }
      } else if (currentSection === "Header Rewrite") {
        const tokens = line.split(/\s+/);
        let cursor = 0;
        if (tokens[0] === "http-request" || tokens[0] === "http-response") {
          cursor = 1;
        }
        const pattern = tokens[cursor];
        const action = tokens[cursor + 1];
        const field = tokens[cursor + 2];
        assert.ok(pattern && action && field, `${rel}:${lineNo} incomplete [Header Rewrite]: "${line}"`);
        assert.doesNotThrow(() => new RegExp(pattern), `${rel}:${lineNo} invalid regex in [Header Rewrite]: ${pattern}`);
        assert.ok(VALID_HEADER_ACTIONS.has(action), `${rel}:${lineNo} invalid header action "${action}"`);
        if (action === "header-del") {
          assert.equal(tokens.length, cursor + 3, `${rel}:${lineNo} header-del takes no value argument`);
        }
      } else if (currentSection === "URL Rewrite") {
        const tokens = line.split(/\s+/);
        assert.equal(tokens.length, 3, `${rel}:${lineNo} [URL Rewrite] must have 3 space-separated tokens: "${line}"`);
        const [pattern, replacement, rwType] = tokens;
        assert.doesNotThrow(() => new RegExp(pattern), `${rel}:${lineNo} invalid regex in [URL Rewrite]: ${pattern}`);
        assert.ok(replacement.length > 0, `${rel}:${lineNo} empty replacement in [URL Rewrite]`);
        assert.ok(VALID_URL_REWRITE_TYPES.has(rwType), `${rel}:${lineNo} invalid URL Rewrite type "${rwType}"`);
      } else if (currentSection === "Map Local") {
        const tokens = line.split(/\s+/);
        assert.ok(tokens.length >= 3, `${rel}:${lineNo} incomplete [Map Local]: "${line}"`);
        const pattern = tokens[0];
        assert.doesNotThrow(() => new RegExp(pattern), `${rel}:${lineNo} invalid regex in [Map Local]: ${pattern}`);

        const kvMap = {};
        for (let i = 1; i < tokens.length; i++) {
          const eq = tokens[i].indexOf("=");
          assert.ok(eq > 0, `${rel}:${lineNo} invalid Map Local token "${tokens[i]}"`);
          const k = tokens[i].slice(0, eq);
          const v = tokens[i].slice(eq + 1);
          assert.ok(!v.includes('\\"'), `${rel}:${lineNo} Map Local must not contain inner escaped quotes: ${v}`);
          kvMap[k] = v.replace(/^"|"$/g, "");
        }

        assert.ok(
          ["text", "base64", "tiny-gif", "file"].includes(kvMap["data-type"]),
          `${rel}:${lineNo} invalid data-type "${kvMap["data-type"]}"`
        );
        if (kvMap["status-code"]) {
          const code = Number(kvMap["status-code"]);
          assert.ok(code >= 200 && code <= 999, `${rel}:${lineNo} invalid status-code ${code}`);
        }
        if ((kvMap.header || "").toLowerCase().includes("application/json")) {
          const rawJson =
            kvMap["data-type"] === "base64"
              ? Buffer.from(kvMap.data, "base64").toString("utf8")
              : kvMap.data;
          assert.doesNotThrow(
            () => JSON.parse(rawJson),
            `${rel}:${lineNo} Map Local JSON payload does not decode to valid JSON: ${rawJson}`
          );
        }
      } else if (currentSection === "Script") {
        const eqIdx = line.indexOf("=");
        assert.ok(eqIdx > 0, `${rel}:${lineNo} invalid [Script] declaration: "${line}"`);
        const scriptName = line.slice(0, eqIdx).trim();
        const rhs = line.slice(eqIdx + 1).trim();
        assert.ok(scriptName.length > 0, `${rel}:${lineNo} empty script name`);

        const paramTokens = splitCommaOutsideQuotes(rhs);
        const params = {};
        for (const pt of paramTokens) {
          const pEq = pt.indexOf("=");
          assert.ok(
            pEq > 0,
            `${rel}:${lineNo} malformed script parameter "${pt}" (check for unquoted comma in pattern=!)`
          );
          const pk = pt.slice(0, pEq).trim();
          const pv = pt.slice(pEq + 1).trim();
          params[pk] = pv;
        }

        assert.ok(
          ["http-request", "http-response", "cron"].includes(params.type),
          `${rel}:${lineNo} invalid script type "${params.type}"`
        );
        assert.ok(params["script-path"], `${rel}:${lineNo} missing script-path`);

        if (params.type === "http-request" || params.type === "http-response") {
          assert.ok(params.pattern, `${rel}:${lineNo} missing pattern for ${scriptName}`);
          assert.doesNotThrow(
            () => new RegExp(params.pattern),
            `${rel}:${lineNo} invalid regex pattern in [Script]: ${params.pattern}`
          );
        }

        if (params["script-path"].startsWith(REPO_URL_PREFIX)) {
          const localScript = path.join(ROOT_DIR, params["script-path"].slice(REPO_URL_PREFIX.length));
          assert.ok(
            fs.existsSync(localScript),
            `${rel}:${lineNo} referenced local script does not exist: ${localScript}`
          );
        }

        if (params.argument) {
          assert.ok(
            !/\b(?:hl|lang|lyricLang|captionLang)=vi\b/i.test(params.argument),
            `${rel}:${lineNo} hardcoded Vietnamese locale ("vi") found in argument=${params.argument}`
          );
        }
      } else if (currentSection === "MITM") {
        if (/^enable\s*=/.test(line)) {
          assert.match(line, /^enable\s*=\s*true$/i, `${rel}:${lineNo} [MITM] enable must be true`);
          mitmEnableTrue = true;
        } else if (/^h2\s*=/.test(line)) {
          assert.match(line, /^h2\s*=\s*true$/i, `${rel}:${lineNo} [MITM] h2 must be true`);
          mitmH2True = true;
        } else {
          assert.match(
            line,
            /^hostname\s*=\s*%APPEND%,\s+.+$/,
            `${rel}:${lineNo} [MITM] must use "hostname = %APPEND%, <hosts>"`
          );
          const hosts = line
            .replace(/^hostname\s*=\s*%APPEND%,\s+/, "")
            .split(",")
            .map((h) => h.trim())
            .filter(Boolean);
          assert.ok(hosts.length > 0, `${rel}:${lineNo} empty MITM hostname list`);
          assert.ok(!hosts.includes("*"), `${rel}:${lineNo} global wildcard "*" MITM is prohibited`);
          assert.ok(
            !hosts.some((h) => /redirector/i.test(h)),
            `${rel}:${lineNo} [MITM] decrypted hostname list must not include -redirector*.googlevideo.com`
          );
          mitmHosts.push(...hosts);
        }
      }
    });

    assert.ok(!content.includes("YOUR_USERNAME"), `${rel} must not contain unresolved YOUR_USERNAME placeholders`);
    assert.ok(
      !/raw\.githubusercontent\.com\/Noklll\/shadowrocket-adblock-suite\/main\//.test(content),
      `${rel} must not contain stale /main/ raw URLs; expected /initial-suite/`
    );
    assert.ok(!/\bmitm\s*=\s*false\b/i.test(content), `${rel} must not contain conflicting mitm = false`);
    for (const rawMatch of content.matchAll(/https:\/\/raw\.githubusercontent\.com\/Noklll\/shadowrocket-adblock-suite\/([^\s,"']+)/g)) {
      const urlRest = rawMatch[1];
      assert.ok(
        urlRest.startsWith("initial-suite/"),
        `${rel} raw URL must target initial-suite branch: ${rawMatch[0]}`
      );
      const localTarget = path.join(ROOT_DIR, urlRest.slice("initial-suite/".length));
      assert.ok(fs.existsSync(localTarget), `${rel} references missing file in repo tree: ${urlRest}`);
    }
    assert.ok(hasMitm, `${rel} must define a scoped [MITM] section`);
    assert.ok(mitmEnableTrue, `${rel} [MITM] must set enable = true`);
    assert.ok(mitmH2True, `${rel} [MITM] must set h2 = true`);
    assert.ok(mitmHosts.length > 0, `${rel} [MITM] must define hostname = %APPEND%, ...`);
  }
});

test("MITM, Telemetry Rejection & QUIC UDP Fallback Parity Across All 11 Apps & Base Config", () => {
  const allInOnePath = path.join(ROOT_DIR, "modules", "all-in-one.sgmodule");
  const allInOneContent = fs.readFileSync(allInOnePath, "utf8");
  const allInOneMitmLine = allInOneContent.split(/\r?\n/).find((l) => /^hostname\s*=/.test(l.trim()));
  assert.ok(allInOneMitmLine, "all-in-one.sgmodule missing [MITM] hostname line");
  const allInOneMitmRegexes = allInOneMitmLine
    .replace(/^hostname\s*=\s*%APPEND%,\s+/, "")
    .split(",")
    .map((h) => h.trim())
    .filter(Boolean)
    .map(wildcardToRegex);
  const allInOneUdpMatchers = extractQuicUdpMatchers(allInOneContent);

  const appHostsMap = [
    { appModule: "youtube-adblock.sgmodule", host: "rr1---sn-a5mekn6z.googlevideo.com" },
    { appModule: "youtube-adblock.sgmodule", host: "youtubei.googleapis.com" },
    { appModule: "youtube-adblock.sgmodule", host: "www.youtube.com" },
    { appModule: "youtube-adblock.sgmodule", host: "music.youtube.com" },
    { appModule: "youtube-adblock.sgmodule", host: "m.youtube.com" },
    { appModule: "youtube-adblock.sgmodule", host: "s.youtube.com" },
    { appModule: "spotify-adblock.sgmodule", host: "spclient.wg.spotify.com" },
    { appModule: "spotify-adblock.sgmodule", host: "spclient.spotify.com" },
    { appModule: "spotify-adblock.sgmodule", host: "gae2-spclient.spotify.com" },
    { appModule: "spotify-adblock.sgmodule", host: "ap-gae2.spclient.spotify.com" },
    { appModule: "soundcloud-adblock.sgmodule", host: "api-mobile.soundcloud.com" },
    { appModule: "alight-motion.sgmodule", host: "us-central1-alight-creative.cloudfunctions.net" },
    { appModule: "picsart.sgmodule", host: "api.picsart.com" },
    { appModule: "wink.sgmodule", host: "api-sub.meitu.com" },
    { appModule: "truecaller.sgmodule", host: "premium.truecaller.com" },
    { appModule: "truecaller.sgmodule", host: "premium-noneu.truecaller.com" },
    { appModule: "kinemaster.sgmodule", host: "api-account.kinemasters.com" },
    { appModule: "camscanner.sgmodule", host: "api.intsig.net" },
    { appModule: "camscanner.sgmodule", host: "api-cs02.intsig.net" },
    { appModule: "beautyplus.sgmodule", host: "api.mr.pixocial.com" },
    { appModule: "beautyplus.sgmodule", host: "newbeee-api.beautyplus.com" },
    { appModule: "locket-revenuecat.sgmodule", host: "api.revenuecat.com" }
  ];

  const appCache = new Map();
  for (const { appModule, host } of appHostsMap) {
    assert.ok(
      allInOneMitmRegexes.some((re) => re.test(host)),
      `all-in-one.sgmodule [MITM] failed to cover ${host}`
    );
    assert.ok(
      allInOneUdpMatchers.some((fn) => fn(host)),
      `all-in-one.sgmodule [Rule] missing QUIC PROTOCOL,UDP reject for ${host}`
    );

    if (!appCache.has(appModule)) {
      const appContent = fs.readFileSync(path.join(ROOT_DIR, "modules", "apps", appModule), "utf8");
      const mitmLine = appContent.split(/\r?\n/).find((l) => /^hostname\s*=/.test(l.trim()));
      assert.ok(mitmLine, `${appModule} missing [MITM] hostname line`);
      const mitmRegexes = mitmLine
        .replace(/^hostname\s*=\s*%APPEND%,\s+/, "")
        .split(",")
        .map((h) => h.trim())
        .filter(Boolean)
        .map(wildcardToRegex);
      const udpMatchers = extractQuicUdpMatchers(appContent);
      appCache.set(appModule, { content: appContent, mitmRegexes, udpMatchers });
    }

    const parsedApp = appCache.get(appModule);
    assert.ok(
      parsedApp.mitmRegexes.some((re) => re.test(host)),
      `${appModule} [MITM] failed to cover ${host}`
    );
    assert.ok(
      parsedApp.udpMatchers.some((fn) => fn(host)),
      `${appModule} [Rule] missing QUIC PROTOCOL,UDP reject for ${host}`
    );
  }

  // Verify Firebase / Google telemetry domains are rejected in all-in-one, all 11 core modules, and base conf
  const requiredTelemetryHosts = [
    "DOMAIN-SUFFIX,app-analytics-services.com,REJECT-NO-DROP",
    "DOMAIN-SUFFIX,app-analytics-services-att.com,REJECT-NO-DROP",
    "DOMAIN-SUFFIX,app-measurement.com,REJECT-NO-DROP"
  ];
  for (const ruleLine of requiredTelemetryHosts) {
    assert.ok(allInOneContent.includes(ruleLine), `all-in-one.sgmodule missing telemetry rule: ${ruleLine}`);
    for (const [appName, parsed] of appCache.entries()) {
      assert.ok(parsed.content.includes(ruleLine), `${appName} missing telemetry rule: ${ruleLine}`);
    }
  }

  // Validate clean conf/shadowrocket-base.conf template
  const baseConfPath = path.join(ROOT_DIR, "conf", "shadowrocket-base.conf");
  assert.ok(fs.existsSync(baseConfPath), "conf/shadowrocket-base.conf must exist");
  const baseConf = fs.readFileSync(baseConfPath, "utf8");
  assert.match(baseConf, /^\[General\]$/m);
  assert.match(baseConf, /^\[Rule\]$/m);
  assert.match(baseConf, /^\[MITM\]$/m);
  assert.match(baseConf, /^enable\s*=\s*true$/m);
  assert.match(baseConf, /^h2\s*=\s*true$/m);
  assert.ok(!/\bmitm\s*=\s*false\b/i.test(baseConf));
  assert.ok(!/\benable\s*=\s*false\b/i.test(baseConf));

  const baseRuleLines = [];
  let inBaseRuleSection = false;
  for (const rawLine of baseConf.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^\[.+\]$/.test(trimmed)) {
      inBaseRuleSection = trimmed === "[Rule]";
      continue;
    }
    if (inBaseRuleSection) baseRuleLines.push(trimmed);
  }
  const finalIdx = baseRuleLines.indexOf("FINAL,DIRECT");
  assert.ok(finalIdx > 0 && finalIdx === baseRuleLines.length - 1, "shadowrocket-base.conf must define FINAL,DIRECT as the last [Rule]");
  for (const expectedRule of [
    "RULE-SET,https://raw.githubusercontent.com/Noklll/shadowrocket-adblock-suite/initial-suite/rules/adblock-mobile.list,REJECT-NO-DROP",
    ...requiredTelemetryHosts
  ]) {
    const ruleIdx = baseRuleLines.indexOf(expectedRule);
    assert.ok(ruleIdx >= 0 && ruleIdx < finalIdx, `shadowrocket-base.conf must place ${expectedRule} before FINAL,DIRECT`);
  }
  for (const rawMatch of baseConf.matchAll(/https:\/\/raw\.githubusercontent\.com\/Noklll\/shadowrocket-adblock-suite\/([^\s,"']+)/g)) {
    const urlRest = rawMatch[1];
    assert.ok(urlRest.startsWith("initial-suite/"), `shadowrocket-base.conf raw URL must target initial-suite: ${rawMatch[0]}`);
    const localTarget = path.join(ROOT_DIR, urlRest.slice("initial-suite/".length));
    assert.ok(fs.existsSync(localTarget), `shadowrocket-base.conf references missing file: ${urlRest}`);
  }
});

test("YouTube & YouTube Music Background Playback Configuration: Required endpoints, binary-body-mode, max-size=-1, QUIC UDP reject, and MITM", () => {
  const ytModules = [
    path.join(ROOT_DIR, "modules", "all-in-one.sgmodule"),
    path.join(ROOT_DIR, "modules", "apps", "youtube-adblock.sgmodule")
  ];

  for (const modPath of ytModules) {
    const rel = path.relative(ROOT_DIR, modPath);
    const content = fs.readFileSync(modPath, "utf8");
    assert.match(content, /^AND,\(\(DOMAIN,music\.youtube\.com\),\(PROTOCOL,UDP\)\),REJECT$/m, `${rel} missing music.youtube.com QUIC UDP reject`);
    assert.match(content, /^hostname\s*=\s*%APPEND%,.*\bmusic\.youtube\.com\b/m, `${rel} missing music.youtube.com in [MITM]`);
    assert.match(content, /^hostname\s*=\s*%APPEND%,.*\bm\.youtube\.com\b/m, `${rel} missing m.youtube.com in [MITM]`);

    const respLine = content.split(/\r?\n/).find((l) => l.startsWith("youtube-response = "));
    assert.ok(respLine, `${rel} missing youtube-response [Script] entry`);
    assert.match(respLine, /requires-body=1/, `${rel} youtube-response missing requires-body=1`);
    assert.match(respLine, /max-size=-1/, `${rel} youtube-response missing max-size=-1`);
    assert.match(respLine, /binary-body-mode=1/, `${rel} youtube-response missing binary-body-mode=1`);

    const patMatch = respLine.match(/,pattern=([^,]+),/);
    assert.ok(patMatch, `${rel} missing youtube-response pattern`);
    const re = new RegExp(patMatch[1]);
    const requiredEndpoints = [
      "https://youtubei.googleapis.com/youtubei/v1/get_watch?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/account/get_setting?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/player?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/browse?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/next?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/search?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/guide?prettyPrint=false",
      "https://youtubei.googleapis.com/youtubei/v1/reel/reel_watch_sequence?prettyPrint=false",
      "https://music.youtube.com/youtubei/v1/player?prettyPrint=false",
      "https://music.youtube.com/youtubei/v1/get_watch",
      "https://m.youtube.com/youtubei/v1/player",
      "https://www.youtube.com/youtubei/v1/player"
    ];
    for (const url of requiredEndpoints) {
      assert.ok(re.test(url), `${rel} youtube-response pattern failed to match required endpoint: ${url}`);
    }
  }
});

test("JavaScript Syntax Check: All JS files under scripts/ parse without syntax errors", () => {
  const jsFiles = collectAllRepoFiles(path.join(ROOT_DIR, "scripts"), [], false).filter((f) => f.endsWith(".js"));
  assert.ok(jsFiles.length >= 14, `Expected >=14 JS files under scripts/, found ${jsFiles.length}`);
  for (const file of jsFiles) {
    const code = fs.readFileSync(file, "utf8").replace(/^#!.*\n/, "");
    assert.doesNotThrow(() => new vm.Script(code, { filename: path.relative(ROOT_DIR, file) }));
  }
});

test("Modularity Invariant: Sub-Store is isolated in modules/apps/sub-store.sgmodule and excluded from all-in-one.sgmodule", () => {
  const allInOneRaw = fs.readFileSync(path.join(ROOT_DIR, "modules", "all-in-one.sgmodule"), "utf8");
  const allInOneDirectives = allInOneRaw
    .split(/\r?\n/)
    .filter((l) => !l.trim().startsWith("#"))
    .join("\n");
  const subStore = fs.readFileSync(path.join(ROOT_DIR, "modules", "apps", "sub-store.sgmodule"), "utf8");

  assert.ok(!/sub\.store|sub-store/i.test(allInOneDirectives), "all-in-one.sgmodule must not include Sub-Store");
  assert.match(subStore, /sub\.store/, "sub-store.sgmodule must configure sub.store");
  assert.ok(!/deleteHeader/i.test(allInOneDirectives), "all-in-one.sgmodule must not include redundant deleteHeader script");
});
