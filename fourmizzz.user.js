// ==UserScript==
// @name         Le Dôme De La Paix - Fourmizzz S5 (Ressources, Armee, Commerce & Alliance)
// @namespace    https://s5.fourmizzz.fr/
// @version      1.20.0
// @updateURL    https://raw.githubusercontent.com/LDDLP/applizze-script/main/fourmizzz.user.js
// @downloadURL  https://raw.githubusercontent.com/LDDLP/applizze-script/main/fourmizzz.user.js
// @description  Outils d'alliance centralisés sur S5 : chasses en tête du Dôme avec TDC + chassé, attaques compactes avec filtres et tri, TDC attaquant/cible en rouge/vert, règle 50%-300% / 20% max, ordres de convois (partage des ressources), fiche joueur dédiée, import auto construction/laboratoire et animations UI fluides.
// @match        *://s5.fourmizzz.fr/*
// @run-at       document-end
// @grant        GM_xmlhttpRequest
// @grant        GM_getValue
// @grant        GM_setValue
// @connect      applizze-worker.devreuxbenoit571.workers.dev
// @connect      raw.githubusercontent.com
// ==/UserScript==

(function () {
  "use strict";

  if (typeof window === "undefined" || !window.location) return;

  const HOST = window.location.hostname.toLowerCase();
  if (HOST !== "s5.fourmizzz.fr") return;

  // Version lue depuis l'en-tête du script installé (plus de constante à oublier de mettre à jour)
  const SCRIPT_VERSION = (() => {
    try {
      if (typeof GM_info !== "undefined" && GM_info && GM_info.script && GM_info.script.version) {
        return String(GM_info.script.version);
      }
    } catch (e) {}
    return "1.20.0";
  })();

  const PATH = window.location.pathname.toLowerCase();
  const HREF = window.location.href.toLowerCase();
  const SEARCH = window.location.search.toLowerCase();
  const IS_RESSOURCES = PATH.includes("ressources.php");
  const IS_ACQUERIR_TERRAIN = PATH.includes("acquerirterrain.php");
  const IS_HUNT_PAGE = IS_RESSOURCES || IS_ACQUERIR_TERRAIN;
  const IS_ARMEE = PATH.includes("armee.php");
  const IS_ENNEMIE = PATH.includes("ennemie.php");
  const IS_ATTACK_PAGE = IS_ARMEE || IS_ENNEMIE;
  const IS_COMMERCE = PATH.includes("commerce.php");
  const IS_CONSTRUCTION = PATH.includes("construction.php");
  const IS_LABORATOIRE = PATH.includes("laboratoire.php");
  const IS_REINE = PATH.includes("reine.php");
  const IS_FORUM = PATH.includes("alliance.php") && /(?:^|[?&])forum_menu(?:[=&]|$)/.test(SEARCH);

  const OWN_ALLIANCE_TAG = "LDDLP";

  const SHORTCUT_LINKS = {
    discordUrl: "https://discord.gg/PSYDTDbUd",
    siteUrl: "https://applizzz.pages.dev/",
    membersUrl: "https://s5.fourmizzz.fr/alliance.php?Membres",
    scriptUpdateUrl: "https://raw.githubusercontent.com/LDDLP/applizze-script/main/fourmizzz.user.js"
  };

  const STORAGE_KEYS = {
    hunts: "fmz_local_hunts_v1",
    huntHistory: "fmz_local_hunt_history_v1",
    allianceHistory: "fmz_alliance_history_v1",
    huntBenchmarks: "fmz_local_hunt_benchmarks_v1",
    attacks: "fmz_local_attacks_v1",
    movements: "fmz_local_movements_v1",
    convoyOrders: "fmz_local_convoy_orders_v1",
    pendingOrderOps: "fmz_pending_order_ops_v1",
    convoyLog: "fmz_local_convoy_log_v1",
    pendingCommerceFill: "fmz_pending_commerce_fill_v1",
    pendingConvoyMatch: "fmz_pending_convoy_match_v1",
    membersAuth: "fmz_members_auth_v1",
    launchedAttacks: "fmz_launched_attacks_v1",
    devUser: "fmz_local_dev_user_v1",
    allianceTdc: "fmz_alliance_tdc_v1",
    allianceStats: "fmz_alliance_stats_v1",
    playerProfiles: "fmz_player_profiles_v1",
    authToken: "fmz_local_auth_token_v1",
    workerPass: "fmz_local_worker_pass_v1",
    bubbleOpen: "fmz_global_bubble_open_v1",
    convoyBubbleOpen: "fmz_convoy_bubble_open_v1",
    allianceBubbleOpen: "fmz_alliance_bubble_open_v1",
    statsBubbleOpen: "fmz_stats_bubble_open_v1",
    playersBubbleOpen: "fmz_players_bubble_open_v1",
    enemiesBubbleOpen: "fmz_enemies_bubble_open_v1",
    bubbleSections: "fmz_global_bubble_sections_v1",
    remoteVersionCache: "fmz_remote_version_cache_v1"
  };

  const DEFAULT_DEV_USER = "DEADKAT";

  const WORKER_CONFIG = {
    enabled: true,
    endpoint: "https://applizze-worker.devreuxbenoit571.workers.dev",
    auth: {
      mode: "member",
      pseudo: "",
      password: "",
      autoRegister: false
    }
  };

  let promptedThisLoad = false;
  let authUi = { open: false, mode: "login", busy: false, error: "", info: "", pseudo: "", pass: "", pass2: "", code: "", showPass: false };
  let cachedWorkerToken = "";
  let loginPromise = null;
  let silentLogin404Count = 0;

  // Liste des joueurs de l'alliance, importée depuis l'API officielle de Fourmizzz via le Worker
  const ROSTER_STORAGE_KEY = "fmz_alliance_roster_v1";
  const ROSTER_REFRESH_MS = 60 * 60 * 1000;
  let rosterState = { players: [], codeRequired: false, fetchedAt: 0, loading: false, fromServer: false, error: "" };

  // Espacement minimal entre deux envois du même type (moins d'écritures côté Worker / KV).
  // Les données les plus changeantes (TDC, stats) ne partent qu'une fois toutes les 5 min ; le dernier état est toujours envoyé.
  const SEND_MIN_GAP_MS = { players: 5 * 60 * 1000, stats: 5 * 60 * 1000, hunts: 20000, attacks: 20000 };
  const pendingSends = {};
  const pendingTimers = {};

  const lastSentSig = {};
  const lastSentAt = {};
  const SENT_SIG_KEY = "fmz_sent_sig_v2";
  const SENT_SIG_TTL_MS = 2 * 3600 * 1000;

  // Les signatures survivent au rechargement de page (2 h max) : on ne renvoie pas au Worker
  // des données identiques à chaque changement de page.
  function loadSentSigs() {
    try {
      const raw = JSON.parse(localStorage.getItem(SENT_SIG_KEY) || "{}") || {};
      const now = Date.now();
      Object.keys(raw).forEach((k) => {
        const e = raw[k];
        if (e && typeof e.s === "string" && now - Number(e.at) < SENT_SIG_TTL_MS) {
          lastSentSig[k] = e.s;
          lastSentAt[k] = Number(e.at);
        }
      });
    } catch (e) {}
  }

  // Fusionne avec ce que d'autres onglets ont enregistré (la signature la plus récente gagne).
  // overwrite=true : on écrit uniquement la mémoire de cet onglet (réinitialisation volontaire).
  function saveSentSigs(overwrite = false) {
    try {
      const out = {};
      const now = Date.now();
      if (!overwrite) {
        try {
          const raw = JSON.parse(localStorage.getItem(SENT_SIG_KEY) || "{}") || {};
          Object.keys(raw).forEach((k) => {
            const e = raw[k];
            if (e && typeof e.s === "string" && now - Number(e.at) < SENT_SIG_TTL_MS) out[k] = e;
          });
        } catch (e) {}
      }
      Object.keys(lastSentSig).forEach((k) => {
        if (now - (lastSentAt[k] || 0) < SENT_SIG_TTL_MS && (!out[k] || (lastSentAt[k] || 0) >= Number(out[k].at || 0))) {
          out[k] = { s: lastSentSig[k], at: lastSentAt[k] };
        }
      });
      localStorage.setItem(SENT_SIG_KEY, JSON.stringify(out));
    } catch (e) {}
  }

  function clearSentSigs() {
    Object.keys(lastSentSig).forEach((k) => delete lastSentSig[k]);
    Object.keys(lastSentAt).forEach((k) => delete lastSentAt[k]);
    try {
      localStorage.removeItem(SENT_SIG_KEY);
    } catch (e) {}
  }

  // Signature d'un envoi : on ignore les horodatages volatils (le Worker les ignore aussi pour décider d'écrire).
  function payloadSig(payload) {
    const kind = payload && payload.kind;
    if (kind === "players" || kind === "stats") {
      return JSON.stringify(payload, (k, v) => (k === "updatedAt" ? undefined : v));
    }
    return JSON.stringify(payload);
  }

  // Purge unique des anciennes données (anciens pseudos) : à chaque changement de DATA_EPOCH,
  // les caches locaux sont effacés puis reconstruits depuis la page Membres.
  const DATA_EPOCH = "2026-11-30";
  try {
    if (localStorage.getItem("fmz_data_epoch") !== DATA_EPOCH) {
      [
        "fmz_members_auth_v1", "fmz_alliance_tdc_v1", "fmz_alliance_stats_v1", "fmz_player_profiles_v1",
        "fmz_alliance_roster_v1", "fmz_alliance_history_v1", "fmz_known_members_v1",
        "fmz_sent_sig_v2", "fmz_last_pull_v1", "fmz_members_fetch_at_v1"
      ].forEach((k) => localStorage.removeItem(k));
      localStorage.setItem("fmz_data_epoch", DATA_EPOCH);
    }
  } catch (e) {}

  loadSentSigs();
  let nextRetryAt = 0;
  const RETRY_DELAY_MS = 60 * 1000;
  let lastSyncUpdatedAt = 0;
  const PULL_STATE_KEY = "fmz_last_pull_v1";
  function loadPullState() {
    try {
      const v = JSON.parse(localStorage.getItem(PULL_STATE_KEY) || "null");
      if (v && Number(v.at) > 0) return { at: Number(v.at), updatedAt: Number(v.updatedAt) || 0 };
    } catch (e) {}
    return { at: 0, updatedAt: 0 };
  }
  function savePullState() {
    try { localStorage.setItem(PULL_STATE_KEY, JSON.stringify({ at: Date.now(), updatedAt: lastSyncUpdatedAt })); } catch (e) {}
  }
  function clearPullState() {
    try { localStorage.removeItem(PULL_STATE_KEY); } catch (e) {}
  }
  let syncStatus = { state: "idle", label: "Prêt", at: 0 };
  let allianceAttackFilter = "all";
  let allianceAttackSort = "time";
  let selectedPlayerKey = "";
  let selectedPlayerTab = "combats";
  // Page joueur : graphiques + alertes (données calculées par le Worker, mises en cache ici)
  let insightRange = "d1"; // "d1" = 24 h, "d7" = 7 jours
  let tdcMovesShowAll = false; // graphique « Mouvements de TDC » : toute la liste ou seulement les plus récents
  let playerInsightRev = 0;
  const playerInsightCache = {}; // clé joueur -> { at, loading, data, error }
  let allianceStatsPageOpen = false;
  let allianceStatsTab = "tdc";
  // Période affichée dans les Stats alliance (jours) et cache de l'historique TDC reçu du Worker
  let allianceStatsPeriod = 7;
  const tdcHistCache = {};
  let tdcHistRev = 0;
  let historyRev = 0;
  let buildingHubTab = "buildings";
  let updateAvailableInfo = { available: false, remoteVersion: "" };

  let lastLeftDockSig = "";
  let lastRootSig = "";
  let lastMembersTableSig = "";
  let lastMembersDataSig = "";
  let lastMembersImportAt = 0;
  let lastConstructionSig = "";
  let lastLaboSig = "";
  let lastReineSig = "";

  const prevPillCounts = { alliance: null, convoy: null, dome: null };

  const DEFAULT_PLAYERS = [
    { name: "peps", x: 80, y: 52, va: 0 },
    { name: "legrotteuh", x: 30, y: 43, va: 0 },
    { name: "Silas88", x: 2, y: 47, va: 0 },
    { name: "GrenouilleQc101", x: 95, y: 40, va: 0 },
    { name: "Scrimey", x: 0, y: 54, va: 0 },
    { name: "Mick", x: 2, y: 77, va: 0 },
    { name: "Belphegor", x: 48, y: 56, va: 0 },
    { name: "Disco", x: 17, y: 80, va: 0 },
    { name: "spartiate61", x: 95, y: 45, va: 0 },
    { name: "DEADKAT", x: 35, y: 81, va: 0 },
    { name: "Nyfarix", x: 77, y: 84, va: 0 },
    { name: "Atiraya", x: 68, y: 82, va: 0 },
    { name: "Arktik22", x: 68, y: 1, va: 0 },
    { name: "Ange", x: 25, y: 79, va: 0 },
    { name: "Soso", x: 92, y: 84, va: 0 },
    { name: "TryHard", x: 24, y: 85, va: 0 }
  ];

  const LDDLP_KEYS = new Set(DEFAULT_PLAYERS.map((p) => normalizePseudo(p.name)));

  // ---- Configuration partagée par le Worker : colonies (pourcentages) + coordonnées des joueurs ----
  // colonies = null : aucune modification faite par DEADKAT, on garde la liste par défaut du script.
  const ALLIANCE_CFG_KEY = "fmz_alliance_cfg_v1";
  const COORD_TRY_KEY = "fmz_coord_try_v1";
  const COORD_TRY_EVERY_MS = 6 * 60 * 60 * 1000;
  let allianceCfg = { colonies: null, coords: {}, shares: null, partners: null, enemies: [] };
  // Ennemis ajoutés à la main par DEADKAT : [{ name, x, y, addedAt, addedBy }]
  function sanitizeEnemies(raw) {
    const out = [];
    const seen = new Set();
    (Array.isArray(raw) ? raw : []).slice(0, 60).forEach((e) => {
      const name = String((e && e.name) || "").replace(/\([^)]*\)/g, " ").replace(/[<>"]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
      const key = normalizePseudo(name);
      const x = Number(e && e.x), y = Number(e && e.y);
      if (!key || seen.has(key) || !Number.isFinite(x) || !Number.isFinite(y)) return;
      seen.add(key);
      const tdc = Math.floor(Number(e.tdc) || 0);
      out.push({ name, x: Math.round(x), y: Math.round(y), addedAt: Number(e.addedAt) || 0, addedBy: String(e.addedBy || ""),
        ...(tdc > 0 ? { tdc, tdcAt: Number(e.tdcAt) || 0 } : {}) });
    });
    return out;
  }
  // Pourcentages de partage modifiables par DEADKAT :
  //   R = part d'une recrue (% de la moyenne),
  //   players = part fixée joueur par joueur { pseudo: fraction } (absent = calcul automatique).
  // Les anciens paliers S / XS / M / X / XL / XXL et les parts P / C / G par rang ne sont plus utilisés.
  function sanitizeShares(raw) {
    if (!raw || typeof raw !== "object") return null;
    const out = {};
    const num = (v, allowEq) => {
      if (v === null || v === undefined || v === "") return null;
      if (v === "=") return allowEq ? "=" : null; // "=" : joueur équilibré (ne livre ni ne reçoit)
      const n = Number(v);
      return Number.isFinite(n) && n >= 0 && n <= 3 ? n : null;
    };
    const r = num(raw.R);
    if (r !== null) out.R = r;
    if (raw.players && typeof raw.players === "object") {
      const pl = {};
      Object.keys(raw.players).slice(0, 200).forEach((k) => {
        const key = normalizePseudo(k);
        const v = num(raw.players[k], true);
        if (key && v !== null) pl[key] = v;
      });
      if (Object.keys(pl).length) out.players = pl;
    }
    return Object.keys(out).length ? out : null;
  }
  // Partenaires (Sage + bubu711) : Q = TDC leur appartenant (cm²), pct = part de la production du TDC pris qui leur revient
  // (0 à 1, 0,7 par défaut), split = répartition manuelle de cette part { pseudo: fraction } (absent = au prorata du TDC).
  // null = fonction désactivée : le calcul d'alliance reste celui d'avant.
  function sanitizePartners(raw) {
    if (!raw || typeof raw !== "object") return null;
    const Q = Math.floor(Number(raw.Q));
    if (!Number.isFinite(Q) || Q <= 0 || Q > 1e13) return null;
    let pct = raw.pct === null || raw.pct === undefined || raw.pct === "" ? 0.7 : Number(raw.pct);
    if (!Number.isFinite(pct) || pct < 0 || pct > 1) pct = 0.7;
    const out = { Q, pct: Math.round(pct * 10000) / 10000 };
    if (raw.split && typeof raw.split === "object") {
      const sp = {};
      Object.keys(raw.split).slice(0, 10).forEach((k) => {
        const key = normalizePseudo(k);
        const v = raw.split[k];
        if (!key || v === null || v === undefined || v === "") return;
        const n = Number(v);
        if (Number.isFinite(n) && n >= 0 && n <= 1) sp[key] = Math.round(n * 10000) / 10000;
      });
      if (Object.keys(sp).length) out.split = sp;
    }
    return out;
  }
  let coordImportBusy = false;
  let coordImportTimer = null;
  reloadAllianceCfgFromStorage(); // lecture initiale (la fonction est définie juste en dessous)

  // Relit la config alliance (ennemis, coordonnées, parts) depuis le stockage : au démarrage, et quand un autre onglet la modifie
  function reloadAllianceCfgFromStorage() {
    try {
      const rawCfg = JSON.parse(localStorage.getItem(ALLIANCE_CFG_KEY) || "null");
      if (rawCfg && typeof rawCfg === "object") {
        allianceCfg = {
          colonies: Array.isArray(rawCfg.colonies) ? rawCfg.colonies : null,
          coords: rawCfg.coords && typeof rawCfg.coords === "object" ? rawCfg.coords : {},
          shares: sanitizeShares(rawCfg.shares),
          partners: sanitizePartners(rawCfg.partners),
          enemies: sanitizeEnemies(rawCfg.enemies)
        };
      }
    } catch (e) {}
  }

  function applyRemoteAllianceCfg(data) {
    if (!data || typeof data !== "object") return false;
    if (!("colonies" in data) && !("coords" in data) && !("shares" in data) && !("partners" in data) && !("enemies" in data)) return false;
    const colonies = "colonies" in data ? (Array.isArray(data.colonies) ? data.colonies : null) : allianceCfg.colonies;
    const coords = "coords" in data ? (data.coords && typeof data.coords === "object" ? data.coords : {}) : allianceCfg.coords;
    const shares = "shares" in data ? sanitizeShares(data.shares) : allianceCfg.shares;
    const partners = "partners" in data ? sanitizePartners(data.partners) : (allianceCfg.partners || null);
    const enemies = "enemies" in data ? sanitizeEnemies(data.enemies) : (allianceCfg.enemies || []);
    if (JSON.stringify([colonies, coords, shares, partners, enemies]) === JSON.stringify([allianceCfg.colonies, allianceCfg.coords, allianceCfg.shares, allianceCfg.partners || null, allianceCfg.enemies])) return false;
    allianceCfg = { colonies, coords, shares, partners, enemies };
    try { localStorage.setItem(ALLIANCE_CFG_KEY, JSON.stringify(allianceCfg)); } catch (e) {}
    return true;
  }

  async function postAllianceConfig(body) {
    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    const token = baseUrl ? getStoredToken() : "";
    if (!token) return { ok: false, error: "Non connecté au Worker." };
    const res = await httpJsonRequest("POST", `${baseUrl}/api/config`, body, token);
    if (res && res.ok && res.data) applyRemoteAllianceCfg(Object.assign(
      { colonies: res.data.colonies, coords: res.data.coords },
      "shares" in res.data ? { shares: res.data.shares } : {},
      "partners" in res.data ? { partners: res.data.partners } : {},
      "enemies" in res.data ? { enemies: res.data.enemies } : {}
    ));
    return res;
  }

  // Import automatique : un joueur qui rejoint l'alliance n'a pas encore de coordonnées → on les lit sur sa page profil.
  function parseCoordsFromProfileHtml(html) {
    let text = "";
    try {
      const doc = new DOMParser().parseFromString(String(html || ""), "text/html");
      text = (doc.body && doc.body.textContent) || "";
    } catch (e) { text = String(html || ""); }
    text = text.replace(/[\u00a0\u202f]/g, " ").replace(/\s+/g, " ");
    const m = text.match(/(?:coordonn[ée]es?|position)\s*:?\s*\(?\s*x?\s*[:=]?\s*(\d{1,3})\s*(?:[;,\/]|y\s*[:=]?)\s*y?\s*[:=]?\s*(\d{1,3})/i);
    if (!m) return null;
    const x = parseInt(m[1], 10), y = parseInt(m[2], 10);
    return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
  }

  async function autoImportMissingCoords() {
    if (coordImportBusy || !WORKER_CONFIG.enabled) return;
    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (!baseUrl || !getStoredToken()) return;
    const auth = readMembersAuth();
    if (!auth) return;
    let tries = {};
    try { tries = JSON.parse(localStorage.getItem(COORD_TRY_KEY) || "{}") || {}; } catch (e) {}
    const now = Date.now();
    const todo = auth.names
      .filter((n) => !getPlayerCoordinates(n) && now - Number(tries[normalizePseudo(n)] || 0) > COORD_TRY_EVERY_MS)
      .slice(0, 3);
    if (!todo.length) return;
    coordImportBusy = true;
    try {
      const found = [];
      for (const name of todo) {
        tries[normalizePseudo(name)] = Date.now();
        try {
          const r = await fetch(`${window.location.origin}/Membre.php?Pseudo=${encodeURIComponent(name)}`, { credentials: "same-origin" });
          if (r.ok) {
            const c = parseCoordsFromProfileHtml(await r.text());
            if (c) found.push({ pseudo: name, x: c.x, y: c.y });
          }
        } catch (e) {}
      }
      try { localStorage.setItem(COORD_TRY_KEY, JSON.stringify(tries)); } catch (e) {}
      if (found.length) await postAllianceConfig({ op: "autoCoords", coords: found });
    } finally {
      coordImportBusy = false;
    }
  }

  function scheduleCoordImport() {
    if (coordImportTimer) return;
    coordImportTimer = setTimeout(() => {
      coordImportTimer = null;
      autoImportMissingCoords().catch(() => {});
    }, 4000);
  }
  try { localStorage.removeItem("fmz_known_members_v1"); } catch (e) {}

  // Liste officielle des membres = celle de la page Membres (partagée via le worker).
  function readMembersAuth() {
    try {
      const a = JSON.parse(localStorage.getItem(STORAGE_KEYS.membersAuth) || "null");
      if (a && Array.isArray(a.names) && a.names.length) return a;
    } catch (e) {}
    return null;
  }

  // Pseudo avec sa vraie casse (celle de la page Membres)
  function canonName(name) {
    const clean = playerDisplayName(name);
    const auth = readMembersAuth();
    if (!auth) return clean;
    const key = normalizePseudo(clean);
    const hit = auth.names.find((n) => normalizePseudo(n) === key);
    return hit ? playerDisplayName(hit) : clean;
  }

  const MEMBERS_AUTH_LOCAL_TRUST_MS = 6 * 60 * 60 * 1000;

  // source "scan" = lu sur la page Membres par CE navigateur ; "remote" = renvoyé par le Worker.
  // Un scan local récent prime : une liste distante périmée / incomplète ne doit pas vider le classement.
  function applyMembersAuth(names, source = "scan") {
    const clean = (Array.isArray(names) ? names : [])
      .map((n) => playerDisplayName(n))
      .filter((n) => isCleanPlayerName(n));
    if (!clean.length) return false;
    const prev = readMembersAuth();
    if (source === "remote" && prev && prev.src === "scan" && Date.now() - Number(prev.at || 0) < MEMBERS_AUTH_LOCAL_TRUST_MS) {
      return false;
    }
    const sig = (arr) => JSON.stringify(arr.slice().sort());
    const same = !!(prev && sig(prev.names) === sig(clean));
    if (!same || (prev && (prev.src !== source || source === "scan"))) {
      try {
        localStorage.setItem(STORAGE_KEYS.membersAuth, JSON.stringify({ names: clean, at: Date.now(), src: source }));
      } catch (e) {}
    }
    const keys = new Set(clean.map(normalizePseudo));
    // Les anciens membres disparaissent des données locales
    try {
      const map = readAllianceTdcMap();
      let changed = false;
      for (const k of Object.keys(map)) {
        if (!k.startsWith("_") && !keys.has(k)) { delete map[k]; changed = true; }
      }
      if (changed) writeAllianceTdcMap(map);
      const stats = readAllianceStats();
      if (stats && Array.isArray(stats.topPlayers)) {
        const before = stats.topPlayers.length;
        stats.topPlayers = stats.topPlayers.filter((p) => keys.has(normalizePseudo(p && (p.name || p.pseudo || p.player))));
        if (stats.topPlayers.length !== before) {
          stats.memberCount = stats.topPlayers.length;
          stats.totalTdc = stats.topPlayers.reduce((s, p) => s + (Number(p && p.tdc) || 0), 0);
          stats.avgTdc = stats.topPlayers.length ? Math.round(stats.totalTdc / stats.topPlayers.length) : 0;
          writeAllianceStats(stats);
        }
      }
    } catch (e) {}
    // Anciens membres : rangs, fiches, coordonnées, colonies et liste d'alliance sont aussi nettoyés
    try {
      const ranks = readRankMap();
      let rChanged = false;
      for (const k of Object.keys(ranks)) if (!keys.has(k)) { delete ranks[k]; rChanged = true; }
      if (rChanged) writeRankMap(ranks);

      const profiles = readPlayerProfilesMap();
      let pChanged = false;
      for (const k of Object.keys(profiles)) if (!k.startsWith("_") && !keys.has(k)) { delete profiles[k]; pChanged = true; }
      if (pChanged) writePlayerProfilesMap(profiles);

      const coords = allianceCfg.coords || {};
      const keepCoords = Object.fromEntries(Object.entries(coords).filter(([k]) => keys.has(k)));
      const colonies = Array.isArray(allianceCfg.colonies)
        ? allianceCfg.colonies.filter((c) => c && keys.has(normalizePseudo(c.colony)) && keys.has(normalizePseudo(c.parent)))
        : null;
      if (Object.keys(keepCoords).length !== Object.keys(coords).length || (colonies && colonies.length !== allianceCfg.colonies.length)) {
        allianceCfg = { colonies, coords: keepCoords, shares: allianceCfg.shares, partners: allianceCfg.partners || null, enemies: allianceCfg.enemies };
        try { localStorage.setItem(ALLIANCE_CFG_KEY, JSON.stringify(allianceCfg)); } catch (e) {}
      }

      if (Array.isArray(rosterState.players)) {
        const before = rosterState.players.length;
        rosterState.players = rosterState.players.filter((p) => keys.has(normalizePseudo(p && p.pseudo)));
        if (rosterState.players.length !== before) saveRosterToCache();
      }
    } catch (e) {}
    try { scheduleCoordImport(); } catch (e) {}
    return !same;
  }

  function getKnownAllianceKeys() {
    const auth = readMembersAuth();
    if (auth) return new Set(auth.names.map(normalizePseudo));
    // Uniquement la liste intégrée + les pseudos enregistrés explicitement (roster / page Membres LDDLP).
    // On ne relit plus le localStorage (tdc / stats) : c'était une boucle qui gardait les joueurs parasites.
    // (fmz_known_members_v1 n'est plus relu : il gardait d'anciens membres indéfiniment)
    return new Set(LDDLP_KEYS);
  }

  function registerAllianceMemberPseudo(rawName) {
    const clean = playerDisplayName(rawName);
    if (!isCleanPlayerName(clean)) return false;
    const norm = normalizePseudo(clean);
    if (!norm) return false;
    const auth = readMembersAuth();
    if (auth) return auth.names.some((n) => normalizePseudo(n) === norm); // liste officielle : on n'ajoute plus rien
    if (!LDDLP_KEYS.has(norm)) {
      LDDLP_KEYS.add(norm);
      try {
        const saved = JSON.parse(localStorage.getItem("fmz_known_members_v1") || "[]");
        const arr = Array.isArray(saved) ? saved : [];
        if (!arr.includes(norm)) { arr.push(norm); localStorage.setItem("fmz_known_members_v1", JSON.stringify(arr)); }
      } catch (e) {}
    }
    return true;
  }

  const TAB_ID = Math.random().toString(36).slice(2);
  const LEADER_KEY = "fmz_sync_leader_v1";
  const LEADER_TTL_MS = 40 * 1000;

  function claimSyncLeader(forceTakeover = false) {
    try {
      const now = Date.now();
      const visible = !document.hidden;
      const cur = JSON.parse(localStorage.getItem(LEADER_KEY) || "null");
      const curUntil = cur ? Number(cur.until) || Number(cur.at) + LEADER_TTL_MS : 0;
      if (!forceTakeover && cur && cur.id !== TAB_ID && now < curUntil) {
        // Un onglet visible reprend la main sur un onglet caché (qui synchronise beaucoup moins souvent)
        const activeHere = visible && now - lastUserActivityAt < 2 * 60 * 1000;
        const staleLeader = now - Number(cur.at || 0) > LEADER_TTL_MS;
        if (!(visible && cur.hidden) && !(activeHere && staleLeader)) return false;
      }
      let delay = 60000;
      try {
        delay = computeSyncDelay();
      } catch (e) {}
      const until = now + Math.max(LEADER_TTL_MS, delay * 2 + 15000);
      localStorage.setItem(LEADER_KEY, JSON.stringify({ id: TAB_ID, at: now, until, hidden: !visible }));
      const check = JSON.parse(localStorage.getItem(LEADER_KEY) || "null");
      return !!check && check.id === TAB_ID;
    } catch (e) {
      return true;
    }
  }

  function releaseSyncLeader() {
    try {
      const cur = JSON.parse(localStorage.getItem(LEADER_KEY) || "null");
      if (cur && cur.id === TAB_ID) localStorage.removeItem(LEADER_KEY);
    } catch (e) {}
  }

  window.addEventListener("pagehide", releaseSyncLeader);

  function compareScriptVersions(localVer, remoteVer) {
    const parse = (v) => {
      const clean = String(v || "").trim().replace(/^v/i, "");
      const [numPart, suffix = ""] = clean.split("-");
      const nums = numPart.split(".").map((n) => parseInt(n, 10) || 0);
      return { nums, suffix: suffix.toLowerCase() };
    };
    const a = parse(localVer);
    const b = parse(remoteVer);
    const len = Math.max(a.nums.length, b.nums.length);
    for (let i = 0; i < len; i++) {
      const av = a.nums[i] || 0;
      const bv = b.nums[i] || 0;
      if (bv > av) return 1;
      if (bv < av) return -1;
    }
    if (a.suffix !== b.suffix && b.suffix) return 1;
    return 0;
  }

  function httpTextGet(url) {
    if (typeof GM_xmlhttpRequest === "function") {
      return new Promise((resolve) => {
        GM_xmlhttpRequest({
          method: "GET",
          url,
          headers: { "Cache-Control": "no-cache" },
          onload: (res) => {
            if (res.status >= 200 && res.status < 300) {
              resolve({ ok: true, text: res.responseText || "" });
            } else {
              resolve({ ok: false, status: res.status });
            }
          },
          onerror: () => resolve({ ok: false })
        });
      });
    }
    return fetch(url, { cache: "no-store" })
      .then(async (res) => (res.ok ? { ok: true, text: await res.text() } : { ok: false, status: res.status }))
      .catch(() => ({ ok: false }));
  }

  async function checkScriptUpdate(force = false) {
    const now = Date.now();
    try {
      const rawCache = localStorage.getItem(STORAGE_KEYS.remoteVersionCache);
      if (!force && rawCache) {
        const cached = JSON.parse(rawCache);
        if (cached && cached.checkedAt && now - cached.checkedAt < 10 * 60 * 1000 && cached.remoteVersion) {
          const isNewer = compareScriptVersions(SCRIPT_VERSION, cached.remoteVersion) > 0;
          updateAvailableInfo = { available: isNewer, remoteVersion: cached.remoteVersion };
          return updateAvailableInfo;
        }
      }
    } catch (e) {}

    const url = `${SHORTCUT_LINKS.scriptUpdateUrl}?t=${now}`;
    const res = await httpTextGet(url);
    if (!res.ok || !res.text) return updateAvailableInfo;

    const m = res.text.match(/@version\s+([^\r\n]+)/i);
    if (!m) return updateAvailableInfo;

    const remoteVersion = m[1].trim();
    const isNewer = compareScriptVersions(SCRIPT_VERSION, remoteVersion) > 0;
    updateAvailableInfo = { available: isNewer, remoteVersion };

    try {
      localStorage.setItem(
        STORAGE_KEYS.remoteVersionCache,
        JSON.stringify({ remoteVersion, checkedAt: now })
      );
    } catch (e) {}

    renderGlobalBubble();
    return updateAvailableInfo;
  }

  function isSessionLocked() {
    return syncStatus.state === "ok" || !!getStoredToken();
  }

  function setSyncState(state, label) {
    syncStatus = { state, label, at: Date.now() };
    if (isSessionLocked()) {
      accountDrawerOpen = false;
    }
  }

  function spawnCelebrationBurst(type = "hunt", labelText = "") {
    if (!document.body) return;
    injectGlobalBubbleStyles();

    const icons =
      type === "convoy"
        ? ["🚚", "🪵", "🍎", "✨"]
        : ["🏹", "✨", "🌿", "📐"];

    let layer = document.getElementById("fmz-celebration-layer");
    if (!layer) {
      layer = document.createElement("div");
      layer.id = "fmz-celebration-layer";
      document.body.appendChild(layer);
    }

    const baseRight = 48 + Math.floor(Math.random() * 140);
    const baseBottom = 68;

    icons.forEach((icon, i) => {
      const p = document.createElement("span");
      p.className = "fmz-burst-particle";
      p.textContent = icon;
      const dx = (i - (icons.length - 1) / 2) * 26 + (Math.random() * 10 - 5);
      const dy = -58 - Math.random() * 34;
      p.style.right = `${baseRight}px`;
      p.style.bottom = `${baseBottom}px`;
      p.style.setProperty("--dx", `${dx.toFixed(1)}px`);
      p.style.setProperty("--dy", `${dy.toFixed(1)}px`);
      p.style.animationDelay = `${i * 55}ms`;
      layer.appendChild(p);
      setTimeout(() => p.remove(), 1450);
    });

    if (labelText) {
      const tag = document.createElement("div");
      tag.className = `fmz-burst-label ${type === "convoy" ? "convoy" : "hunt"}`;
      tag.textContent = labelText;
      tag.style.right = `${Math.max(16, baseRight - 32)}px`;
      tag.style.bottom = `${baseBottom + 18}px`;
      layer.appendChild(tag);
      setTimeout(() => tag.remove(), 1850);
    }
  }

  function getDevUser() {
    try {
      const val = localStorage.getItem(STORAGE_KEYS.devUser);
      return val && val.trim() ? val.trim() : DEFAULT_DEV_USER;
    } catch (e) {
      return DEFAULT_DEV_USER;
    }
  }

  function hasStoredDevUser() {
    try {
      const val = localStorage.getItem(STORAGE_KEYS.devUser);
      return !!(val && val.trim());
    } catch (e) {
      return false;
    }
  }

  function setDevUser(name) {
    if (isSessionLocked()) return getDevUser();
    const clean = String(name || "").trim() || DEFAULT_DEV_USER;
    const changed = normalizePseudo(getDevUser()) !== normalizePseudo(clean);
    try {
      localStorage.setItem(STORAGE_KEYS.devUser, clean);
    } catch (e) {}
    if (changed) {
      setStoredToken("");
      setStoredPassword("");
      promptedThisLoad = false;
      clearSentSigs();
      lastSyncUpdatedAt = 0; clearPullState();
      nextRetryAt = 0;
    }
    return clean;
  }

  // ===== Ouvrières réellement disponibles (plafond de production) =====
  // Le cadran n'affiche que les ouvrières restées à la fourmilière : celles parties en convoi sont absentes jusqu'à
  // l'arrivée du convoi, puis reviennent, même si le joueur ne se reconnecte pas. Le Worker partage, pour chaque joueur,
  // son dernier relevé (workers + workersAt) et ses convois récents « away » [id, départ, arrivée, ouvrières].
  // Les ouvrières disponibles à l'instant t se déduisent donc de ces données, identiques pour tout le monde :
  //   dispo(t) = relevé + (ouvrières parties au moment du relevé) − (ouvrières parties à l'instant t)
  const WORKERS_AWAY_SHARED_KEY = "fmz_workers_away_shared_v1";
  const WORKERS_SLACK_MS = 3 * 60 * 1000; // un convoi parti juste avant / après le relevé : on le considère déjà parti
  const WORKERS_AT_REFRESH_MS = 30 * 60 * 1000;

  function readSharedAway() {
    try {
      const raw = JSON.parse(localStorage.getItem(WORKERS_AWAY_SHARED_KEY) || "{}");
      return raw && typeof raw === "object" ? raw : {};
    } catch (e) {
      return {};
    }
  }

  function setSharedAway(norm, list) {
    if (!norm || !Array.isArray(list)) return;
    const clean = list
      .filter((e) => Array.isArray(e) && Number.isFinite(Number(e[1])) && Number.isFinite(Number(e[2])) && Number(e[3]) > 0)
      .slice(0, 60)
      .map((e) => [String(e[0]), Number(e[1]), Number(e[2]), Math.floor(Number(e[3]))]);
    try {
      const map = readSharedAway();
      if (JSON.stringify(map[norm] || []) === JSON.stringify(clean)) return;
      if (clean.length) map[norm] = clean; else delete map[norm];
      localStorage.setItem(WORKERS_AWAY_SHARED_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  // Modèle { base, at, away:[{id,s,r,a}] } : dernier relevé des ouvrières + convois connus. null si aucun relevé.
  // sharedOnly : ignore le cadran en direct et les convois locaux (ce que voient les autres joueurs).
  function workersModel(pseudo, sharedOnly = false) {
    const norm = normalizePseudo(pseudo);
    if (!norm) return null;
    let base = null;
    let at = 0;
    const prof = getPlayerProfile(pseudo);
    if (prof && Number(prof.workers) > 0) {
      base = Math.floor(Number(prof.workers));
      at = Number(prof.workersAt) || 0;
    }
    const isMe = norm === normalizePseudo(getDevUser());
    if (isMe && !sharedOnly) {
      const live = readOwnResources();
      if (live && Number(live.workers) > 0 && Number(live.at) > at) {
        base = Math.floor(Number(live.workers));
        at = Number(live.at);
      }
    }
    if (base == null) return null;
    const away = [];
    const push = (id, s, r, a) => {
      s = Number(s); r = Number(r); a = Math.floor(Number(a));
      if (!(a > 0) || !Number.isFinite(s) || !Number.isFinite(r)) return;
      if (away.some((x) => String(x.id) === String(id) || (Math.abs(x.s - s) < 180000 && Math.abs(x.r - r) < 180000))) return;
      away.push({ id, s, r, a });
    };
    (readSharedAway()[norm] || []).forEach((e) => push(e[0], e[1], e[2], e[3]));
    if (isMe && !sharedOnly) readConvoyAway().forEach((e) => push(e.id, e.startAt, e.returnAt, e.workers));
    return { base, at, away };
  }

  // Ouvrières disponibles (à la fourmilière) à l'instant t
  // Ouvrières parties en convoi à l'instant x
  function workersAwayAt(model, x) {
    if (!model || !model.away || !model.away.length) return 0;
    return model.away.reduce((n, c) =>
      n + ((c.s <= x || (c.s <= model.at + WORKERS_SLACK_MS && x >= model.at)) && c.r > x ? c.a : 0), 0);
  }

  function workersFromModel(model, t) {
    if (!model) return null;
    if (!(model.at > 0) || !model.away.length) return model.base;
    return Math.max(0, model.base + workersAwayAt(model, model.at) - workersAwayAt(model, t));
  }

  // Ouvrières parties avec un convoi donné (c : { id, fromName, wood, apples, ants }) ; 0 si inconnu
  function convoyAntsOf(c) {
    try {
      const direct = Math.floor(Number(c && c.ants) || 0);
      if (direct > 0) return direct;
      const id = String((c && c.id) || "");
      const norm = normalizePseudo(c && c.fromName);
      const own = readConvoyAway().find((e) => String(e.id) === id);
      if (own) return Math.floor(Number(own.workers) || 0);
      const sh = (readSharedAway()[norm] || []).find((e) => String(e[0]) === id);
      if (sh) return Math.floor(Number(sh[3]) || 0);
      if (norm === normalizePseudo(getDevUser())) return convoyWorkersNeeded(c.wood, c.apples);
    } catch (e) {}
    return 0;
  }

  function convoyAntsHtml(c) {
    const a = convoyAntsOf(c);
    return a > 0
      ? ` · <span title="Ouvrières parties avec le convoi : elles ne produisent pas pendant le trajet et reviennent à son arrivée">👷 ${formatNumber(a)}</span>`
      : "";
  }

  // Ouvrières d'une livraison d'ordre { wood, apples, movementId, by, ants } : exactes si connues, sinon estimées
  // avec le ratio de transport du donneur (ressources portées par ouvrière).
  function deliveryAnts(d, o) {
    const fromName = (d && (d.by || d.loggedBy)) || (o && o.from) || "";
    const direct = convoyAntsOf({ id: d && d.movementId, fromName, wood: d && d.wood, apples: d && d.apples, ants: d && d.ants });
    if (direct > 0) return { n: direct, approx: false };
    let ratio = 0;
    try { ratio = Number(getPlayerProfile(fromName).carryRatio) || 0; } catch (e) {}
    const total = (Number(d && d.wood) || 0) + (Number(d && d.apples) || 0);
    return ratio > 0 && total > 0 ? { n: Math.ceil(total / ratio - 1e-6), approx: false } : { n: 0, approx: false };
  }

  // Total des ouvrières des livraisons d'un ordre (onlyFlying : seulement les convois encore en route)
  function orderAnts(o, onlyFlying, now) {
    let n = 0;
    let approx = false;
    for (const d of (o && o.deliveries) || []) {
      if (!d) continue;
      if (onlyFlying && !(Number(d.arrivalAt) > now)) continue;
      const r = deliveryAnts(d, o);
      n += r.n;
      if (r.n > 0 && r.approx) approx = true;
    }
    return { n, approx };
  }

  function orderAntsText(a) {
    return a && a.n > 0 ? `👷 ${a.approx ? "≈ " : ""}${formatNumber(a.n)} ouvrières` : "";
  }

  // Instants où le nombre d'ouvrières disponibles change, entre from et to
  function workersBreakpoints(model, from, to) {
    const out = [];
    if (!model || !(model.at > 0)) return out;
    const add = (t) => { if (t > from && t < to) out.push(t); };
    add(model.at);
    model.away.forEach((c) => { add(c.s); add(c.r); });
    return out;
  }

  // Ouvrières disponibles d'un joueur à l'instant t (maintenant par défaut), sinon null
  function knownWorkersOf(pseudo, t) {
    try {
      const m = workersModel(pseudo);
      return m ? workersFromModel(m, t == null ? Date.now() : t) : null;
    } catch (e) {
      return null;
    }
  }

  // Intégrale de min(TDC, ouvrières disponibles) sur [from, to], en cm²·ms (le TDC est supposé constant)
  function usefulTdcIntegral(tdc, model, from, to) {
    if (!(to > from) || !(tdc > 0)) return 0;
    if (!model) return tdc * (to - from);
    const cuts = [from].concat(workersBreakpoints(model, from, to)).concat([to]).sort((a, b) => a - b);
    let total = 0;
    for (let i = 0; i < cuts.length - 1; i++) {
      const a = cuts[i];
      const b = cuts[i + 1];
      if (b > a) total += Math.min(tdc, workersFromModel(model, a)) * (b - a);
    }
    return total;
  }

  function readPlayerProfilesMap() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.playerProfiles);
      const parsed = JSON.parse(raw || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function writePlayerProfilesMap(mapObj) {
    try {
      localStorage.setItem(STORAGE_KEYS.playerProfiles, JSON.stringify(mapObj));
    } catch (e) {}
  }

  const BUILDING_NAMES = [
    "Caserne", "Champignonnière", "Couveuse", "Dôme", "Entrepôt de Matériaux", "Entrepôt de Nourriture",
    "Etable à cochenilles", "Etable à pucerons", "Laboratoire", "Loge Impériale", "Salle d'analyse",
    "Salle de combat", "Solarium"
  ];
  // Production journalière de nourriture de la Champignonnière, niveaux 0 à 50 (table Toolzzz, valeurs vérifiées en jeu).
  const CHAMPI_PROD_PER_DAY = [
    0, 122, 208, 354, 601, 1022, 1738, 2954, 5023, 8538, 14515, 24676, 41949, 71313, 121232, 206094, 350361, 595613,
    1012542, 1721322, 2926247, 4974619, 8456853, 14376650, 24440304, 41548517, 70632480, 120075215, 204127866,
    347017372, 589929532, 1002880205, 1704896348, 2898323792, 4927150446, 8376155759, 14239464790, 24207090143,
    41152053243, 69958490513, 118929433873, 202180037584, 343706063892, 584300308617, 993310524649, 1688627891904,
    2870667416236, 4880134607601, 8296228832922, 14103589015968, 23976101327146
  ];
  // Capacité d'un entrepôt (nourriture ou matériaux) : 500 + 1 200 × 2^niveau
  function warehouseCapacity(level) {
    const n = Number(level);
    return Number.isFinite(n) && n >= 0 && n <= 50 ? 500 + 1200 * Math.pow(2, n) : null;
  }
  // Remplissage de l'entrepôt de nourriture : production de la champignonnière jusqu'à la capacité
  function foodFillHtml(prof, food, now) {
    try {
      const b = (prof && prof.buildings) || {};
      const wh = b["Entrepôt de Nourriture"];
      const champ = b["Champignonnière"];
      const cap = wh ? warehouseCapacity(Number(wh.level)) : null;
      const amount = Number(food);
      if (!cap || !Number.isFinite(amount) || !champ) return "";
      const perDay = CHAMPI_PROD_PER_DAY[Number(champ.level)];
      if (!(perDay >= 0)) return "";
      const left = cap - amount;
      if (left <= 0) {
        return `<div class="fmz-gb-sub">🍄 Entrepôt de nourriture <b>plein</b>${perDay > 0 ? ` : la production de la champignonnière (+${formatNumber(perDay)} / jour) est perdue tant qu'il n'est pas vidé` : ""}</div>`;
      }
      if (!(perDay > 0)) return `<div class="fmz-gb-sub">🍄 Champignonnière niveau 0 : aucune production</div>`;
      const sec = Math.ceil((left / perDay) * 86400);
      const at = new Date(now + sec * 1000);
      const when = sec < 20 * 3600
        ? at.toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
        : at.toLocaleString("fr-FR", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
      return `<div class="fmz-gb-sub">🍄 +${formatNumber(perDay)} / jour · plein dans <b>${esc(formatDuration(sec))}</b> (vers ${esc(when)}) · reste ${formatNumber(left)} de place</div>`;
    } catch (e) {
      return "";
    }
  }

  // Ligne d'information liée au niveau d'un bâtiment (production de la champi, capacité des entrepôts)
  function buildingLevelInfoHtml(name, v) {
    const f = foldName(name);
    const lvl = Number(v && v.level);
    const tgt = v && v.targetLevel != null ? Number(v.targetLevel) : null;
    let icon = "", label = "", fn = null, unit = "";
    if (f === "champignonniere") { icon = "🍄"; label = "Production"; unit = " nourriture / jour"; fn = (n) => (n >= 0 && n < CHAMPI_PROD_PER_DAY.length ? CHAMPI_PROD_PER_DAY[n] : null); }
    else if (f === "entrepot de nourriture") { icon = "🍎"; label = "Capacité"; unit = " nourriture"; fn = warehouseCapacity; }
    else if (f === "entrepot de materiaux") { icon = "🪵"; label = "Capacité"; unit = " matériaux"; fn = warehouseCapacity; }
    if (!fn) return "";
    const cur = fn(lvl);
    if (cur == null) return "";
    const next = tgt ? fn(tgt) : null;
    return `<div class="fmz-gb-sub">${icon} ${label} : <b>${formatNumber(cur)}</b>${unit}${next != null ? ` → <b>${formatNumber(next)}</b> au niveau ${tgt}` : ""}</div>`;
  }

  const LAB_NAMES = [
    "Acide", "Architecture", "Armes", "Bouclier Thoracique", "Communication avec les animaux", "Génétique",
    "Poison", "Technique de ponte", "Vitesse de chasse", "Vitesse d'attaque"
  ];

  function foldName(str) {
    return String(str || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[’`]/g, "'")
      .replace(/\s+/g, " ")
      .trim();
  }

  function canonicalLevelName(raw, list) {
    const f = foldName(raw);
    if (!f) return null;
    for (const name of list) {
      const c = foldName(name);
      if (f === c || f.endsWith(" " + c)) return name;
    }
    return null;
  }

  function cleanLevelMap(map, list) {
    const out = {};
    if (!map || typeof map !== "object") return out;
    for (const [key, val] of Object.entries(map)) {
      const name = canonicalLevelName(key, list);
      if (!name || !val || !Number.isFinite(Number(val.level))) continue;
      if (!out[name] || Number(val.updatedAt || 0) >= Number(out[name].updatedAt || 0)) {
        out[name] = val;
      }
    }
    return out;
  }

  // Icônes du menu : SVG « trait » (couleur = celle du texte du bouton), à la place des emojis
  const FMZ_ICON_PATHS = {
    grid: '<rect width="7" height="7" x="3" y="3" rx="1"/><rect width="7" height="7" x="14" y="3" rx="1"/><rect width="7" height="7" x="14" y="14" rx="1"/><rect width="7" height="7" x="3" y="14" rx="1"/>',
    user: '<path d="M19 21v-2a4 4 0 0 0-4-4H9a4 4 0 0 0-4 4v2"/><circle cx="12" cy="7" r="4"/>',
    scroll: '<path d="M15 12h-5"/><path d="M15 8h-5"/><path d="M19 17V5a2 2 0 0 0-2-2H4"/><path d="M8 21h12a2 2 0 0 0 2-2v-1a1 1 0 0 0-1-1H11a1 1 0 0 0-1 1v1a2 2 0 1 1-4 0V5a2 2 0 1 0-4 0v2a1 1 0 0 0 1 1h3"/>',
    swords: '<polyline points="14.5 17.5 3 6 3 3 6 3 17.5 14.5"/><line x1="13" x2="19" y1="19" y2="13"/><line x1="16" x2="20" y1="16" y2="20"/><line x1="19" x2="21" y1="21" y2="19"/><polyline points="14.5 6.5 18 3 21 3 21 6 17.5 9.5"/><line x1="5" x2="9" y1="14" y2="18"/><line x1="7" x2="4" y1="17" y2="20"/><line x1="3" x2="5" y1="19" y2="21"/>',
    truck: '<path d="M14 18V6a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2v11a1 1 0 0 0 1 1h2"/><path d="M15 18H9"/><path d="M19 18h2a1 1 0 0 0 1-1v-3.65a1 1 0 0 0-.22-.624l-3.48-4.35A1 1 0 0 0 17.52 8H14"/><circle cx="17" cy="18" r="2"/><circle cx="7" cy="18" r="2"/>',
    dome: '<path d="M3 21h18"/><path d="M4 21v-6h16v6"/><path d="M5 15a7 7 0 0 1 14 0"/><path d="M12 8V4"/><path d="M10.5 4h3"/><path d="M10 21v-3a2 2 0 0 1 4 0v3"/>',
    target: '<circle cx="12" cy="12" r="10"/><circle cx="12" cy="12" r="6"/><circle cx="12" cy="12" r="2"/>',
    clock: '<circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/>',
    calendar: '<path d="M8 2v4"/><path d="M16 2v4"/><rect width="18" height="18" x="3" y="4" rx="2"/><path d="M3 10h18"/>',
    discord: '<path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z"/>'
  };
  function fmzIcon(name) {
    return `<svg class="fmz-ico" viewBox="0 0 24 24" aria-hidden="true" focusable="false">${FMZ_ICON_PATHS[name] || ""}</svg>`;
  }
  // Petit bouton Discord, réutilisé dans l'en-tête de tous les menus.
  function discordHeadBtnHtml() {
    return `<a class="fmz-gb-btn fmz-gb-disc-btn" href="${esc(SHORTCUT_LINKS.discordUrl)}" target="_blank" rel="noopener noreferrer" title="Discord ${OWN_ALLIANCE_TAG}">${fmzIcon("discord")}</a>`;
  }
  function fmzPill(n) {
    const v = Number(n) || 0;
    return `<span class="fmz-gb-pill${v ? "" : " zero"}">${n}</span>`;
  }

  function readPageTextWithoutOwnUi() {
    const hidden = [];
    document.querySelectorAll("#fmz-gb-root, #fmz-gb-left-dock, #fmz-armee-badge-wrap, #fmz-celebration-layer, .fmz-bld-prev, .fmz-bld-arrow, .fmz-reine-info").forEach((el) => {
      hidden.push([el, el.style.visibility]);
      el.style.visibility = "hidden";
    });
    try {
      return document.body ? document.body.innerText || "" : "";
    } finally {
      hidden.forEach(([el, v]) => {
        el.style.visibility = v;
      });
    }
  }

  // Bâtiments visibles par tous les membres ; les autres ne sont visibles que par DEADKAT (et par le joueur lui-même).
  const PUBLIC_BUILDING_FOLDS = ["entrepot de nourriture", "entrepot de materiaux", "champignonniere"];
  function isPublicBuilding(name) { return PUBLIC_BUILDING_FOLDS.includes(foldName(name)); }
  // Technologies : visibles uniquement par DEADKAT (et par le joueur lui-même). La VA reste partagée à part.
  function canSeeTechnologies(ownerPseudo) {
    return (hasStoredDevUser() && normalizePseudo(ownerPseudo) === normalizePseudo(getDevUser())) || isConvoyAdmin();
  }
  function filterBuildingsForViewer(buildings, ownerPseudo) {
    const src = buildings && typeof buildings === "object" ? buildings : {};
    const isOwner = hasStoredDevUser() && normalizePseudo(ownerPseudo) === normalizePseudo(getDevUser());
    if (isOwner || isConvoyAdmin()) return { ...src };
    const out = {};
    for (const [k, v] of Object.entries(src)) if (isPublicBuilding(k)) out[k] = v;
    return out;
  }

  function getPlayerProfile(pseudo) {
    const norm = normalizePseudo(pseudo);
    if (!norm) {
      return {
        pseudo: "",
        attackSpeed: null,
        workers: null,
        workersAt: 0,
        carryRatio: 0,
        food: null,
        wood: null,
        resAt: 0,
        buildings: {},
        lab: {},
        updatedAt: 0
      };
    }
    const map = readPlayerProfilesMap();
    const cur = map[norm] || {};
    return {
      pseudo: cur.pseudo || playerDisplayName(pseudo),
      attackSpeed: cur.attackSpeed != null && Number.isFinite(Number(cur.attackSpeed)) ? Number(cur.attackSpeed) : null,
      workers: cur.workers != null && Number.isFinite(Number(cur.workers)) && Number(cur.workers) >= 0 ? Number(cur.workers) : null,
      workersAt: Number(cur.workersAt || 0),
      carryRatio: Number(cur.carryRatio) > 0 ? Number(cur.carryRatio) : 0,
      food: cur.food != null && Number.isFinite(Number(cur.food)) && Number(cur.food) >= 0 ? Number(cur.food) : null,
      wood: cur.wood != null && Number.isFinite(Number(cur.wood)) && Number(cur.wood) >= 0 ? Number(cur.wood) : null,
      resAt: Number(cur.resAt || 0),
      buildings: cleanLevelMap(cur.buildings, BUILDING_NAMES),
      lab: cleanLevelMap(cur.lab, LAB_NAMES),
      updatedAt: Number(cur.updatedAt || 0)
    };
  }

  function updatePlayerProfile(pseudo, patch, syncRemote = false) {
    const cleanName = playerDisplayName(pseudo || getDevUser());
    const norm = normalizePseudo(cleanName);
    if (!norm) return null;

    const map = readPlayerProfilesMap();
    const prev = map[norm] || {
      pseudo: cleanName,
      attackSpeed: null,
      workers: null,
      buildings: {},
      lab: {},
      updatedAt: 0
    };

    const sameLevels = (a, b) => {
      const ka = Object.keys(a || {});
      const kb = Object.keys(b || {});
      return ka.length === kb.length && ka.every((k) => b[k] &&
        Number(a[k].level) === Number(b[k].level) &&
        (a[k].targetLevel ?? null) === (b[k].targetLevel ?? null) &&
        (a[k].remainingText || "") === (b[k].remainingText || "") &&
        Math.abs(Number(a[k].finishAt || 0) - Number(b[k].finishAt || 0)) < 5000);
    };
    const nextBuildings = cleanLevelMap(
      { ...(prev.buildings || {}), ...((patch && patch.buildings) || {}) },
      BUILDING_NAMES
    );
    const nextLab = cleanLevelMap({ ...(prev.lab || {}), ...((patch && patch.lab) || {}) }, LAB_NAMES);
    const nextVa =
      patch && patch.attackSpeed !== undefined
        ? (patch.attackSpeed != null && Number.isFinite(Number(patch.attackSpeed)) ? Number(patch.attackSpeed) : null)
        : prev.attackSpeed;
    const nextWorkers =
      patch && patch.workers !== undefined
        ? (patch.workers != null && Number.isFinite(Number(patch.workers)) && Number(patch.workers) >= 0 ? Math.floor(Number(patch.workers)) : null)
        : (prev.workers ?? null);
    // Date du relevé des ouvrières : celle fournie (relevé distant) ou maintenant. Ré-horodatée seulement si la valeur
    // change ou après 30 min (le plafond de production se recalcule depuis cette date).
    const prevWAt = Number(prev.workersAt || 0);
    let nextWorkersAt = prevWAt;
    if (patch && patch.workers !== undefined) {
      const pAt = Number(patch.workersAt) > 0 ? Math.min(Number(patch.workersAt), Date.now()) : Date.now();
      if ((prev.workers ?? null) !== (nextWorkers ?? null) || !prevWAt || pAt - prevWAt > WORKERS_AT_REFRESH_MS) nextWorkersAt = pAt;
    }
    // Stocks exacts (pommes / bois) lus sur le cadran : partagés avec l'alliance via le Worker
    const hasRes = !!patch && patch.food !== undefined && patch.wood !== undefined;
    const patchFood = hasRes ? Number(patch.food) : NaN;
    const patchWood = hasRes ? Number(patch.wood) : NaN;
    const resValid = hasRes && Number.isFinite(patchFood) && patchFood >= 0 && Number.isFinite(patchWood) && patchWood >= 0;
    const nextFood = resValid ? Math.floor(patchFood) : (prev.food ?? null);
    const nextWood = resValid ? Math.floor(patchWood) : (prev.wood ?? null);
    const nextResAt = resValid ? (Number(patch.resAt) || Date.now()) : Number(prev.resAt || 0);
    const nextCarry = patch && Number(patch.carryRatio) > 0 ? Number(patch.carryRatio) : Number(prev.carryRatio || 0);
    if (
      map[norm] &&
      sameLevels(prev.buildings, nextBuildings) &&
      sameLevels(prev.lab, nextLab) &&
      (prev.attackSpeed ?? null) === (nextVa ?? null) &&
      (prev.workers ?? null) === (nextWorkers ?? null) &&
      prevWAt === nextWorkersAt &&
      Number(prev.carryRatio || 0) === nextCarry &&
      (prev.food ?? null) === (nextFood ?? null) &&
      (prev.wood ?? null) === (nextWood ?? null) &&
      Number(prev.resAt || 0) === Number(nextResAt || 0)
    ) {
      return prev;
    }

    const next = {
      ...prev,
      pseudo: cleanName,
      attackSpeed:
        patch && patch.attackSpeed !== undefined
          ? (patch.attackSpeed != null && Number.isFinite(Number(patch.attackSpeed)) ? Number(patch.attackSpeed) : null)
          : prev.attackSpeed,
      workers: nextWorkers,
      workersAt: nextWorkersAt,
      carryRatio: nextCarry,
      food: nextFood,
      wood: nextWood,
      resAt: nextResAt,
      buildings: nextBuildings,
      lab: nextLab,
      updatedAt: Date.now()
    };

    map[norm] = next;
    writePlayerProfilesMap(map);

    if (syncRemote && getKnownAllianceKeys().has(norm)) {
      // On n'envoie un TDC que s'il a été réellement lu sur la page Alliance (avec sa date de lecture).
      // Une valeur venant du Worker, d'un ennemi ou d'un défaut est un écho périmé : la renvoyer créait de faux gains/pertes.
      const tdcEntry = readAllianceTdcMap()[normalizePseudo(cleanName)];
      const tdcReadAt = tdcEntry && tdcEntry.source === "alliance_page" ? Number(tdcEntry.updatedAt) || 0 : 0;
      const curTdc = tdcReadAt > 0 && Number(tdcEntry.tdc) > 0 ? Math.floor(Number(tdcEntry.tdc)) : null;
      syncWithWorker(
        {
          kind: "players",
          alliance: OWN_ALLIANCE_TAG,
          players: [
            {
              name: next.pseudo,
              pseudo: next.pseudo,
              ...(curTdc != null && curTdc > 0 ? { tdc: curTdc, tdcAt: tdcReadAt } : {}),
              attackSpeed: next.attackSpeed,
              ...(patch && patch.workers !== undefined && next.workers != null ? { workers: next.workers, workersAt: next.workersAt || Date.now() } : {}),
              ...(norm === normalizePseudo(getDevUser()) && readCarryRatio() > 0 ? { carryRatio: readCarryRatio() } : {}),
              ...(next.food != null && next.wood != null ? { food: next.food, wood: next.wood, resAt: next.resAt } : {}),
              buildings: next.buildings,
              lab: next.lab,
              updatedAt: next.updatedAt
            }
          ]
        },
        `profile_${norm}`
      );
    }

    return next;
  }

  function ingestRemotePlayerProfiles(remotePlayers) {
    if (!Array.isArray(remotePlayers) || !remotePlayers.length) return;
    let changed = false;
    for (const p of remotePlayers) {
      if (!p || typeof p !== "object") continue;
      const name = String(p.name || p.pseudo || p.player || "").trim();
      if (!isCleanPlayerName(name)) continue;
      if (!isKnownAllianceMemberName(name)) continue;
      const norm = normalizePseudo(name);
      const map = readPlayerProfilesMap();
      const prev = map[norm] || {};
      // Convois récents du joueur (ouvrières parties) : toujours pris tels que le Worker les renvoie
      if (Array.isArray(p.away)) setSharedAway(norm, p.away);
      const remoteUpdated = Number(p.updatedAt || 0);
      const localUpdated = Number(prev.updatedAt || 0);

      // Stocks partagés : appliqués seulement s'ils sont plus récents que ceux déjà connus
      const resPatch = {};
      if (p.food != null && p.food !== "" && p.wood != null && p.wood !== "") {
        const rFood = Number(p.food);
        const rWood = Number(p.wood);
        const rAt = Number(p.resAt || 0);
        if (Number.isFinite(rFood) && rFood >= 0 && Number.isFinite(rWood) && rWood >= 0 && rAt > Number(prev.resAt || 0)) {
          resPatch.food = rFood;
          resPatch.wood = rWood;
          resPatch.resAt = rAt;
        }
      }

      if (remoteUpdated && localUpdated && remoteUpdated < localUpdated) {
        if (Object.keys(resPatch).length) {
          updatePlayerProfile(name, resPatch, false);
          changed = true;
        }
        continue;
      }

      const patch = { ...resPatch };
      const labLevelVa = p.lab && p.lab["Vitesse d'attaque"] && p.lab["Vitesse d'attaque"].level;
      const rawVa = (labLevelVa !== undefined && labLevelVa !== null && labLevelVa !== "") ? labLevelVa : (p.attackSpeed ?? p.va);
      if (rawVa !== undefined && rawVa !== null && rawVa !== "") {
        const vaNum = Number(rawVa);
        if (Number.isFinite(vaNum) && vaNum >= 0) patch.attackSpeed = vaNum;
      }
      if (p.buildings && typeof p.buildings === "object") {
        patch.buildings = filterBuildingsForViewer(p.buildings, name);
      }
      if (p.lab && typeof p.lab === "object" && canSeeTechnologies(name)) {
        patch.lab = p.lab;
      }
      if (p.workers !== undefined && p.workers !== null && p.workers !== "") {
        const wNum = Number(p.workers);
        const rWAt = Number(p.workersAt || 0);
        // Un relevé distant plus ancien que celui déjà connu (ex. cadran en direct) ne l'écrase pas
        if (Number.isFinite(wNum) && wNum >= 0 && !(rWAt > 0 && Number(prev.workersAt || 0) > rWAt)) {
          patch.workers = wNum;
          if (rWAt > 0) patch.workersAt = rWAt;
        }
      }
      if (Number(p.carryRatio) > 0) patch.carryRatio = Number(p.carryRatio);

      if (Object.keys(patch).length > 0) {
        updatePlayerProfile(name, patch, false);
        changed = true;
      }
    }
    if (changed) {
      renderGlobalBubble(true);
    }
  }

  function readAllianceTdcMap() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.allianceTdc);
      const parsed = JSON.parse(raw || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  // Plusieurs onglets peuvent écrire en même temps : avant d'écrire, on relit le stockage et, pour chaque joueur
  // déjà présent dans la table à écrire, on garde le relevé le plus récent (updatedAt). Les clés absentes de
  // mapObj ne sont pas réintroduites (un ancien membre retiré reste retiré).
  function writeAllianceTdcMap(mapObj) {
    try {
      const out = mapObj;
      let stored = null;
      try { stored = JSON.parse(localStorage.getItem(STORAGE_KEYS.allianceTdc) || "null"); } catch (e) {}
      if (stored && typeof stored === "object") {
        for (const k of Object.keys(out)) {
          const a = out[k];
          const b = stored[k];
          if (k.startsWith("_")) {
            if (typeof b === "number" && typeof a === "number" && b > a) out[k] = b;
          } else if (a && b && typeof a === "object" && typeof b === "object" && Number(b.updatedAt || 0) > Number(a.updatedAt || 0)) {
            out[k] = b;
          }
        }
      }
      localStorage.setItem(STORAGE_KEYS.allianceTdc, JSON.stringify(out));
    } catch (e) {}
  }

  // Verrou inter-onglets : une seule tâche de fond à la fois (les autres onglets passent leur tour).
  // Sans navigator.locks (vieux navigateurs), on garde l'ancien comportement.
  async function withTabLock(name, fn) {
    try {
      if (navigator.locks && typeof navigator.locks.request === "function") {
        return await navigator.locks.request(name, { ifAvailable: true }, (lock) => (lock ? fn() : undefined));
      }
    } catch (e) {}
    return fn();
  }

  function readAllianceStats() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.allianceStats);
      const parsed = JSON.parse(raw || "null");
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (e) {
      return null;
    }
  }

  function writeAllianceStats(statsObj) {
    try {
      if (statsObj && typeof statsObj === "object") {
        localStorage.setItem(STORAGE_KEYS.allianceStats, JSON.stringify(statsObj));
      }
    } catch (e) {}
  }

  function computeAndStoreAllianceStatsFromMap(mapObj, now = Date.now()) {
    const knownKeys = getKnownAllianceKeys();
    const list = Object.entries(mapObj || {})
      .filter(
        ([k, v]) =>
          k &&
          !k.startsWith("_") &&
          knownKeys.has(normalizePseudo((v && v.pseudo) || k)) &&
          v &&
          typeof v.tdc === "number" &&
          v.tdc > 0
      )
      .map(([, v]) => ({
        name: playerDisplayName(v.pseudo),
        tdc: Math.floor(v.tdc)
      }))
      .sort((a, b) => b.tdc - a.tdc);

    if (!list.length) return null;

    const totalTdc = list.reduce((sum, p) => sum + p.tdc, 0);
    const avgTdc = Math.round(totalTdc / list.length);
    const statsPayload = {
      alliance: OWN_ALLIANCE_TAG,
      memberCount: list.length,
      totalTdc,
      avgTdc,
      topPlayers: list,
      updatedAt: now
    };
    writeAllianceStats(statsPayload);
    return statsPayload;
  }

  function ingestRemoteStats(rawStats) {
    if (!rawStats || typeof rawStats !== "object") return;
    if (Array.isArray(rawStats.topPlayers)) {
    }
    const filteredTop = Array.isArray(rawStats.topPlayers)
      ? rawStats.topPlayers.filter((p) => p && isKnownAllianceMemberName(p.name || p.pseudo || p.player))
      : undefined;
    const normalized = {
      ...rawStats,
      ...(filteredTop !== undefined ? { topPlayers: filteredTop } : {}),
      updatedAt: Number(rawStats.updatedAt) || Date.now()
    };
    writeAllianceStats(normalized);
  }

  function isKnownAllianceMemberName(pseudo) {
    const norm = normalizePseudo(pseudo);
    if (!norm) return false;
    return getKnownAllianceKeys().has(norm);
  }

  function cleanAllianceTdcMap() {
    const map = readAllianceTdcMap();
    const cleaned = {};
    let changed = false;

    for (const [k, v] of Object.entries(map)) {
      if (k === "_lastScanAt") {
        cleaned[k] = v;
        continue;
      }
      if (!v || typeof v !== "object") {
        changed = true;
        continue;
      }
      const pseudo = String(v.pseudo || k).trim();
      const norm = normalizePseudo(pseudo);
      if (isKnownAllianceMemberName(pseudo) && Number(v.tdc) > 0) {
        cleaned[norm] = { ...v, pseudo, tdc: Math.floor(Number(v.tdc)) };
      } else {
        changed = true;
      }
    }

    if (changed) {
      writeAllianceTdcMap(cleaned);
    }
    return cleaned;
  }

  // Historique du TDC reçu du Worker : liste de points [horodatage, tdc], triée, nettoyée
  function cleanTdcHist(raw) {
    if (!Array.isArray(raw)) return [];
    return raw
      .filter((h) => Array.isArray(h) && Number(h[0]) > 0 && Number(h[1]) > 0)
      .map((h) => [Number(h[0]), Math.floor(Number(h[1]))])
      .sort((a, b) => a[0] - b[0])
      .slice(-40);
  }

  function ingestRemotePlayersTdc(remotePlayers) {
    if (!Array.isArray(remotePlayers) || !remotePlayers.length) return;
    const map = readAllianceTdcMap();
    const now = Date.now();
    let updated = false;
    let histUpdated = false;

    for (const p of remotePlayers) {
      if (!p || typeof p !== "object") continue;
      const name = String(p.name || p.pseudo || p.player || "").trim();
      if (!isCleanPlayerName(name)) continue;
      if (!isKnownAllianceMemberName(name)) continue;
      const norm = normalizePseudo(name);
      const rawTdc = p.tdc ?? p.terrain ?? p.area ?? 0;
      const num = parseLeadingFrNumber(rawTdc);
      if (!norm || !Number.isFinite(num) || num <= 0) continue;
      const remoteUpdated = Number(p.updatedAt || 0);
      const localEntry = map[norm];
      const localUpdated = Number((localEntry && localEntry.updatedAt) || 0);
      if (!localEntry || localEntry.source !== "alliance_page" || (remoteUpdated && remoteUpdated > localUpdated)) {
        map[norm] = {
          pseudo: name,
          tdc: Math.floor(num),
          alliance: OWN_ALLIANCE_TAG,
          source: localEntry && localEntry.source === "alliance_page" ? "alliance_page" : "worker",
          updatedAt: remoteUpdated || now,
          ...(localEntry && Array.isArray(localEntry.hist) ? { hist: localEntry.hist } : {})
        };
        updated = true;
      }
      // L'historique est mis à jour même si le TDC lui-même est déjà à jour en local
      const rh = cleanTdcHist(p.tdcHist);
      const ent = map[norm];
      if (rh.length && ent && JSON.stringify(ent.hist || []) !== JSON.stringify(rh)) {
        ent.hist = rh;
        histUpdated = true;
      }
    }

    if (updated) {
      writeAllianceTdcMap(map);
      computeAndStoreAllianceStatsFromMap(map, now);
    } else if (histUpdated) {
      writeAllianceTdcMap(map);
    }

    ingestRemotePlayerProfiles(remotePlayers);
  }

  function getPlayerTdc(pseudo) {
    const norm = normalizePseudo(pseudo);
    if (!norm) return null;
    const map = readAllianceTdcMap();
    const entry = map[norm];
    if (entry && typeof entry.tdc === "number" && entry.tdc > 0) {
      return Math.floor(entry.tdc);
    }
    const enemy = getEnemyByName(pseudo);
    if (enemy && enemy.tdc > 0) return enemy.tdc;
    const stats = readAllianceStats();
    const top = stats && (stats.topPlayers || stats.ranking || stats.items);
    if (Array.isArray(top)) {
      const found = top.find((p) => normalizePseudo(p && (p.name || p.pseudo || p.player)) === norm);
      const val = found ? parseLeadingFrNumber(found.tdc ?? found.terrain ?? found.value) : null;
      if (val && val > 0) return Math.floor(val);
    }
    const fallback = DEFAULT_PLAYERS.find((p) => normalizePseudo(p.name) === norm);
    if (fallback && typeof fallback.tdc === "number" && fallback.tdc > 0) {
      return Math.floor(fallback.tdc);
    }
    return null;
  }

  function estimateHuntDurationSec(areaVal) {
    const cleanArea = Math.max(0, Number(areaVal) || 0);
    if (cleanArea <= 0) return 0;

    const benchmarks = readJsonArray(STORAGE_KEYS.huntBenchmarks);
    const validBench = benchmarks.filter((b) => b && Number(b.area) > 0 && Number(b.durationSec) > 0);
    if (validBench.length > 0) {
      const nearest = validBench
        .slice()
        .sort((a, b) => Math.abs(Number(a.area) - cleanArea) - Math.abs(Number(b.area) - cleanArea))[0];
      return Math.max(60, Math.round((cleanArea / Number(nearest.area)) * Number(nearest.durationSec)));
    }

    const history = readJsonArray(STORAGE_KEYS.huntHistory).filter(
      (h) => h && Number(h.area) > 0 && Number(h.firstSeenAt || h.detectedAt) > 0 && Number(h.finishedAt || h.arrivalAt) > 0
    );
    if (history.length > 0) {
      const h0 = history[0];
      const dur0 = Math.max(60, Math.round((Number(h0.finishedAt || h0.arrivalAt) - Number(h0.firstSeenAt || h0.detectedAt)) / 1000));
      return Math.max(60, Math.round((cleanArea / Number(h0.area)) * dur0));
    }

    return Math.round(82000 + cleanArea * 4.5);
  }

  function getAttackSentAnts(attackItem) {
    if (!attackItem || typeof attackItem !== "object") return 0;
    const direct = Number(attackItem.ants) || 0;
    if (direct > 0) return Math.floor(direct);

    if (Array.isArray(attackItem.troops) && attackItem.troops.length) {
      const fromTroops = attackItem.troops.reduce(
        (sum, t) => sum + (Number(t && t.quantity) || 0),
        0
      );
      if (fromTroops > 0) return Math.floor(fromTroops);
    }

    const fallbackText = String(attackItem.rawText || attackItem.arrivalLabel || "");
    const m = fallbackText.match(/([\d\s\u00a0.,]+)\s+fourmis?\b/i);
    if (m) {
      return Math.floor(parseFrInt(m[1]) || 0);
    }
    return 0;
  }

  function simulateTimeline(nowMs = Date.now(), extraHunts = [], untilMs = Infinity, extraAttacks = []) {
    const running = new Map();
    const getRun = (pseudo) => {
      const k = normalizePseudo(pseudo);
      if (!k) return null;
      if (!running.has(k)) running.set(k, getPlayerTdc(pseudo));
      return running.get(k);
    };

    const events = [];
    const seen = new Set();

    getAllAllianceAttacks(nowMs).forEach((a) =>
      events.push({ kind: "attack", at: Number(a.arrivalAt || 0), item: a })
    );
    (extraAttacks || []).forEach((a) =>
      events.push({ kind: "attack", at: Number(a.arrivalAt || 0), item: a })
    );

    getAllActiveHunts(nowMs).concat(extraHunts || []).forEach((h) => {
      const k = String(h.sig || h.id);
      if (seen.has(k)) return;
      seen.add(k);
      events.push({ kind: "hunt", at: Number(h.arrivalAt || 0), item: h });
    });

    const eligibleEvents = events.filter((ev) => Number.isFinite(ev.at) && ev.at <= untilMs);
    eligibleEvents.sort((x, y) => x.at - y.at);

    const attacks = new Map();
    const hunts = new Map();

    for (const ev of eligibleEvents) {
      if (ev.kind === "attack") {
        const a = ev.item;
        const ants = Math.max(0, getAttackSentAnts(a));
        const tBefore = getRun(a.target);
        const aBefore = getRun(a.attacker);

        const { willFail, failReason, ratioPct, maxSteal20, taken } = evaluateAttackOutcome(tBefore, aBefore, ants);

        const tAfter = tBefore != null ? Math.max(0, tBefore - taken) : null;
        const aAfter = aBefore != null ? aBefore + taken : null;

        if (tBefore != null) running.set(normalizePseudo(a.target), tAfter);
        if (aBefore != null) running.set(normalizePseudo(a.attacker), aAfter);

        attacks.set(String(a.sig || a.id), {
          item: a,
          ants,
          taken,
          maxSteal20,
          willFail,
          failReason,
          ratioPct,
          target: { before: tBefore, after: tAfter },
          attacker: { before: aBefore, after: aAfter }
        });
      } else {
        const h = ev.item;
        const gain = Math.max(0, Number(h.area) || 0);
        const before = getRun(h.player);
        const after = before != null ? before + gain : null;
        if (before != null) running.set(normalizePseudo(h.player), after);
        hunts.set(String(h.sig || h.id), { item: h, gain, before, after });
      }
    }

    return { at: nowMs, attacks, hunts, finalTdc: running };
  }

  function evaluateSafeAttackTake(targetPseudo, attackerPseudo, availableAnts, arrivalAt) {
    const now = Date.now();
    const targetKey = normalizePseudo(targetPseudo);
    const attackerKey = normalizePseudo(attackerPseudo);
    const ants = Math.max(0, Math.floor(Number(availableAnts) || 0));
    if (!targetKey || !attackerKey || !ants || !arrivalAt || arrivalAt <= now) {
      return { ready: false, reason: "Renseigne ton armée et vérifie les données d'attaque." };
    }

    const directTargetTdc = getPlayerTdc(targetPseudo);
    const directAttackerTdc = getPlayerTdc(attackerPseudo);
    const beforeArrival = simulateTimeline(now, [], arrivalAt - 1);
    const targetAtArrival = beforeArrival.finalTdc.has(targetKey) && beforeArrival.finalTdc.get(targetKey) > 0
      ? beforeArrival.finalTdc.get(targetKey)
      : directTargetTdc;
    const attackerAtArrival = beforeArrival.finalTdc.has(attackerKey) && beforeArrival.finalTdc.get(attackerKey) > 0
      ? beforeArrival.finalTdc.get(attackerKey)
      : directAttackerTdc;

    if (!(targetAtArrival > 0) || !(attackerAtArrival > 0)) {
      return { ready: false, reason: "TDC de la cible ou de l'attaquant indisponible." };
    }

    if (targetKey === attackerKey) {
      const maxTake = Math.min(ants, Math.floor(targetAtArrival * 0.2));
      return {
        ready: true,
        maxTake,
        targetAtArrival,
        attackerAtArrival,
        theoreticalMax: maxTake,
        constrained: false,
        reason: "Simulation sur ton propre compte (100%)"
      };
    }

    const ratio = targetAtArrival / attackerAtArrival;
    if (ratio < 0.5 || ratio > 3) {
      return {
        ready: false,
        outOfRange: true,
        ratioPct: Math.round(ratio * 100),
        reason: `Hors règle 50%–300% à l'arrivée (${Math.round(ratio * 100)}%).`
      };
    }

    const theoreticalMax = Math.min(ants, Math.floor(targetAtArrival * 0.2));
    if (theoreticalMax <= 0) {
      return { ready: true, maxTake: 0, targetAtArrival, attackerAtArrival, reason: "Prise maximale déjà nulle." };
    }

    const baseline = simulateTimeline(now);
    const baselineBySig = baseline.attacks;
    const isSafe = (take) => {
      const candidate = {
        id: "fmz_live_attack_preview",
        sig: "fmz_live_attack_preview",
        type: "attack",
        attacker: playerDisplayName(attackerPseudo),
        target: playerDisplayName(targetPseudo),
        ants: take,
        arrivalAt,
        active: true
      };
      const projected = simulateTimeline(now, [], Infinity, [candidate]);
      const own = projected.attacks.get("fmz_live_attack_preview");
      if (!own || own.willFail || own.taken > take) return false;

      for (const [sig, oldEval] of baselineBySig.entries()) {
        if (Number(oldEval.item && oldEval.item.arrivalAt || 0) < arrivalAt) continue;
        const nextEval = projected.attacks.get(sig);
        if (oldEval && !oldEval.willFail && nextEval && nextEval.willFail) return false;
      }
      return true;
    };

    let low = 0;
    let high = theoreticalMax;
    while (low < high) {
      const mid = Math.ceil((low + high) / 2);
      if (isSafe(mid)) low = mid;
      else high = mid - 1;
    }

    return {
      ready: true,
      maxTake: low,
      targetAtArrival,
      attackerAtArrival,
      theoreticalMax,
      constrained: low < theoreticalMax,
      reason: low < theoreticalMax
        ? "Limite réduite pour préserver les autres attaques."
        : "Aucune autre attaque connue n'est compromise."
    };
  }

  // Attaques connues qui réussissaient et qui échoueraient si on lance cette attaque (ants fourmis vers targetPseudo)
  function findAttacksBrokenBy(targetPseudo, attackerPseudo, ants, arrivalAt) {
    if (!(ants > 0) || !arrivalAt) return [];
    const now = Date.now();
    const baseline = simulateTimeline(now).attacks;
    const candidate = {
      id: "fmz_live_attack_preview",
      sig: "fmz_live_attack_preview",
      type: "attack",
      attacker: playerDisplayName(attackerPseudo),
      target: playerDisplayName(targetPseudo),
      ants,
      arrivalAt,
      active: true
    };
    const projected = simulateTimeline(now, [], Infinity, [candidate]).attacks;
    const broken = [];
    baseline.forEach((oldEval, sig) => {
      const next = projected.get(sig);
      if (oldEval && !oldEval.willFail && next && next.willFail) {
        broken.push({ item: oldEval.item, reason: next.failReason });
      }
    });
    return broken.sort((a, b) => Number(a.item.arrivalAt || 0) - Number(b.item.arrivalAt || 0));
  }

  // ---- Historique local (30 jours) pour la page « Stats alliance » ----
  // Le script ne garde que les mouvements en cours : chaque chasse / attaque / convoi vu est donc
  // enregistré ici dès qu'il apparaît, et compte dans les stats une fois arrivé.
  const HISTORY_DAYS = 30;
  let lastHistoryRecordAt = 0;

  function readAllianceHistory() {
    try {
      const h = JSON.parse(localStorage.getItem(STORAGE_KEYS.allianceHistory) || "null");
      if (h && typeof h === "object" && h.events && typeof h.events === "object") return h;
    } catch (e) {}
    return { since: Date.now(), events: {} };
  }

  // ---- Doublons d'attaques / chasses ----
  // La signature d'un mouvement contient la minute d'arrivée : quand l'heure d'arrivée relue bouge d'une minute
  // (compte à rebours arrondi), le même mouvement reçoit une nouvelle signature et serait compté plusieurs fois.
  // Deux événements « identiques » (même type, même joueur, même cible et même nombre de fourmis pour une attaque ;
  // même joueur et même surface pour une chasse) qui arrivent à moins de 3 min d'écart sont donc un seul mouvement.
  const HISTORY_DUP_WINDOW_MS = 3 * 60 * 1000;
  const HISTORY_BACKUP_KEY = "fmz_alliance_history_backup_v1";
  let historyDedupedOnce = false;

  function historyDupKey(e) {
    if (!e) return "";
    if (e.k === "a") return "a|" + normalizePseudo(e.p) + "|" + normalizePseudo(e.t) + "|" + (Number(e.n) || 0);
    if (e.k === "h") return "h|" + normalizePseudo(e.p) + "|" + (Number(e.v) || 0);
    return "";
  }

  // Retire des événements déjà enregistrés les doublons d'un même mouvement. Renvoie le nombre retiré.
  function dedupeHistoryEvents(ev) {
    const groups = new Map();
    Object.keys(ev).forEach((id) => {
      const key = historyDupKey(ev[id]);
      if (!key) return;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(id);
    });
    let removed = 0;
    groups.forEach((ids) => {
      if (ids.length < 2) return;
      ids.sort((x, y) => Number(ev[x].at) - Number(ev[y].at));
      let keep = null;
      ids.forEach((id) => {
        if (keep && Number(ev[id].at) - Number(ev[keep].at) <= HISTORY_DUP_WINDOW_MS) {
          const k = ev[keep];
          const d = ev[id];
          // on garde la copie dont le résultat est connu
          if (k.k === "a" && k.u && !d.u) { k.f = d.f; k.u = d.u; k.v = d.v; }
          delete ev[id];
          removed++;
        } else {
          keep = id;
        }
      });
    });
    return removed;
  }

  // Remise à zéro de l'historique des stats (chassé, floods, attaques, convois…). Une copie de sécurité de l'ancien
  // historique est gardée dans le stockage local (clé HISTORY_BACKUP_KEY) au cas où.
  function resetAllianceHistory() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.allianceHistory);
      if (raw) localStorage.setItem(HISTORY_BACKUP_KEY, raw);
    } catch (e) {}
    try {
      localStorage.setItem(STORAGE_KEYS.allianceHistory, JSON.stringify({ since: Date.now(), events: {} }));
    } catch (e) {}
    historyRev++;
    lastHistoryRecordAt = 0;
  }

  // Remise à zéro automatique, une seule fois par navigateur : change la valeur de HISTORY_RESET_TOKEN dans une
  // prochaine version pour forcer une nouvelle remise à zéro chez tous les joueurs (anciennes données faussées).
  const HISTORY_RESET_TOKEN = "2026-12-12-a";
  const HISTORY_RESET_TOKEN_KEY = "fmz_alliance_history_reset_token_v1";
  let historyResetChecked = false;
  function applyHistoryResetOnce() {
    try {
      if (localStorage.getItem(HISTORY_RESET_TOKEN_KEY) === HISTORY_RESET_TOKEN) return;
      localStorage.setItem(HISTORY_RESET_TOKEN_KEY, HISTORY_RESET_TOKEN); // d'abord : un autre onglet ne le refera pas
      if (localStorage.getItem(STORAGE_KEYS.allianceHistory)) resetAllianceHistory();
    } catch (e) {}
  }

  function recordAllianceHistory(force = false) {
    const now = Date.now();
    if (!force && now - lastHistoryRecordAt < 4000) return;
    lastHistoryRecordAt = now;
    if (!historyResetChecked) { historyResetChecked = true; applyHistoryResetOnce(); }
    const hist = readAllianceHistory();
    const ev = hist.events;
    let changed = false;

    // Nettoyage des doublons déjà enregistrés (une fois par chargement de page) ; copie de sécurité avant la première suppression
    if (!historyDedupedOnce) {
      historyDedupedOnce = true;
      let raw = null;
      try { raw = localStorage.getItem(STORAGE_KEYS.allianceHistory); } catch (e) {}
      const removed = dedupeHistoryEvents(ev);
      if (removed > 0) {
        changed = true;
        try { if (raw && !localStorage.getItem(HISTORY_BACKUP_KEY)) localStorage.setItem(HISTORY_BACKUP_KEY, raw); } catch (e) {}
        try { console.info("[LDDLP] Historique : " + removed + " doublon(s) d'attaques / chasses retiré(s)."); } catch (e) {}
      }
    }

    // Événements vus pendant ce passage (sert à retirer ceux qui ont disparu avant leur arrivée)
    const live = new Set();
    const findSame = (e) => {
      const key = historyDupKey(e);
      if (!key) return null;
      for (const oid of Object.keys(ev)) {
        const o = ev[oid];
        if (historyDupKey(o) === key && Math.abs(Number(o.at) - Number(e.at)) <= HISTORY_DUP_WINDOW_MS) return oid;
      }
      return null;
    };

    // Un événement encore à venir est mis à jour ; une fois arrivé, il est figé.
    const upsert = (id, e) => {
      if (!ev[id]) {
        const same = findSame(e);
        if (same) id = same; // même mouvement sous une autre signature : on ne le compte pas deux fois
      }
      live.add(id);
      const old = ev[id];
      if (old && Number(old.at) <= now) return;
      if (old && JSON.stringify(old) === JSON.stringify(e)) return;
      ev[id] = e;
      changed = true;
    };

    // Chasses terminées déjà archivées par le script
    readJsonArray(STORAGE_KEYS.huntHistory).forEach((h) => {
      if (!h) return;
      const at = Number(h.finishedAt || h.arrivalAt || 0);
      if (!at || at > now || !(Number(h.area) > 0)) return;
      const id = "h:" + String(h.sig || h.id);
      if (ev[id]) return;
      const hev = { k: "h", p: playerDisplayName(h.player), v: Math.floor(Number(h.area)), at };
      if (findSame(hev)) return; // déjà compté sous une autre signature
      ev[id] = hev;
      changed = true;
    });

    getAllActiveHunts(now).forEach((h) => {
      const at = Number(h.arrivalAt || 0);
      if (!at || !(Number(h.area) > 0)) return;
      upsert("h:" + String(h.sig || h.id), { k: "h", p: playerDisplayName(h.player), v: Math.floor(Number(h.area)), at });
    });

    const chains = getTdcChains();
    getAllAllianceAttacks(now).forEach((a) => {
      const at = Number(a.arrivalAt || 0);
      if (!at) return;
      const r = chains.attacks.get(String(a.sig || a.id));
      const known = !!(r && r.target && r.target.before != null && r.target.before > 0);
      upsert("a:" + String(a.sig || a.id), {
        k: "a",
        p: playerDisplayName(a.attacker),
        t: playerDisplayName(a.target),
        n: Math.max(0, getAttackSentAnts(a)),
        at,
        f: known && r.willFail ? 1 : 0,
        u: known ? 0 : 1,
        v: known && !r.willFail ? Math.floor(r.taken || 0) : 0
      });
    });

    const liveConvoyIds = new Set();
    dedupeConvoyList(readJsonArray(STORAGE_KEYS.movements)).forEach((m) => {
      if (!m || m.type !== "convoy") return;
      const at = Number(m.arrivalAt || 0);
      if (!at) return;
      liveConvoyIds.add("c:" + convoyDedupeKey(m));
      upsert("c:" + convoyDedupeKey(m), {
        k: "c",
        p: playerDisplayName((m.from && m.from.name) || m.createdBy || ""),
        t: playerDisplayName((m.to && m.to.name) || ""),
        w: Number(m.wood) || 0,
        n: Number(m.apples) || 0,
        at
      });
    });

    // Convois pas encore arrivés qui ne sont plus dans la liste (doublons ingérés avant correctif) : retirés.
    // Les convois arrivés restent figés dans l'historique.
    Object.keys(ev).forEach((id) => {
      if (id.startsWith("c:") && Number(ev[id].at) > now && !liveConvoyIds.has(id)) { delete ev[id]; changed = true; }
    });

    // Attaques / chasses pas encore arrivées qui ne sont plus listées (signature changée, attaque annulée) : retirées
    Object.keys(ev).forEach((id) => {
      if ((id.startsWith("a:") || id.startsWith("h:")) && Number(ev[id].at) > now && !live.has(id)) { delete ev[id]; changed = true; }
    });

    const limit = now - (HISTORY_DAYS + 1) * 86400000;
    Object.keys(ev).forEach((id) => {
      if (Number(ev[id].at) < limit) { delete ev[id]; changed = true; }
    });

    if (changed) {
      historyRev++;
      try { localStorage.setItem(STORAGE_KEYS.allianceHistory, JSON.stringify(hist)); } catch (e) {}
    }
  }

  const ALLIANCE_STATS_TABS = [
    { key: "tdc", label: "📊 TDC", title: "TDC total de l'alliance", unit: " cm²", color: "#2dd4bf", chart: true },
    { key: "hunts", label: "🏹 Chassé", title: "Total terrain chassé", unit: " cm²", color: "#34d399" },
    { key: "atk_ok", label: "✅ Réussies", title: "Attaques réussies", unit: "", color: "#38bdf8" },
    { key: "atk_fail", label: "❌ Échouées", title: "Attaques échouées", unit: "", color: "#f87171" },
    { key: "flood", label: "🌊 Floods", title: "TDC pris par les floods", unit: " cm²", color: "#a78bfa" },
    { key: "cv_sent", label: "🚚 Envoyés", title: "Ressources envoyées en convoi", unit: " ress.", color: "#fbbf24" },
    { key: "cv_recv", label: "📦 Reçus", title: "Ressources reçues par convoi", unit: " ress.", color: "#fb923c" },
    { key: "workers", label: "👷 Ouvrières", title: "Nombre d'ouvrières", unit: "", color: "#f59e0b", profile: true },
    { key: "va", label: "⚡ VA", title: "Vitesse d'attaque (niveau)", unit: "", color: "#22d3ee", profile: true }
  ];

  // Classements issus des profils (page Reine / Laboratoire), pas de l'historique des mouvements
  function computeProfileRanking(tabKey, now = Date.now()) {
    const profiles = readPlayerProfilesMap();
    const knownKeys = getKnownAllianceKeys();
    const useKnown = knownKeys && knownKeys.size > 0;
    const rows = [];
    Object.keys(profiles).forEach((key) => {
      if (useKnown && !knownKeys.has(key)) return;
      const prof = profiles[key];
      if (!prof) return;
      const name = playerDisplayName(prof.pseudo || key);
      let value = null;
      if (tabKey === "workers") {
        value = prof.workers != null && Number.isFinite(Number(prof.workers)) && Number(prof.workers) > 0 ? Number(prof.workers) : null;
      } else {
        value = getPlayerAttackSpeed(name);
      }
      if (value == null) return;
      rows.push({ name, value });
    });
    rows.sort((a, b) => b.value - a.value);
    return { rows, since: now, wood: 0, apples: 0 };
  }

  function computeAllianceStats(tabKey, now = Date.now(), days = HISTORY_DAYS) {
    if (tabKey === "workers" || tabKey === "va") return computeProfileRanking(tabKey, now);
    const hist = readAllianceHistory();
    const from = now - days * 86400000;
    const knownKeys = getKnownAllianceKeys();
    const useKnown = knownKeys && knownKeys.size > 0;
    const totals = new Map();
    let events = 0;
    let woodTotal = 0;
    let applesTotal = 0;
    const add = (name, val) => {
      const key = normalizePseudo(name);
      if (!key || !(val > 0)) return;
      if (useKnown && !knownKeys.has(key)) return;
      const cur = totals.get(key) || { name: playerDisplayName(name), value: 0 };
      cur.value += val;
      totals.set(key, cur);
    };
    Object.values(hist.events).forEach((e) => {
      const at = Number(e.at);
      if (!(at <= now && at >= from)) return;
      events++;
      if (tabKey === "hunts" && e.k === "h") add(e.p, e.v);
      else if (tabKey === "atk_ok" && e.k === "a" && !e.u && !e.f) add(e.p, 1);
      else if (tabKey === "atk_fail" && e.k === "a" && e.f) add(e.p, 1);
      else if (tabKey === "flood" && e.k === "a" && !e.u && !e.f) add(e.p, e.v);
      else if ((tabKey === "cv_sent" || tabKey === "cv_recv") && e.k === "c") {
        // Quantité de ressources transportées (bois + pommes), pas le nombre de convois
        const wood = Math.max(0, Number(e.w) || 0);
        const apples = Math.max(0, Number(e.n) || 0);
        const who = tabKey === "cv_sent" ? e.p : e.t;
        const key = normalizePseudo(who);
        if (key && (!useKnown || knownKeys.has(key))) {
          woodTotal += wood;
          applesTotal += apples;
        }
        add(who, wood + apples);
      }
    });
    return {
      rows: Array.from(totals.values()).sort((a, b) => b.value - a.value),
      since: Number(hist.since) || now,
      wood: woodTotal,
      apples: applesTotal
    };
  }

  function allianceStatsHeadHtml(activeKey) {
    const tabsHtml = ALLIANCE_STATS_TABS.map((t) =>
      `<button class="fmz-gb-tab ${t.key === activeKey ? "active" : ""}" data-ap-tab="${t.key}" type="button">${t.label}</button>`
    ).join("");
    return `
      <div class="fmz-gb-head">
        <b>📈 Stats alliance ${OWN_ALLIANCE_TAG}</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-ap-reset" class="fmz-gb-btn" type="button" title="Remettre à zéro l'historique des stats (chassé, floods, attaques, convois)">🗑️</button>
          <button id="fmz-gb-ap-close" class="fmz-gb-btn" type="button" title="Réduire">Réduire ▾</button>
        </div>
      </div>
      <div class="fmz-gb-status-bar">
        ${renderSyncStatusHtml()}
        <a class="fmz-gb-link" href="${esc(SHORTCUT_LINKS.membersUrl)}">📋 Membres ${OWN_ALLIANCE_TAG}</a>
      </div>
      <div class="fmz-gb-tabs fmz-ap-tabs">${tabsHtml}</div>`;
  }

  function allianceStatsPeriodHtml() {
    return `<div class="fmz-ap-period">${[[1, "1 j"], [7, "7 j"], [30, "30 j"]].map(([d, l]) =>
      `<button class="fmz-ap-per ${allianceStatsPeriod === d ? "active" : ""}" data-ap-period="${d}" type="button">${l}</button>`
    ).join("")}</div>`;
  }

  function allianceStatsPeriodLabel() {
    return allianceStatsPeriod === 1 ? "dernières 24 h" : `${allianceStatsPeriod} derniers jours`;
  }

  // ---- Onglet « TDC » : courbe du TDC total + gains par joueur (données de l'historique du Worker) ----
  function fmtCompactNum(n) {
    const a = Math.abs(n);
    const f = (v, u) => (Math.round(v * 100) / 100).toLocaleString("fr-FR") + u;
    if (a >= 1e12) return f(n / 1e12, " T");
    if (a >= 1e9) return f(n / 1e9, " G");
    if (a >= 1e6) return f(n / 1e6, " M");
    if (a >= 1e3) return f(n / 1e3, " k");
    return String(Math.round(n));
  }
  function fmtSignedNum(n) {
    const r = Math.round(n);
    return (r > 0 ? "+" : r < 0 ? "−" : "") + formatNumber(Math.abs(r));
  }
  function fmtSignedPct(p) {
    return (p > 0 ? "+" : p < 0 ? "−" : "") + Math.abs(p).toLocaleString("fr-FR", { maximumFractionDigits: 2 }) + " %";
  }
  function fmtStatsDateTime(ts) {
    return new Date(ts).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
  }

  async function fetchTdcHist(range, force = false) {
    const c = tdcHistCache[range] || (tdcHistCache[range] = { at: 0, data: null, loading: false, error: "" });
    if (c.loading) return;
    if (!force && Date.now() - c.at < (c.data ? 60000 : 15000)) return;
    if (!WORKER_CONFIG.enabled) { c.error = "Mode local : pas d'historique partagé."; c.at = Date.now(); return; }
    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (!baseUrl) { c.error = "URL du Worker manquante."; c.at = Date.now(); return; }
    c.loading = true;
    try {
      let token = await ensureWorkerToken(baseUrl, false);
      if (!token) {
        c.error = "Connexion requise.";
      } else {
        const ranks = readRankMap();
        const hunters = Object.keys(ranks).filter((k) => String((ranks[k] && ranks[k].tag) || "").toUpperCase() === "C");
        const url = `${baseUrl}/api/tdchist?range=${range}&hunters=${encodeURIComponent(hunters.join(","))}`;
        let res = await httpJsonRequest("GET", url, undefined, token);
        if (!res.ok && res.status === 401) {
          setStoredToken("");
          token = await ensureWorkerToken(baseUrl, true);
          if (token) res = await httpJsonRequest("GET", url, undefined, token);
        }
        if (res.ok && res.data && Array.isArray(res.data.series) && res.data.series.length) {
          c.data = res.data;
          c.error = "";
        } else {
          c.error = (res && res.error) || "Historique indisponible.";
        }
      }
    } catch (e) {
      c.error = "Erreur réseau.";
    } finally {
      c.at = Date.now();
      c.loading = false;
      tdcHistRev++;
      renderGlobalBubble(true);
    }
  }

  const TDC_CHART = { W: 320, H: 170, L: 8, R: 8, T: 16, B: 22 };

  function buildTdcChartSvg(d, color) {
    const { W, H, L, R, T, B } = TDC_CHART;
    const pts = d.series;
    const t0 = d.from;
    const t1 = d.now;
    const vals = pts.map((p) => p[1]);
    const dataLo = Math.min(...vals);
    const dataHi = Math.max(...vals);
    let lo = dataLo;
    let hi = dataHi;
    if (hi === lo) {
      const pad = Math.max(1, hi * 0.01);
      lo -= pad; hi += pad;
    } else {
      const pad = (hi - lo) * 0.12;
      lo -= pad; hi += pad;
    }
    const x = (t) => L + ((Math.min(Math.max(t, t0), t1) - t0) / Math.max(1, t1 - t0)) * (W - L - R);
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    let line = `M${x(pts[0][0]).toFixed(1)} ${y(pts[0][1]).toFixed(1)}`;
    for (let i = 1; i < pts.length; i++) {
      line += ` H${x(pts[i][0]).toFixed(1)} V${y(pts[i][1]).toFixed(1)}`;
    }
    if (pts.length === 1) line += ` H${(W - R).toFixed(1)}`;
    const lastX = pts.length === 1 ? W - R : x(pts[pts.length - 1][0]);
    const area = `${line} V${H - B} H${x(pts[0][0]).toFixed(1)} Z`;
    const fmtT = (t) => d.range === 1
      ? new Date(t).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })
      : new Date(t).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
    const grid = [0.25, 0.5, 0.75].map((f) => {
      const gy = (T + f * (H - T - B)).toFixed(1);
      return `<line x1="${L}" x2="${W - R}" y1="${gy}" y2="${gy}" stroke="rgba(148,163,184,.14)" stroke-width="1"/>`;
    }).join("");
    return `
      <svg viewBox="0 0 ${W} ${H}" width="100%" data-tdc-chart="1" data-lo="${lo}" data-hi="${hi}" style="display:block;cursor:pointer" role="img" aria-label="Courbe du TDC total">
        ${grid}
        <path d="${area}" fill="${color}" fill-opacity="0.16" stroke="none"/>
        <path d="${line}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
        <circle cx="${lastX.toFixed(1)}" cy="${y(pts[pts.length - 1][1]).toFixed(1)}" r="3" fill="${color}"/>
        <text x="${L}" y="11" fill="#94a3b8" font-size="9">${esc(fmtCompactNum(dataHi))}</text>
        <text x="${L}" y="${H - B - 4}" fill="#94a3b8" font-size="9">${esc(fmtCompactNum(dataLo))}</text>
        <text x="${L}" y="${H - 6}" fill="#94a3b8" font-size="9">${esc(fmtT(pts[0][0]))}</text>
        <text x="${W - R}" y="${H - 6}" fill="#94a3b8" font-size="9" text-anchor="end">${d.range === 1 ? "maintenant" : esc(fmtT(t1))}</text>
        <line class="fmz-tdc-cur" x1="0" x2="0" y1="${T}" y2="${H - B}" stroke="#e2e8f0" stroke-width="1" stroke-dasharray="3 3" visibility="hidden"/>
        <circle class="fmz-tdc-dot" cx="0" cy="0" r="4" fill="#fff" stroke="${color}" stroke-width="2" visibility="hidden"/>
      </svg>`;
  }

  // Tap sur la courbe : valeur du TDC total à cet instant (sans redessiner la carte)
  function handleTdcChartTap(ev, svg) {
    const c = tdcHistCache[allianceStatsPeriod];
    const d = c && c.data;
    if (!d || !d.series || !d.series.length) return;
    const { W, L, R, T, H, B } = TDC_CHART;
    const rect = svg.getBoundingClientRect();
    const vx = ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W;
    const frac = Math.min(1, Math.max(0, (vx - L) / (W - L - R)));
    const t = d.from + frac * (d.now - d.from);
    let v = d.series[0][1];
    for (const p of d.series) {
      if (p[0] <= t) v = p[1];
      else break;
    }
    const lo = Number(svg.getAttribute("data-lo"));
    const hi = Number(svg.getAttribute("data-hi"));
    const cx = L + frac * (W - L - R);
    const cy = T + (1 - (v - lo) / Math.max(1e-9, hi - lo)) * (H - T - B);
    const line = svg.querySelector(".fmz-tdc-cur");
    const dot = svg.querySelector(".fmz-tdc-dot");
    if (line) { line.setAttribute("x1", cx.toFixed(1)); line.setAttribute("x2", cx.toFixed(1)); line.setAttribute("visibility", "visible"); }
    if (dot) { dot.setAttribute("cx", cx.toFixed(1)); dot.setAttribute("cy", cy.toFixed(1)); dot.setAttribute("visibility", "visible"); }
    const tip = document.getElementById("fmz-tdc-tip");
    if (tip) tip.textContent = `${fmtStatsDateTime(t)} · ${formatNumber(v)} cm²`;
  }

  let tdcHunterTab = "";

  // Chasses sous la courbe : rentrées de TDC hors attaques, connues ou inexpliquées
  function buildTdcHuntsHtml(d) {
    const box = (body) => `<div class="fmz-gb-sec hunt"><div class="fmz-gb-sec-title" style="cursor:default;margin-bottom:6px">🏹 Chasses</div>${body}</div>`;
    if (!Array.isArray(d.hunters)) return box(`<div class="fmz-gb-empty">Déploie le nouveau worker.js pour voir les chasses.</div>`);
    if (!d.hunters.length) return box(`<div class="fmz-gb-empty">Aucun chasseur (grade C) trouvé : ouvre la page des membres de l'alliance.</div>`);
    const sum = (list, known) => list.filter((g) => g[2] === known).reduce((t, g) => t + g[1], 0);
    const plus = (n) => `+${formatNumber(n)}`;
    const line = (label, known, unknown, other = "❓ Inexpliqué") => `<div class="fmz-gb-row"><div class="fmz-gb-row-top"><b>${label}</b><b>${plus(known + unknown)} cm²</b></div><div class="fmz-gb-sub" style="white-space:normal">✅ Chasse connue ${plus(known)} · ${other} ${plus(unknown)}</div></div>`;
    const other = (h) => h.script === false ? "🔎 Chasse probable" : "❓ Inexpliqué";
    const cur = d.hunters.find((h) => h.key === tdcHunterTab);
    const btn = (key, label) => `<button type="button" class="fmz-gb-btn${(cur ? cur.key : "") === key ? " primary" : ""}" data-tdc-hunter="${esc(key)}">${esc(label)}</button>`;
    const tabs = `<div style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px">${btn("", "Tous")}${d.hunters.map((h) => btn(h.key, h.name)).join("")}</div>`;
    if (cur) {
      const rows = cur.gains.slice(0, 20).map((g) => `<div class="fmz-gb-row"><div class="fmz-gb-row-top"><span>${fmtStatsDateTime(g[0])} · ${g[2] ? "✅ Chasse connue" : other(cur)}</span><b>${plus(g[1])}</b></div></div>`).join("");
      return box(`${tabs}${line(esc(cur.name), sum(cur.gains, 1), sum(cur.gains, 0), other(cur))}${rows || `<div class="fmz-gb-empty">Aucune rentrée sur la période.</div>`}<div class="fmz-gb-hint">Relevés depuis le ${fmtStatsDateTime(Math.max(cur.since, d.from))}${cur.gains.length > 20 ? " · 20 dernières affichées" : ""}</div>`);
    }
    const all = d.hunters.flatMap((h) => h.gains);
    const known = sum(all, 1), unknown = sum(all, 0);
    const delta = d.total - d.baseTotal;
    return box(tabs
      + d.hunters.map((h) => line(esc(h.name), sum(h.gains, 1), sum(h.gains, 0), other(h))).join("")
      + line("Total des chasseurs", known, unknown, "❓ Inexpliqué ou probable")
      + `<div class="fmz-gb-lbl">Contrôle avec le TDC de l'alliance</div><div class="fmz-gb-row">Variation de l'alliance : <b>${fmtSignedNum(delta)} cm²</b><br>Écart avec les chasses : <b>${fmtSignedNum(delta - known - unknown)} cm²</b></div>`
      + `<div class="fmz-gb-hint">L'écart vient des attaques avec l'extérieur, des autres joueurs, des arrivées ou départs et des relevés manquants.</div>`);
  }

  function buildTdcStatsPageHtml(tab, now) {
    const range = allianceStatsPeriod;
    fetchTdcHist(range);
    const c = tdcHistCache[range];
    const d = c && c.data;
    const head = allianceStatsHeadHtml(tab.key) + allianceStatsPeriodHtml();
    if (!d) {
      const msg = c && c.error && !c.loading
        ? `⚠️ ${esc(c.error)} Réessaie dans un instant.`
        : "Chargement de l'historique…";
      return `${head}<div class="fmz-gb-empty">${msg}</div>`;
    }

    const delta = d.total - d.baseTotal;
    const pct = d.baseTotal > 0 ? (delta / d.baseTotal) * 100 : 0;
    const colorOf = (n) => (n > 0 ? "#34d399" : n < 0 ? "#f87171" : "#94a3b8");
    const rows = Array.isArray(d.gains) ? d.gains : [];
    const effChanged = d.joined > 0 || d.left > 0 || d.baseCount !== d.count;
    const avg = d.count ? Math.round(d.total / d.count) : 0;

    const summary = `
      <div class="fmz-gb-summary">
        <b>${tab.title}</b> · ${allianceStatsPeriodLabel()}<br>
        Total : <b>${formatNumber(d.total)} cm²</b> · ${d.count} membre(s) · moy. ${formatNumber(avg)}<br>
        Variation : <b style="color:${colorOf(delta)}">${fmtSignedNum(delta)} cm² (${fmtSignedPct(pct)})</b><br>
        ${effChanged && rows.length
          ? `À effectif constant : <b style="color:${colorOf(d.constGain)}">${fmtSignedNum(d.constGain)} cm² (${fmtSignedPct(d.constPct)})</b> · effectif ${d.baseCount} → ${d.count}<br>`
          : ""}
        <span style="color:#94a3b8">${d.partial
          ? `Historique disponible depuis le ${fmtStatsDateTime(d.baseAt)} (collecte en cours)`
          : `Depuis le ${fmtStatsDateTime(d.baseAt)}`}</span>
      </div>`;

    const chart = `
      <div class="fmz-tdc-chart">${buildTdcChartSvg(d, tab.color)}</div>
      <div id="fmz-tdc-tip" class="fmz-tdc-tip">Touche la courbe pour lire une valeur</div>`;

    return `
      ${head}
      ${summary}
      ${chart}
      ${buildTdcHuntsHtml(d)}`;
  }

  function buildAllianceStatsPageHtml(devUser, now) {
    const tab = ALLIANCE_STATS_TABS.find((t) => t.key === allianceStatsTab) || ALLIANCE_STATS_TABS[0];
    if (tab.chart) return buildTdcStatsPageHtml(tab, now);
    const data = computeAllianceStats(tab.key, now, allianceStatsPeriod);
    const max = data.rows.reduce((m, r) => Math.max(m, r.value), 0) || 1;
    const total = data.rows.reduce((sum, r) => sum + r.value, 0);
    const sinceTxt = new Date(data.since).toLocaleDateString("fr-FR", { day: "2-digit", month: "2-digit" });
    let profileTotalHtml = "";
    let profileNote = "";
    let emptyMsg = "Aucune donnée pour l'instant. L'historique se remplit au fil des chasses, attaques et convois vus par le script.";
    if (tab.profile) {
      const nPlayers = data.rows.length;
      if (tab.key === "va") {
        const avg = nPlayers ? total / nPlayers : 0;
        profileTotalHtml = `Moyenne : <b>${(Math.round(avg * 10) / 10).toLocaleString("fr-FR")}</b> · ${nPlayers} joueur(s) renseigné(s)`;
        profileNote = "Niveau lu dans le Laboratoire de chaque joueur qui utilise le script";
        emptyMsg = "Aucune donnée pour l'instant : chaque joueur doit ouvrir son Laboratoire.";
      } else {
        profileTotalHtml = `Total : <b>${formatNumber(total)}</b> ouvrières · ${nPlayers} joueur(s) renseigné(s)`;
        profileNote = "Nombre lu sur la page Reine de chaque joueur qui utilise le script";
        emptyMsg = "Aucune donnée pour l'instant : chaque joueur doit ouvrir sa page Reine.";
      }
    }

    const chartHtml = !data.rows.length
      ? `<div class="fmz-gb-empty">${esc(emptyMsg)}</div>`
      : data.rows.map((r, idx) => {
          const pct = Math.max(3, Math.round((r.value / max) * 100));
          return `
            <div class="fmz-ap-row">
              <div class="fmz-ap-label"><span>${idx + 1}. ${pnLinkHtml(r.name)}</span><b>${formatNumber(r.value)}${tab.unit}</b></div>
              <div class="fmz-ap-track"><div class="fmz-ap-bar" style="width:${pct}%;background:${tab.color}"></div></div>
            </div>`;
        }).join("");

    return `
      ${allianceStatsHeadHtml(tab.key)}
      ${tab.profile ? "" : allianceStatsPeriodHtml()}
      <div class="fmz-gb-summary">
        <b>${tab.title}</b>${tab.profile ? "" : ` · ${allianceStatsPeriodLabel()}`}<br>
        ${tab.profile ? profileTotalHtml : `Total : <b>${formatNumber(total)}${tab.unit}</b>`}${
          tab.key === "cv_sent" || tab.key === "cv_recv"
            ? ` <span style="color:#cbd5e1">(🪵 ${formatNumber(data.wood || 0)} · 🍎 ${formatNumber(data.apples || 0)})</span>`
            : ""
        }<br>
        <span style="color:#94a3b8">${tab.profile ? esc(profileNote) : `Historique enregistré depuis le ${sinceTxt}`}${tab.key === "atk_ok" || tab.key === "atk_fail" || tab.key === "flood" ? " · réussite calculée par la simulation du script (règle 50–300 %)" : ""}</span>
      </div>
      ${chartHtml}
    `;
  }

  function getAttackPageTargetPseudo() {
    if (!IS_ENNEMIE || !document.body) return "";
    const text = document.body.innerText || "";
    const match = text.match(/vous\s+allez\s+attaquer\s+([^\n!]+)\s*!/i);
    return match ? playerDisplayName(match[1].trim()) : "";
  }

  const ATTACK_UNIT_LABELS = [
    "jeune soldate naine", "soldate naine", "naine d'elite", "jeune soldate", "soldate", "concierge",
    "artilleuse", "artilleuse d'elite", "soldate d'elite", "tank", "tueuse", "tueuse d'elite"
  ];

  function getAttackPageArmyAnts() {
    const skipTypes = ["hidden", "submit", "button", "checkbox", "radio", "image", "reset"];
    let total = 0;
    let rowsFound = 0;
    document.querySelectorAll("tr").forEach((tr) => {
      if (tr.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock")) return;
      const first = tr.querySelector("td, th");
      if (!first || !ATTACK_UNIT_LABELS.includes(foldName(first.textContent))) return;
      rowsFound += 1;
      tr.querySelectorAll("input").forEach((el) => {
        if (el.disabled || skipTypes.includes(String(el.type || "text").toLowerCase())) return;
        total += Number(String(el.value || "").replace(/\D/g, "")) || 0;
      });
    });
    if (rowsFound > 0) return total;

    const attackButton = Array.from(document.querySelectorAll("button, input[type='submit'], input[type='button']"))
      .find((el) => /attaquer/i.test(String(el.value || el.textContent || "")));
    const scope = (attackButton && (attackButton.closest("form") || (attackButton.parentElement && attackButton.parentElement.parentElement))) || document;
    return Array.from(scope.querySelectorAll("input[type='text'], input[type='number'], input:not([type])"))
      .filter((el) => !el.disabled && el.offsetParent !== null && !el.closest(".fmz-inline, #fmz-gb-root"))
      .reduce((sum, el) => sum + (parseFrInt(el.value) || 0), 0);
  }

  function getAttackPageArrivalAt(targetPseudo) {
    const attacker = getDevUser();
    const va = getPlayerAttackSpeed(attacker);
    const travel = estimateAttackTravelSeconds(attacker, targetPseudo, va);
    return travel ? Date.now() + travel.seconds * 1000 : null;
  }

  function setupAllianceAttackLimitBubble() {
    if (!IS_ENNEMIE || !document.body) return;
    const target = getAttackPageTargetPseudo();
    if (!target || !isKnownAllianceMemberName(target)) {
      const old = document.getElementById("fmz-alliance-attack-limit");
      if (old) old.remove();
      return;
    }

    let anchor = null;
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (/aide\s+sur\s+les\s+attaques/i.test(node.nodeValue || "")) {
        anchor = node.parentElement;
        break;
      }
    }
    if (!anchor) return;

    let bubble = document.getElementById("fmz-alliance-attack-limit");
    if (!bubble) {
      bubble = document.createElement("span");
      bubble.id = "fmz-alliance-attack-limit";
      bubble.style.cssText = "display:inline-block;vertical-align:middle;margin:4px 0 4px 8px;padding:5px 9px;border:1px solid #64748b;border-radius:8px;background:#172033;color:#f8fafc;font-size:12px;line-height:1.35;font-weight:700;box-shadow:0 2px 7px rgba(0,0,0,.18);";
      anchor.insertAdjacentElement("afterend", bubble);
    }

    const paint = (state, html, title) => {
      const th = {
        ok: ["#34d399", "rgba(6,78,59,.94)"],
        bad: ["#f87171", "rgba(127,29,29,.94)"],
        warn: ["#d97706", "#172033"],
        idle: ["#64748b", "#172033"]
      }[state];
      bubble.style.borderColor = th[0];
      bubble.style.background = th[1];
      bubble.innerHTML = html;
      bubble.title = title || "";
    };

    // ---- Remplissage automatique de l'armée avec le max récupérable + bouton 50 % ----
    const unitRows = () => Array.from(document.querySelectorAll("tr")).filter((tr) => {
      if (tr.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock")) return false;
      const first = tr.querySelector("td, th");
      return first && ATTACK_UNIT_LABELS.includes(foldName(first.textContent)) && tr.querySelector("input");
    });
    const rowInput = (tr) => Array.from(tr.querySelectorAll("input")).find((el) =>
      !el.disabled && !["hidden", "submit", "button", "checkbox", "radio", "image", "reset"].includes(String(el.type || "text").toLowerCase()));
    // Fourmis disponibles sur la ligne = somme des nombres affichés dans les cellules (terrain, fourmilière, loge…)
    const rowAvailable = (tr) => Array.from(tr.cells || []).slice(1).reduce((sum, td) => {
      if (td.querySelector("input")) return sum;
      const t = (td.textContent || "").replace(/\s+/g, "");
      return /^\d+$/.test(t) ? sum + Number(t) : sum;
    }, 0);
    const setInputValue = (el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
      setter.call(el, String(v));
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    };
    const fillArmy = (amount) => {
      let remaining = Math.max(0, Math.floor(amount));
      unitRows().forEach((tr) => {
        const input = rowInput(tr);
        if (!input) return;
        const avail = rowAvailable(tr);
        const take = avail > 0 ? Math.min(avail, remaining) : 0;
        if (avail > 0) setInputValue(input, take > 0 ? take : "");
        remaining -= take;
      });
    };

    // ---- Boutons 10 % / 25 % / 50 % / 75 % / Auto (Auto = quantité maximale recommandée) ----
    let pctBar = document.getElementById("fmz-attack-pct-bar");
    if (!pctBar) {
      const old = document.getElementById("fmz-attack-half-btn");
      if (old) old.remove();
      pctBar = document.createElement("span");
      pctBar.id = "fmz-attack-pct-bar";
      pctBar.style.cssText = "display:flex;flex-wrap:wrap;gap:6px;margin:6px 0 6px 0;align-items:center;";
      [
        { label: "10 %", pct: 0.1 },
        { label: "25 %", pct: 0.25 },
        { label: "50 %", pct: 0.5 },
        { label: "75 %", pct: 0.75 },
        { label: "Auto", pct: 1 }
      ].forEach(({ label, pct }) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "fmz-attack-pct-btn";
        btn.textContent = label;
        btn.title = pct === 1
          ? "Mettre le nombre de fourmis recommandé (max récupérable sans casser les autres attaques)"
          : `Mettre ${label} du nombre de fourmis recommandé`;
        const isAuto = pct === 1;
        btn.style.cssText = "padding:6px 12px;border:1px solid " + (isAuto ? "#34d399" : "#64748b") +
          ";border-radius:8px;background:" + (isAuto ? "#064e3b" : "#172033") +
          ";color:#f8fafc;font-size:13px;font-weight:700;cursor:pointer;min-width:52px;";
        btn.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          const max = Number(bubble.dataset.fmzMax) || 0;
          if (max > 0) fillArmy(Math.max(1, Math.floor(max * pct)));
          setTimeout(update, 50);
        });
        pctBar.appendChild(btn);
      });
      bubble.insertAdjacentElement("afterend", pctBar);
    }

    const update = () => {
      const ants = getAttackPageArmyAnts();
      const arrivalAt = getAttackPageArrivalAt(target);
      const key = [target, ants, arrivalAt ? Math.floor(arrivalAt / 5000) : 0].join("|");
      if (bubble.dataset.fmzKey === key) return;
      bubble.dataset.fmzKey = key;

      if (!arrivalAt) {
        paint("warn", "🎯 VA / coordonnées manquantes<br><span style=\"font-weight:500\">Ouvre le Laboratoire et la page Membres</span>");
        return;
      }

      bubble.dataset.fmzMax = "0";
      const result = evaluateSafeAttackTake(target, getDevUser(), 1e12, arrivalAt);
      if (result.outOfRange) {
        paint(
          "bad",
          `✖ L'attaque n'arrivera pas<br><span style="font-weight:500">Cible à ${result.ratioPct} % de ton TDC (règle 50–300 %)</span>`,
          result.reason
        );
        return;
      }
      if (!result.ready) {
        paint("warn", `🎯 Calcul indisponible<br><span style="font-weight:500">${esc(result.reason)}</span>`, result.reason);
        return;
      }
      const max = result.maxTake;
      if (!(max > 0)) {
        paint("bad", "✖ Rien à prendre<br><span style=\"font-weight:500\">Prise maximale nulle</span>", result.reason);
        return;
      }

      bubble.dataset.fmzMax = String(max);
      if (!bubble.dataset.fmzAutoFilled) {
        bubble.dataset.fmzAutoFilled = "1";
        fillArmy(max);
        setTimeout(update, 50);
      }

      const broken = ants > 0 ? findAttacksBrokenBy(target, getDevUser(), ants, arrivalAt) : [];
      const brokenHtml = broken.length
        ? `<div style="margin-top:5px;padding:4px 8px;border-radius:6px;background:#7f1d1d;border:1px solid #f87171;color:#fecaca;font-weight:600">⚠️ Cette attaque fera échouer ${broken.length} autre${broken.length > 1 ? "s" : ""} attaque${broken.length > 1 ? "s" : ""} :` +
          broken.map((b) => {
            const at = Number(b.item.arrivalAt || 0);
            const hhmm = at ? new Date(at).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" }) : "";
            return `<div style="font-weight:500">• ${esc(playerDisplayName(b.item.attacker))} → ${esc(playerDisplayName(b.item.target))}${hhmm ? " (arrivée " + hhmm + ")" : ""}${b.reason ? " · " + esc(b.reason) : ""}</div>`;
          }).join("") + `</div>`
        : "";

      const head = `✔ Arrivera · Flood max = <span style="color:#6ee7b7">${formatNumber(max)} cm²</span> en 1 attaque`;
      const note = result.constrained ? "Limité pour préserver les autres attaques" : "Autres attaques préservées";
      if (ants <= 0) {
        paint("ok", `${head}<br><span style="font-weight:500">${note} · renseigne ton armée pour vérifier</span>`, result.reason);
      } else if (ants > max) {
        paint(
          "ok",
          `${head}<br><span style="display:inline-block;margin-top:4px;padding:2px 8px;border-radius:6px;background:#7f1d1d;border:1px solid #f87171;color:#fecaca">🚨 Quantité max dépassée : ${formatNumber(ants - max)} fourmis en trop</span>${brokenHtml}`,
          result.reason
        );
      } else {
        paint("ok", `${head}<br><span style="font-weight:500">Armée ${formatNumber(ants)} ≤ max · ${note}</span>${brokenHtml}`, result.reason);
      }
    };

    if (!bubble.dataset.fmzBound) {
      bubble.dataset.fmzBound = "1";
      const attackButton = Array.from(document.querySelectorAll("button, input[type='submit'], input[type='button']"))
        .find((el) => /attaquer/i.test(String(el.value || el.textContent || "")));
      const scope = attackButton ? (attackButton.closest("form") || attackButton.parentElement && attackButton.parentElement.parentElement || document) : document;
      scope.addEventListener("input", update, true);
      scope.addEventListener("change", update, true);
      document.addEventListener("click", () => setTimeout(update, 80), true);
      const timer = setInterval(() => {
        if (!document.body.contains(bubble)) {
          clearInterval(timer);
          return;
        }
        update();
      }, 1000);
    }
    update();
  }

  let tdcChainCache = { at: 0, attacks: new Map(), hunts: new Map(), finalTdc: new Map() };

  function getTdcChains() {
    const nowMs = Date.now();
    if (nowMs - tdcChainCache.at < 500) return tdcChainCache;
    tdcChainCache = simulateTimeline(nowMs);
    return tdcChainCache;
  }

  function getAttackTdcChain() {
    return getTdcChains().attacks;
  }

  // Règles d'une attaque : la cible doit faire entre 50 % et 300 % du TDC de l'attaquant, sinon l'attaque échoue ;
  // sinon l'attaquant prend au plus 20 % du TDC de la cible (et pas plus que le nombre de fourmis envoyées).
  function evaluateAttackOutcome(tBefore, aBefore, ants) {
    let willFail = false;
    let failReason = "";
    let ratioPct = null;
    if (tBefore != null && tBefore > 0 && aBefore != null && aBefore > 0) {
      ratioPct = Math.round((tBefore / aBefore) * 100);
      if (tBefore < aBefore * 0.5) {
        willFail = true;
        failReason = `cible trop petite (${ratioPct}% < 50%)`;
      } else if (tBefore > aBefore * 3) {
        willFail = true;
        failReason = `cible trop grande (${ratioPct}% > 300%)`;
      }
    }
    const maxSteal20 = tBefore != null && tBefore > 0 ? Math.floor(tBefore * 0.2) : null;
    const taken = !willFail && maxSteal20 !== null ? (ants > 0 ? Math.min(ants, maxSteal20) : maxSteal20) : 0;
    return { willFail, failReason, ratioPct, maxSteal20, taken };
  }

  function getAttackEvaluation(attackItem) {
    const chain = getAttackTdcChain().get(String((attackItem && (attackItem.sig || attackItem.id)) || ""));
    if (chain) return chain;
    const tBefore = getPlayerTdc(attackItem && attackItem.target);
    const aBefore = getPlayerTdc(attackItem && attackItem.attacker);
    const ants = Math.max(0, getAttackSentAnts(attackItem));
    const { willFail, failReason, ratioPct, maxSteal20, taken } = evaluateAttackOutcome(tBefore, aBefore, ants);
    return {
      item: attackItem,
      ants,
      taken,
      maxSteal20,
      willFail,
      failReason,
      ratioPct,
      target: { before: tBefore, after: tBefore != null ? Math.max(0, tBefore - taken) : null },
      attacker: { before: aBefore, after: aBefore != null ? aBefore + taken : null }
    };
  }

  function getAttackTdcSummary(attackItem) {
    const ev = getAttackEvaluation(attackItem);
    const baseTdc = ev.target.before;
    if (!baseTdc || baseTdc <= 0) {
      return {
        hasTdc: false,
        hasAnts: ev.ants > 0,
        beforeTdc: null,
        afterTdc: null,
        sentAnts: ev.ants,
        taken: 0,
        maxSteal20: null,
        willFail: false,
        failReason: "",
        ratioPct: ev.ratioPct
      };
    }
    return {
      hasTdc: true,
      hasAnts: ev.ants > 0,
      beforeTdc: baseTdc,
      afterTdc: ev.target.after,
      sentAnts: ev.ants,
      taken: ev.taken,
      maxSteal20: ev.maxSteal20,
      willFail: ev.willFail,
      failReason: ev.failReason,
      ratioPct: ev.ratioPct
    };
  }

  function getAttackerTdcSummary(attackItem) {
    const ev = getAttackEvaluation(attackItem);
    const baseTdc = ev.attacker.before;
    if (!baseTdc || baseTdc <= 0) {
      return {
        hasTdc: false,
        hasAnts: ev.ants > 0,
        beforeTdc: null,
        afterTdc: null,
        sentAnts: ev.ants,
        taken: 0,
        willFail: false,
        failReason: "",
        ratioPct: ev.ratioPct
      };
    }
    return {
      hasTdc: true,
      hasAnts: ev.ants > 0,
      beforeTdc: baseTdc,
      afterTdc: ev.attacker.after,
      sentAnts: ev.ants,
      taken: ev.taken,
      willFail: ev.willFail,
      failReason: ev.failReason,
      ratioPct: ev.ratioPct
    };
  }

  function getPlayerAttackSpeed(pseudo) {
    const norm = normalizePseudo(pseudo);
    if (!norm) return null;
    const prof = getPlayerProfile(pseudo);
    const labVa = prof.lab && (prof.lab["Vitesse d'attaque"] || prof.lab["Vitesse d’attaque"]);
    if (labVa && labVa.level != null && Number.isFinite(Number(labVa.level)) && Number(labVa.level) >= 0) {
      return Number(labVa.level);
    }
    if (prof.attackSpeed != null && Number.isFinite(Number(prof.attackSpeed)) && Number(prof.attackSpeed) >= 0) {
      return Number(prof.attackSpeed);
    }
    const fb = DEFAULT_PLAYERS.find((p) => normalizePseudo(p.name) === norm);
    return fb && typeof fb.va === "number" && fb.va > 0 ? fb.va : null;
  }

  function getPlayerCoordinates(pseudo) {
    const norm = normalizePseudo(pseudo);
    if (!norm) return null;
    const shared = allianceCfg.coords && allianceCfg.coords[norm];
    if (shared && Number.isFinite(Number(shared.x)) && Number.isFinite(Number(shared.y))) {
      return { x: Number(shared.x), y: Number(shared.y) };
    }
    let player = DEFAULT_PLAYERS.find((p) => normalizePseudo(p.name) === norm);
    if (!player) {
      const rp = rosterState.players.find((p) => normalizePseudo(p.pseudo) === norm);
      if (rp) player = { x: rp.x, y: rp.y };
    }
    if (!player || player.x == null || player.y == null || !Number.isFinite(Number(player.x)) || !Number.isFinite(Number(player.y))) {
      const en = getEnemyByName(pseudo);
      return en ? { x: en.x, y: en.y } : null;
    }
    return { x: Number(player.x), y: Number(player.y) };
  }

  // ---------- Ennemis (ajoutés par DEADKAT) ----------
  function getEnemies() {
    return Array.isArray(allianceCfg.enemies) ? allianceCfg.enemies : [];
  }

  function getEnemyByName(pseudo) {
    const k = normalizePseudo(pseudo);
    return k ? getEnemies().find((e) => normalizePseudo(e.name) === k) || null : null;
  }

  function isEnemyAdmin() {
    return isDeadkatSession();
  }

  // ---------- Import du TDC d'un ennemi quand un joueur consulte sa page profil ----------
  const ENEMY_TDC_REFRESH_MS = 10 * 60 * 1000;
  let enemyTdcSent = "";

  function parseProfileTdc(doc) {
    const zone = doc.getElementById("centre");
    // 1) Ancien format : « Terrain de chasse : 12 345 cm² »
    const m = zone && (zone.textContent || "").match(/Terrain de chasse\s*:?\s*(\d[\d\s\u00a0\u202f]*)cm/i);
    if (m) {
      const v = parseInt(m[1].replace(/\D/g, ""), 10);
      if (v > 0) return v;
    }
    // 2) Page Membre.php actuelle : tableau des scores, ligne « Terrain | 109 028 | 982 » (score = TDC)
    const rows = Array.from((zone || doc).querySelectorAll("tr"));
    for (const tr of rows) {
      if (tr.closest && tr.closest("[id^='fmz'],[class*='fmz']")) continue; // ignore l'UI du script
      const cells = Array.from(tr.children).filter((c) => /^t[dh]$/i.test(c.tagName));
      if (cells.length < 2) continue;
      const label = (cells[0].textContent || "").replace(/[\u00a0\u202f\s]+/g, " ").trim();
      if (!/^Terrain\s*:?$/i.test(label)) continue;
      const v = parseInt((cells[1].textContent || "").replace(/\D/g, ""), 10);
      if (v > 0) return v;
    }
    return 0;
  }

  async function addEnemyFromProfile(name) {
    enemyUiBusy = true;
    enemyUiMsg = "Lecture de la page profil…";
    renderGlobalBubble(true);
    let coords = null;
    let tdc = 0;
    try {
      const r = await fetch(`${window.location.origin}/Membre.php?Pseudo=${encodeURIComponent(name)}`, { credentials: "same-origin" });
      if (r.ok) {
        const html = await r.text();
        coords = parseCoordsFromProfileHtml(html);
        tdc = parseProfileTdc(new DOMParser().parseFromString(html, "text/html"));
      }
    } catch (e) {}
    enemyUiBusy = false;
    if (!coords) {
      enemyUiMsg = "⚠️ Coordonnées introuvables : vérifie le pseudo ou saisis x et y.";
      renderGlobalBubble(true);
      return;
    }
    await sendEnemyOp({ op: "addEnemy", name, x: coords.x, y: coords.y }, `✅ ${name} ajouté (${coords.x}:${coords.y}).`);
    if (tdc > 0 && getEnemyByName(name)) {
      await postAllianceConfig({ op: "enemyTdc", name, tdc }).catch(() => {});
      renderGlobalBubble(true);
    }
  }

  function importEnemyTdcFromProfile() {
    if (!window.location.pathname.toLowerCase().endsWith("membre.php")) return;
    let pseudo = "";
    new URLSearchParams(window.location.search).forEach((v, k) => {
      if (k.toLowerCase() === "pseudo") pseudo = v;
    });
    const enemy = pseudo ? getEnemyByName(pseudo) : null;
    if (!enemy) return;
    // Uniquement le contenu central : le cadran du haut affiche TON terrain de chasse, pas celui de l'ennemi
    const tdc = parseProfileTdc(document);
    if (!(tdc > 0)) return;
    const sig = normalizePseudo(enemy.name) + ":" + tdc;
    if (sig === enemyTdcSent) return;
    if (enemy.tdc === tdc && Date.now() - Number(enemy.tdcAt || 0) < ENEMY_TDC_REFRESH_MS) return;
    if (!getStoredToken()) return;
    enemyTdcSent = sig;
    postAllianceConfig({ op: "enemyTdc", name: enemy.name, tdc }).catch(() => {});
  }

  function getAttacksOnEnemy(enemy, now = Date.now()) {
    const k = normalizePseudo(enemy && enemy.name);
    if (!k) return [];
    return getAllAllianceAttacks(now).filter((a) => normalizePseudo(a.targetPseudo || a.target) === k || normalizePseudo(a.target) === k);
  }

  // Membres de l'alliance (avec coordonnées connues ou non), triés par nom
  function getAllianceMemberNamesForTravel() {
    const known = getKnownAllianceKeys();
    const byKey = new Map();
    const add = (n) => {
      const name = playerDisplayName(n);
      const k = normalizePseudo(name);
      if (!k || byKey.has(k) || !known.has(k)) return;
      byKey.set(k, name);
    };
    ((readMembersAuth() || { names: [] }).names || []).forEach(add);
    (rosterState.players || []).forEach((p) => add(p && p.pseudo));
    DEFAULT_PLAYERS.forEach((p) => add(p.name));
    return Array.from(byKey.values());
  }

  // Temps de trajet d'attaque de chaque membre vers l'ennemi (vitesse d'attaque du membre)
  function getEnemyTravelRows(enemy) {
    return getAllianceMemberNamesForTravel().map((name) => {
      const va = getPlayerAttackSpeed(name);
      const est = estimateAttackTravelSeconds(name, enemy.name, va != null ? va : 0);
      return { name, va, seconds: est ? est.seconds : null, distance: est ? est.distance : null };
    }).sort((a, b) => {
      const x = a.seconds == null ? Infinity : a.seconds, y = b.seconds == null ? Infinity : b.seconds;
      return x !== y ? (x < y ? -1 : 1) : a.name.localeCompare(b.name, "fr");
    });
  }

  function estimateAttackTravelSeconds(attackerPseudo, targetPseudo, attackerVa) {
    const from = getPlayerCoordinates(attackerPseudo);
    const to = getPlayerCoordinates(targetPseudo);
    const va = Number(attackerVa);
    if (!from || !to || !Number.isFinite(va) || va < 0) return null;
    const dx = from.x - to.x;
    const dy = from.y - to.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    const seconds = (1 - Math.exp(-distance / 350)) * 7.375 * Math.pow(0.9, va) * 86400;
    return Number.isFinite(seconds) && seconds >= 0 ? { distance, seconds: Math.max(1, Math.round(seconds)) } : null;
  }

  function evaluateTargetAttackability(targetPseudo, attackerPseudo = getDevUser(), nowMs = Date.now()) {
    const targetNorm = normalizePseudo(targetPseudo);
    const attackerNorm = normalizePseudo(attackerPseudo);
    const sim = simulateTimeline(nowMs);

    const baseTargetTdc = getPlayerTdc(targetPseudo);
    const baseAttackerTdc = getPlayerTdc(attackerPseudo);

    const projTargetTdc = baseTargetTdc;
    const projAttackerTdc = baseAttackerTdc;

    const targetVa = getPlayerAttackSpeed(targetPseudo);
    const attackerVa = getPlayerAttackSpeed(attackerPseudo);
    const travel = estimateAttackTravelSeconds(attackerPseudo, targetPseudo, attackerVa);
    const arrivalAt = travel ? nowMs + travel.seconds * 1000 : null;
    const arrivalSim = arrivalAt ? simulateTimeline(nowMs, [], arrivalAt - 1) : null;
    const arrivalTargetTdc = arrivalSim && arrivalSim.finalTdc.has(targetNorm) && arrivalSim.finalTdc.get(targetNorm) > 0
      ? arrivalSim.finalTdc.get(targetNorm) : baseTargetTdc;
    const arrivalAttackerTdc = arrivalSim && arrivalSim.finalTdc.has(attackerNorm) && arrivalSim.finalTdc.get(attackerNorm) > 0
      ? arrivalSim.finalTdc.get(attackerNorm) : baseAttackerTdc;
    const arrivalRatioPct = arrivalTargetTdc > 0 && arrivalAttackerTdc > 0
      ? Math.round((arrivalTargetTdc / arrivalAttackerTdc) * 100) : null;
    const arrivalAttackable = arrivalRatioPct == null ? null
      : arrivalTargetTdc >= arrivalAttackerTdc * 0.5 && arrivalTargetTdc <= arrivalAttackerTdc * 3;
    const currentRatioPct = projTargetTdc > 0 && projAttackerTdc > 0
      ? Math.round((projTargetTdc / projAttackerTdc) * 100) : null;
    const currentAttackable = currentRatioPct == null ? null
      : projTargetTdc >= projAttackerTdc * 0.5 && projTargetTdc <= projAttackerTdc * 3;
    const safeToAttack = currentAttackable === false || arrivalAttackable === false
      ? false
      : (currentAttackable === true && arrivalAttackable === true ? true : null);
    const safeReason = safeToAttack === true
      ? "À portée maintenant et encore à portée à ton arrivée"
      : safeToAttack === false
        ? (currentAttackable === false ? "Hors de portée actuellement" : "Risque d'échec à ton arrivée")
        : (!travel ? "Coordonnées ou VA manquantes" : "TDC insuffisant pour vérifier la sécurité de l'attaque");

    const attackEval = {
      attackable: currentAttackable,
      ratioPct: currentRatioPct,
      safeToAttack,
      safeReason,
      baseTargetTdc,
      projTargetTdc,
      baseAttackerTdc,
      projAttackerTdc,
      targetVa,
      attackerVa,
      distance: travel ? travel.distance : null,
      travelSec: travel ? travel.seconds : null,
      arrivalAt,
      arrivalAttackable,
      arrivalRatioPct,
      arrivalTargetTdc,
      arrivalAttackerTdc,
      arrivalReason: !travel ? "Coordonnées ou VA manquantes" : (arrivalRatioPct == null ? "TDC inconnu à l'arrivée" : `${arrivalRatioPct}% à l'arrivée`)
    };

    if (!projTargetTdc || projTargetTdc <= 0 || !projAttackerTdc || projAttackerTdc <= 0) {
      return {
        ...attackEval,
        reason: "TDC manquant pour évaluer 50%–300%"
      };
    }

    const ratioPct = Math.round((projTargetTdc / projAttackerTdc) * 100);
    const inRange = projTargetTdc >= projAttackerTdc * 0.5 && projTargetTdc <= projAttackerTdc * 3;
    const futureMovesCount = Array.from(sim.attacks.values()).filter(
      (ev) =>
        normalizePseudo(ev.item && ev.item.target) === targetNorm ||
        normalizePseudo(ev.item && ev.item.attacker) === targetNorm ||
        normalizePseudo(ev.item && ev.item.target) === attackerNorm
    ).length;

    let reason = inRange
      ? `Dans la plage 50%–300% (${ratioPct}%)${futureMovesCount ? ` après ${futureMovesCount} mouvement(s)` : ""}`
      : ratioPct < 50
        ? `Cible trop petite (${ratioPct}% < 50%) après mouvements`
        : `Cible trop grande (${ratioPct}% > 300%) après mouvements`;

    if (attackerVa != null) {
      reason += ` · VA attaquant : ${attackerVa}`;
    }

    return {
      ...attackEval,
      reason
    };
  }

  // ---------------------------------------------------------------------------
  // Connexion / inscription depuis le script
  // ---------------------------------------------------------------------------
  function forceSetDevUser(name) {
    const clean = String(name || "").trim();
    if (!clean) return;
    try {
      localStorage.setItem(STORAGE_KEYS.devUser, clean);
    } catch (e) {}
  }

  function resetSyncMemory() {
    clearSentSigs();
    lastSyncUpdatedAt = 0; clearPullState();
    nextRetryAt = 0;
  }

  function rosterKey(raw) {
    return String(raw || "").trim().toLowerCase();
  }

  function loadRosterFromCache() {
    try {
      const raw = JSON.parse(localStorage.getItem(ROSTER_STORAGE_KEY) || "null");
      if (raw && Array.isArray(raw.players) && raw.players.length) {
        rosterState.players = raw.players;
        rosterState.codeRequired = !!raw.codeRequired;
        rosterState.fetchedAt = Number(raw.fetchedAt) || 0;
      }
    } catch (e) {}
  }

  function saveRosterToCache() {
    try {
      localStorage.setItem(ROSTER_STORAGE_KEY, JSON.stringify({
        players: rosterState.players,
        codeRequired: rosterState.codeRequired,
        fetchedAt: rosterState.fetchedAt
      }));
    } catch (e) {}
  }

  // Les pseudos de l'alliance deviennent des membres connus du script (couleurs, règles d'attaque, etc.)
  function applyRosterToScript() {
    rosterState.players.forEach((p) => registerAllianceMemberPseudo(p && p.pseudo));
  }

  function getRosterPlayer(pseudo) {
    const key = rosterKey(pseudo);
    if (!key) return null;
    return rosterState.players.find((p) => rosterKey(p.pseudo) === key) || null;
  }

  async function fetchAllianceRoster(force = false) {
    if (rosterState.loading) return;
    if (!force && rosterState.fromServer && Date.now() - rosterState.fetchedAt < 30 * 1000) return;
    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (!baseUrl) return;

    rosterState.loading = true;
    rosterState.error = "";
    if (authUi.open) {
      const ae = document.activeElement;
      const typing = ae && ae.classList && ae.classList.contains("fmz-au-input");
      if (!typing) { authCaptureInputs(); renderAuthPanel(); }
    }

    const res = await httpJsonRequest("GET", `${baseUrl}/api/auth/roster`);
    rosterState.loading = false;

    if (res.ok && res.data && Array.isArray(res.data.players) && res.data.players.length) {
      rosterState.players = res.data.players;
      rosterState.codeRequired = !!res.data.codeRequired;
      rosterState.fetchedAt = Date.now();
      rosterState.fromServer = true;
      saveRosterToCache();
      applyRosterToScript();
    } else {
      rosterState.error = (res && res.error) || "Liste de l'alliance indisponible";
      // Secours : dernière liste connue, sinon la liste intégrée au script (statut d'inscription inconnu)
      if (!rosterState.players.length) {
        rosterState.players = DEFAULT_PLAYERS.map((p) => ({ pseudo: p.name, x: p.x, y: p.y }));
      }
    }
    authSyncMode();
    if (authUi.open) { authCaptureInputs(); renderAuthPanel(); }
  }

  // Compte déjà créé → connexion (mot de passe seul) ; pas encore de compte → création (mot de passe + confirmation)
  function authSyncMode() {
    const p = getRosterPlayer(authUi.pseudo);
    if (!p) return;
    if (p.registered === true) authUi.mode = "login";
    else if (p.registered === false) authUi.mode = "register";
  }

  function authCaptureInputs() {
    const el = (id) => document.getElementById(id);
    if (el("fmz-au-pseudo")) authUi.pseudo = el("fmz-au-pseudo").value;
    if (el("fmz-au-pass")) authUi.pass = el("fmz-au-pass").value;
    if (el("fmz-au-pass2")) authUi.pass2 = el("fmz-au-pass2").value;
    if (el("fmz-au-code")) authUi.code = el("fmz-au-code").value;
  }

  function buildAuthFabHtml() {
    if (getStoredToken()) return "";
    return `<button id="fmz-gb-auth-fab" class="fmz-gb-fab auth" type="button" title="Se connecter ou s'inscrire"><span>🔐 Connexion</span></button>`;
  }

  function authPanelHtml() {
    const loggedIn = !!getStoredToken();
    const head = `<div class="fmz-au-head"><b>🔐 Compte LDDLP</b><button id="fmz-au-close" class="fmz-au-x" type="button" title="Fermer">✕</button></div>`;
    const msg = authUi.error
      ? `<div class="fmz-au-msg err">${esc(authUi.error)}</div>`
      : (authUi.info ? `<div class="fmz-au-msg ok">${esc(authUi.info)}</div>` : "");

    if (loggedIn) {
      return `
        <div class="fmz-au-box">
          ${head}
          <div class="fmz-au-line">Connecté en tant que <b>${esc(getDevUser())}</b></div>
          <div class="fmz-au-line">${renderSyncStatusHtml()}</div>
          ${msg}
          <button id="fmz-au-logout" class="fmz-au-btn danger" type="button">Se déconnecter</button>
        </div>`;
    }

    authSyncMode();
    const chosen = getRosterPlayer(authUi.pseudo);
    const isReg = authUi.mode === "register" && !!chosen;
    const options = rosterState.players
      .map((p) => `<option value="${esc(p.pseudo)}">${esc(p.pseudo)}${p.registered === false ? " (nouveau)" : ""}</option>`)
      .join("");
    const selectLabel = rosterState.loading && !rosterState.players.length ? "Chargement de la liste…" : "— Choisis ton pseudo —";
    const warn = rosterState.error && !rosterState.fromServer
      ? `<div class="fmz-au-msg err">Liste en ligne indisponible : liste de secours affichée.</div>`
      : "";

    const pwType = authUi.showPass ? "text" : "password";
    const eyeBtn = `<button type="button" class="fmz-au-eye" tabindex="-1" aria-label="Afficher ou masquer le mot de passe" title="Afficher / masquer">${authUi.showPass ? "🙈" : "👁️"}</button>`;
    const passBlock = !chosen ? "" : `
        <label class="fmz-au-label" for="fmz-au-pass">${isReg ? "Crée ton mot de passe (4 caractères minimum)" : "Mot de passe"}</label>
        <div class="fmz-au-pw"><input id="fmz-au-pass" class="fmz-au-input" type="${pwType}" autocomplete="${isReg ? "new-password" : "current-password"}" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Mot de passe">${eyeBtn}</div>
        ${isReg ? `
        <label class="fmz-au-label" for="fmz-au-pass2">Confirmer le mot de passe</label>
        <div class="fmz-au-pw"><input id="fmz-au-pass2" class="fmz-au-input" type="${pwType}" autocomplete="new-password" autocapitalize="off" autocorrect="off" spellcheck="false" placeholder="Retape le mot de passe">${eyeBtn}</div>
        ${(rosterState.codeRequired || (chosen && chosen.needsCode)) ? `
        <label class="fmz-au-label" for="fmz-au-code">${chosen && chosen.needsCode ? "Mot de passe admin (pseudo réservé)" : "Code d'alliance"}</label>
        <input id="fmz-au-code" class="fmz-au-input" type="text" autocomplete="off" autocapitalize="off" placeholder="${chosen && chosen.needsCode ? "Mot de passe administrateur" : "Demande-le à un officier"}">
        ` : ""}` : ""}
        ${msg}
        <button id="fmz-au-submit" class="fmz-au-btn primary" type="button" ${authUi.busy ? "disabled" : ""}>${
          authUi.busy ? "Patiente…" : (isReg ? "✓ Créer mon compte" : "🔑 Me connecter")
        }</button>
        <div class="fmz-au-hint">${
          isReg
            ? "Première connexion : choisis un mot de passe (pas celui de ton compte Fourmizzz). Ensuite, tu n'auras plus qu'à choisir ton pseudo et entrer ce mot de passe."
            : "Une fois connecté, le script te reconnecte automatiquement : le mot de passe n'est plus redemandé."
        }</div>`;

    return `
      <div class="fmz-au-box">
        ${head}
        <label class="fmz-au-label" for="fmz-au-pseudo">Pseudo en jeu</label>
        <select id="fmz-au-pseudo" class="fmz-au-input">
          <option value="">${selectLabel}</option>
          ${options}
        </select>
        ${warn}
        ${chosen ? "" : msg}
        ${passBlock}
      </div>`;
  }

  function renderAuthPanel() {
    let wrap = document.getElementById("fmz-gb-auth");
    if (!authUi.open) {
      if (wrap) wrap.remove();
      return;
    }
    injectGlobalBubbleStyles();
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "fmz-gb-auth";
      document.body.appendChild(wrap);
      wrap.addEventListener("click", handleAuthPanelClick);
      wrap.addEventListener("change", (e) => {
        if (e.target && e.target.id === "fmz-au-pseudo") {
          authCaptureInputs();
          authUi.error = "";
          authUi.info = "";
          authUi.pass = "";
          authUi.pass2 = "";
          authSyncMode();
          renderAuthPanel();
          setTimeout(() => {
            const first = document.getElementById("fmz-au-pass");
            if (first) first.focus();
          }, 40);
        }
      });
      wrap.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && e.target && e.target.classList && e.target.classList.contains("fmz-au-input")) {
          e.preventDefault();
          authSubmit();
        }
        e.stopPropagation();
      });
    }
    // Mémorise le champ actif et le curseur : la réécriture complète du panneau ne doit pas couper la saisie.
    let keepId = "", keepStart = null, keepEnd = null;
    try {
      const ae = document.activeElement;
      if (ae && wrap.contains(ae) && ae.id) {
        keepId = ae.id;
        keepStart = ae.selectionStart;
        keepEnd = ae.selectionEnd;
      }
    } catch (err) {}
    wrap.innerHTML = authPanelHtml();
    const setVal = (id, v) => { const el = document.getElementById(id); if (el) el.value = v || ""; };
    setVal("fmz-au-pseudo", authUi.pseudo);
    setVal("fmz-au-pass", authUi.pass);
    setVal("fmz-au-pass2", authUi.pass2);
    setVal("fmz-au-code", authUi.code);
    if (keepId) {
      const el = document.getElementById(keepId);
      if (el) {
        try {
          el.focus({ preventScroll: true });
          if (keepStart !== null && el.setSelectionRange && el.type !== "select-one") el.setSelectionRange(keepStart, keepEnd);
        } catch (err) {}
      }
    }
  }

  function openAuthPanel(mode, errorText, pseudo) {
    authUi.open = true;
    if (mode) authUi.mode = mode === "register" ? "register" : "login";
    authUi.error = errorText || "";
    authUi.info = "";
    authUi.busy = false;
    if (pseudo) authUi.pseudo = pseudo;
    else if (!authUi.pseudo && hasStoredDevUser()) authUi.pseudo = getDevUser();
    authUi.pass = "";
    authUi.pass2 = "";
    if (!getRosterPlayer(authUi.pseudo)) authUi.pseudo = "";
    authSyncMode();
    if (document.body) renderAuthPanel();
    fetchAllianceRoster(false);
    setTimeout(() => {
      const first = document.getElementById(authUi.pseudo ? "fmz-au-pass" : "fmz-au-pseudo");
      if (first) first.focus();
    }, 60);
  }

  function closeAuthPanel(markDismissed = true) {
    authUi.open = false;
    authUi.pass = "";
    authUi.pass2 = "";
    authUi.showPass = false;
    if (markDismissed) {
      try { sessionStorage.setItem("fmz_auth_autoopen_done", "1"); } catch (e) {}
    }
    renderAuthPanel();
  }

  function maybeAutoOpenAuth() {
    if (authUi.open || getStoredToken()) return;
    if (!WORKER_CONFIG.enabled) return;
    // Identifiants déjà mémorisés : la reconnexion silencieuse s'en occupe, on ne redemande rien
    if (hasStoredDevUser() && getStoredPassword()) return;
    try {
      if (sessionStorage.getItem("fmz_auth_autoopen_done") === "1") return;
    } catch (e) {}
    openAuthPanel("login", "");
  }

  function authErrorText(res, mode) {
    if (!res) return "Erreur inconnue.";
    if (res.mode === "network-error") return `${res.error || "Serveur injoignable"}. Vérifie ta connexion, puis réessaie.`;
    if (res.status === 404) return "Compte introuvable. Va dans l'onglet Inscription.";
    if (res.status === 401) return "Mot de passe incorrect.";
    if (res.status === 409) return "Ce pseudo est déjà inscrit : utilise l'onglet Connexion.";
    if (res.status === 403) return res.error || "Accès refusé.";
    if (res.status >= 500) return `Erreur du serveur (${res.status}) : ${res.error || "réessaie dans un instant"}.`;
    return res.error || "Impossible de continuer.";
  }

  async function authSubmit() {
    if (authUi.busy) return;
    authCaptureInputs();
    authSyncMode();
    const isReg = authUi.mode === "register";
    const pseudo = String(authUi.pseudo || "").trim();
    const password = String(authUi.pass || "");

    authUi.error = "";
    authUi.info = "";
    if (!pseudo) { authUi.error = "Choisis ton pseudo dans la liste."; renderAuthPanel(); return; }
    if (!password) { authUi.error = "Entre ton mot de passe."; renderAuthPanel(); return; }
    if (isReg) {
      if (password.length < 4) { authUi.error = "Mot de passe trop court (4 caractères minimum)."; renderAuthPanel(); return; }
      if (password !== authUi.pass2) { authUi.error = "Les deux mots de passe ne correspondent pas."; renderAuthPanel(); return; }
    }

    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (!baseUrl) { authUi.error = "URL du serveur manquante."; renderAuthPanel(); return; }

    authUi.busy = true;
    renderAuthPanel();

    const body = isReg
      ? { pseudo, password, code: String(authUi.code || "").trim() }
      : { mode: "member", pseudo, password };
    const res = await httpJsonRequest("POST", `${baseUrl}${isReg ? "/api/auth/register" : "/api/auth/login"}`, body);
    authUi.busy = false;

    if (res.ok && res.data && res.data.token) {
      const canonical = String((res.data.user && res.data.user.pseudo) || pseudo).trim() || pseudo;
      const rp = getRosterPlayer(canonical);
      if (rp) { rp.registered = true; saveRosterToCache(); }
      silentLogin404Count = 0;
      // Nouvelle session : on repart d'un état propre, avec le pseudo officiel du serveur
      resetSyncMemory();
      forceSetDevUser(canonical);
      setStoredToken(res.data.token);
      setStoredPassword(password);
      selectedPlayerKey = normalizePseudo(canonical);
      setSyncState("ok", "Connecté");
      authUi.pass = "";
      authUi.pass2 = "";
      authUi.code = "";
      authUi.error = "";
      authUi.open = false;
      renderAuthPanel();
      showImportedToast(isReg ? `Compte créé (${canonical})` : `Connecté (${canonical})`);
      renderGlobalBubble(true);
      pullFromWorker(true).finally(() => renderGlobalBubble(true));
      return;
    }

    if (res.data && res.data.pending) {
      authUi.mode = "login";
      authUi.error = "";
      authUi.info = res.data.message || res.data.error || "Ton compte est en attente de validation par l'administrateur.";
      authUi.pass = "";
      authUi.pass2 = "";
      const rpPend = getRosterPlayer(pseudo);
      if (rpPend) { rpPend.registered = true; saveRosterToCache(); }
      renderAuthPanel();
      return;
    }
    const rpErr = getRosterPlayer(pseudo);
    if (res.status === 409) { authUi.mode = "login"; if (rpErr) rpErr.registered = true; }
    if (res.status === 404 && !isReg) { authUi.mode = "register"; if (rpErr) rpErr.registered = false; }
    authUi.error = authErrorText(res, authUi.mode);
    authUi.pass = "";
    authUi.pass2 = "";
    renderAuthPanel();
  }

  function authLogout() {
    const token = getStoredToken();
    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (token && baseUrl) {
      httpJsonRequest("POST", `${baseUrl}/api/auth/logout`, {}, token).catch(() => {});
    }
    resetAccountSession();
    authUi.mode = "login";
    authUi.error = "";
    authUi.info = "Tu es déconnecté.";
    authUi.pseudo = hasStoredDevUser() ? getDevUser() : "";
    renderAuthPanel();
    renderGlobalBubble(true);
  }

  function handleAuthPanelClick(e) {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.id === "fmz-gb-auth") { closeAuthPanel(true); return; }
    if (t.closest("#fmz-au-close")) { closeAuthPanel(true); return; }
    if (t.closest("#fmz-au-tab-login")) { authCaptureInputs(); authUi.mode = "login"; authUi.error = ""; renderAuthPanel(); return; }
    if (t.closest("#fmz-au-tab-register")) { authCaptureInputs(); authUi.mode = "register"; authUi.error = ""; renderAuthPanel(); return; }
    const eye = t.closest(".fmz-au-eye");
    if (eye) {
      e.preventDefault();
      authUi.showPass = !authUi.showPass;
      const root = document.getElementById("fmz-gb-auth");
      if (root) {
        root.querySelectorAll("#fmz-au-pass, #fmz-au-pass2").forEach((inp) => { inp.type = authUi.showPass ? "text" : "password"; });
        root.querySelectorAll(".fmz-au-eye").forEach((b) => { b.textContent = authUi.showPass ? "🙈" : "👁️"; });
        const inp = eye.parentElement && eye.parentElement.querySelector("input");
        if (inp) { try { inp.focus(); const n = inp.value.length; inp.setSelectionRange(n, n); } catch (err) {} }
      }
      return;
    }
    if (t.closest("#fmz-au-submit")) { authSubmit(); return; }
    if (t.closest("#fmz-au-logout")) { authLogout(); return; }
  }

  function resetAccountSession(newPseudo = "") {
    setStoredToken("");
    setStoredPassword("");
    promptedThisLoad = false;
    clearSentSigs();
    lastSyncUpdatedAt = 0; clearPullState();
    nextRetryAt = 0;
    if (newPseudo && String(newPseudo).trim()) {
      try {
        localStorage.setItem(STORAGE_KEYS.devUser, String(newPseudo).trim());
      } catch (e) {}
    }
    setSyncState("idle", "Déconnecté");
  }

  function getStoredPassword() {
    try {
      const ls = localStorage.getItem(STORAGE_KEYS.workerPass);
      if (ls && ls.trim()) return ls.trim();
    } catch (e) {}
    try {
      if (typeof GM_getValue === "function") {
        const gm = GM_getValue(STORAGE_KEYS.workerPass, "");
        if (typeof gm === "string" && gm.trim()) {
          try {
            localStorage.setItem(STORAGE_KEYS.workerPass, gm.trim());
          } catch (e) {}
          return gm.trim();
        }
      }
    } catch (e) {}
    return "";
  }

  function setStoredPassword(pw) {
    const clean = String(pw || "").trim();
    try {
      if (clean) localStorage.setItem(STORAGE_KEYS.workerPass, clean);
      else localStorage.removeItem(STORAGE_KEYS.workerPass);
    } catch (e) {}
    try {
      if (typeof GM_setValue === "function") {
        GM_setValue(STORAGE_KEYS.workerPass, clean);
      }
    } catch (e) {}
    return clean;
  }

  function getStoredToken() {
    if (cachedWorkerToken) return cachedWorkerToken;
    try {
      const val = (localStorage.getItem(STORAGE_KEYS.authToken) || "").trim();
      if (val) cachedWorkerToken = val;
      return val;
    } catch (e) {
      return "";
    }
  }

  function setStoredToken(token) {
    const clean = String(token || "").trim();
    cachedWorkerToken = clean;
    try {
      if (clean) localStorage.setItem(STORAGE_KEYS.authToken, clean);
      else localStorage.removeItem(STORAGE_KEYS.authToken);
    } catch (e) {}
    return clean;
  }

  function isGlobalBubbleOpen() {
    try {
      return localStorage.getItem(STORAGE_KEYS.bubbleOpen) === "1";
    } catch (e) {
      return false;
    }
  }

  function setGlobalBubbleOpen(open) {
    try {
      localStorage.setItem(STORAGE_KEYS.bubbleOpen, open ? "1" : "0");
    } catch (e) {}
  }

  function isConvoyBubbleOpen() {
    try {
      return localStorage.getItem(STORAGE_KEYS.convoyBubbleOpen) === "1";
    } catch (e) {
      return false;
    }
  }

  function setConvoyBubbleOpen(open) {
    try {
      localStorage.setItem(STORAGE_KEYS.convoyBubbleOpen, open ? "1" : "0");
    } catch (e) {}
  }

  function isAllianceBubbleOpen() {
    try {
      return localStorage.getItem(STORAGE_KEYS.allianceBubbleOpen) === "1";
    } catch (e) {
      return false;
    }
  }

  function setAllianceBubbleOpen(open) {
    try {
      localStorage.setItem(STORAGE_KEYS.allianceBubbleOpen, open ? "1" : "0");
    } catch (e) {}
  }

  function isEnemiesBubbleOpen() {
    try {
      return localStorage.getItem(STORAGE_KEYS.enemiesBubbleOpen) === "1";
    } catch (e) {
      return false;
    }
  }

  function setEnemiesBubbleOpen(open) {
    try {
      localStorage.setItem(STORAGE_KEYS.enemiesBubbleOpen, open ? "1" : "0");
    } catch (e) {}
  }

  function isStatsBubbleOpen() {
    try {
      return localStorage.getItem(STORAGE_KEYS.statsBubbleOpen) === "1";
    } catch (e) {
      return false;
    }
  }

  function setStatsBubbleOpen(open) {
    try {
      localStorage.setItem(STORAGE_KEYS.statsBubbleOpen, open ? "1" : "0");
    } catch (e) {}
  }

  function isPlayersBubbleOpen() {
    try {
      return localStorage.getItem(STORAGE_KEYS.playersBubbleOpen) === "1";
    } catch (e) {
      return false;
    }
  }

  function setPlayersBubbleOpen(open) {
    try {
      localStorage.setItem(STORAGE_KEYS.playersBubbleOpen, open ? "1" : "0");
    } catch (e) {}
  }

  function getCollapsedSections() {
    try {
      const raw = localStorage.getItem(STORAGE_KEYS.bubbleSections);
      const parsed = JSON.parse(raw || "{}");
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch (e) {
      return {};
    }
  }

  function toggleSectionCollapsed(secKey) {
    const cur = getCollapsedSections();
    cur[secKey] = !cur[secKey];
    try {
      localStorage.setItem(STORAGE_KEYS.bubbleSections, JSON.stringify(cur));
    } catch (e) {}
    return !!cur[secKey];
  }

  function normalizePseudo(raw) {
    return String(raw || "")
      .replace(/\([^)]*\)/g, "")
      .trim()
      .toLowerCase();
  }

  function samePseudo(a, b) {
    const x = normalizePseudo(a);
    const y = normalizePseudo(b);
    return !!x && x === y;
  }

  function isCleanPlayerName(raw) {
    const s = String(raw || "").replace(/\s*\([^)]*\)\s*/g, " ").trim();
    if (!s || s.length > 28) return false;
    if (/\b(?:rang|pseudo|terrain|technologie|fourmili[eè]re|chef|gardien|diplomate|recrue)\b/i.test(s)) {
      return false;
    }
    if (s.split(/\s+/).length > 2) return false;
    return true;
  }

  function playerDisplayName(raw) {
    return String(raw || "")
      .replace(/\s*\([^)]*\)\s*/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  }

  function esc(s) {
    return String(s ?? "").replace(/[&<>"']/g, (c) => ({
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;"
    }[c]));
  }

  function formatNumber(n) {
    return Number(n || 0).toLocaleString("fr-FR");
  }

  function formatDuration(totalSeconds) {
    const s = Math.max(0, Math.floor(Number(totalSeconds) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    return (d ? d + "j " : "") + h + "h " + m + "m " + sec + "s";
  }

  function parseFrInt(str) {
    const cleaned = String(str || "").replace(/[\s\u00a0.,]/g, "");
    if (!/^\d+$/.test(cleaned)) return null;
    const n = Number(cleaned);
    return Number.isSafeInteger(n) ? n : null;
  }

  function parseLeadingFrNumber(raw) {
    if (typeof raw === "number") {
      return Number.isFinite(raw) ? raw : null;
    }
    const s = String(raw || "").trim();
    if (!s) return null;
    const m = s.match(/\d{1,3}(?:[\s\u00a0]\d{3})+|\d+/);
    if (!m) return null;
    return parseFrInt(m[0]);
  }

  function computeArrivalTimestamp(remSec, nowMs, existingArrivalTimes = []) {
    const rawArrival = nowMs + remSec * 1000;
    let bestExisting = 0;
    let bestDiff = Infinity;
    for (const t of existingArrivalTimes) {
      const ts = Number(t || 0);
      if (ts <= nowMs) continue;
      const diff = Math.abs(ts - rawArrival);
      if (diff <= 180000 && diff < bestDiff) {
        bestDiff = diff;
        bestExisting = ts;
      }
    }
    return bestExisting || rawArrival;
  }

  function parseRemainingSeconds(text) {
    const match = String(text || "").match(
      /\b(?:dans|durera\s*:?|termine\s+dans\s*:?|termin[ée]\s+dans\s*:?)\s+(.+?)(?=\s+-\s*(?:Retour|Annuler)\b|\s+Termin[ée]\s+[àa]\b|\s+Arrivée\b|\s+Troupes\s+en\s+attaques?\b|$)/i
    );
    if (!match) return null;
    const src = match[1];
    let days = 0, hours = 0, minutes = 0, seconds = 0, found = false;
    const re = /(\d+)\s*(jours?|j|heures?|h|minutes?|mins?|m|secondes?|secs?|s)\b/gi;
    let m;
    while ((m = re.exec(src)) !== null) {
      const val = Number(m[1]);
      const unit = m[2].toLowerCase();
      if (unit === "j" || unit.startsWith("jour")) days = val;
      else if (unit === "h" || unit.startsWith("heure")) hours = val;
      else if (unit === "m" || unit === "min" || unit === "mins" || unit.startsWith("minute")) minutes = val;
      else seconds = val;
      found = true;
    }
    if (!found) return null;
    return days * 86400 + hours * 3600 + minutes * 60 + seconds;
  }

  function parseTroopsList(line) {
    const after = String(line || "").split(/troupes(?:\s+en\s+(?:chasses?|attaques?))?\s*:/i)[1] || "";
    return after
      .split(",")
      .map((part) => {
        const clean = part.trim().replace(/\.$/, "");
        const m = clean.match(/^([\d\s\u00a0.,]+)\s+(.+)$/);
        if (!m) return null;
        const quantity = parseFrInt(m[1]);
        const name = m[2].trim();
        if (quantity === null || quantity < 0 || !name) return null;
        return { quantity, name };
      })
      .filter(Boolean);
  }

  function buildStableSig(parts, fallbackArrivalAt, arrivalLabel) {
    const minuteBucket = Math.round(Number(fallbackArrivalAt || 0) / 60000);
    return parts.concat("arr:" + minuteBucket).join("#");
  }

  // Mouvements / chasses : plusieurs onglets lisent puis réécrivent le tableau entier. Pour ne pas perdre ce qu'un autre
  // onglet a ajouté entre-temps, on retient les identifiants vus à la dernière lecture ; à l'écriture, un élément
  // du stockage que cet onglet n'avait jamais vu est conservé. Un élément vu puis absent de l'écriture reste supprimé.
  const MERGE_ARRAY_KEYS = new Set([STORAGE_KEYS.movements, STORAGE_KEYS.hunts, STORAGE_KEYS.huntHistory]);
  const seenArrayIds = {};
  function arrayItemId(x) {
    const v = x && typeof x === "object" ? (x.sig || x.id) : null;
    return v === null || v === undefined || v === "" ? "" : String(v);
  }

  function readJsonArray(key) {
    try {
      const raw = localStorage.getItem(key);
      const parsed = JSON.parse(raw || "[]");
      const arr = Array.isArray(parsed) ? parsed : [];
      if (MERGE_ARRAY_KEYS.has(key)) seenArrayIds[key] = new Set(arr.map(arrayItemId).filter(Boolean));
      return arr;
    } catch (e) {
      return [];
    }
  }

  function writeJsonArray(key, arr) {
    try {
      let out = arr;
      if (MERGE_ARRAY_KEYS.has(key) && Array.isArray(arr) && seenArrayIds[key]) {
        let stored = [];
        try { stored = JSON.parse(localStorage.getItem(key) || "[]"); } catch (e) {}
        if (Array.isArray(stored)) {
          const have = new Set(arr.map(arrayItemId).filter(Boolean));
          const extra = stored.filter((x) => {
            const id = arrayItemId(x);
            return id && !seenArrayIds[key].has(id) && !have.has(id);
          });
          if (extra.length) out = arr.concat(extra);
        }
        seenArrayIds[key] = new Set(out.map(arrayItemId).filter(Boolean));
      }
      localStorage.setItem(key, JSON.stringify(out));
      return true;
    } catch (e) {
      return false;
    }
  }

  function readCleanTimedArray(key, now = Date.now(), graceMs = 5000) {
    const rawArr = readJsonArray(key);
    const cleaned = rawArr.filter((item) => item && Number(item.arrivalAt || 0) > now - graceMs);
    if (cleaned.length !== rawArr.length) {
      writeJsonArray(key, cleaned);
    }
    return cleaned;
  }

  function httpJsonRequest(method, url, bodyObj, token = "") {
    const headers = {
      "Content-Type": "application/json"
    };
    if (token) {
      headers["Authorization"] = `Bearer ${token}`;
    }
    const bodyStr = bodyObj !== undefined ? JSON.stringify(bodyObj) : undefined;

    if (typeof GM_xmlhttpRequest === "function") {
      return new Promise((resolve) => {
        GM_xmlhttpRequest({
          method,
          url,
          headers,
          data: bodyStr,
          onload: (res) => {
            let data = {};
            try {
              data = JSON.parse(res.responseText || "{}");
            } catch (e) {}
            const ok = res.status >= 200 && res.status < 300;
            resolve(
              ok
                ? { ok: true, status: res.status, data }
                : { ok: false, status: res.status, error: data.error || `HTTP ${res.status}`, data }
            );
          },
          onerror: () => resolve({ ok: false, mode: "network-error", error: "Serveur injoignable" }),
          ontimeout: () => resolve({ ok: false, mode: "network-error", error: "Le serveur ne répond pas (délai dépassé)" }),
          onabort: () => resolve({ ok: false, mode: "network-error", error: "Requête interrompue" }),
          timeout: 20000
        });
      });
    }

    return fetch(url, { method, headers, body: bodyStr })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        return res.ok
          ? { ok: true, status: res.status, data }
          : { ok: false, status: res.status, error: data.error || `HTTP ${res.status}`, data };
      })
      .catch((err) => ({ ok: false, mode: "network-error", error: err && err.message ? err.message : String(err) }));
  }

  // Reconnexion silencieuse avec le pseudo + mot de passe déjà enregistrés (jeton expiré, par exemple).
  // La première connexion et l'inscription passent par le panneau « 🔐 » (plus de window.prompt).
  async function loginToWorker(baseUrl) {
    const authCfg = (WORKER_CONFIG && WORKER_CONFIG.auth) || {};
    const mode = String(authCfg.mode || "member").toLowerCase();
    const pseudo = String(authCfg.pseudo || (hasStoredDevUser() ? getDevUser() : "")).trim();
    const configPassword = String(authCfg.password || "").trim();
    const password = configPassword || getStoredPassword();

    if (!pseudo || !password) {
      return { ok: false, error: "Connexion requise", needsLogin: true };
    }

    const loginBody = mode === "admin"
      ? { mode: "admin", pseudo: pseudo || "Administrateur", password }
      : { mode: "member", pseudo, password };

    const loginRes = await httpJsonRequest("POST", `${baseUrl}/api/auth/login`, loginBody);
    if (loginRes.ok && loginRes.data && loginRes.data.token) {
      setStoredToken(loginRes.data.token);
      setStoredPassword(password);
      return { ok: true, token: loginRes.data.token };
    }

    if (loginRes.status === 404) {
      // Le KV de Cloudflare met parfois quelques secondes à se propager : on n'efface rien tout de suite,
      // et on ne redemande l'inscription qu'après plusieurs refus consécutifs.
      silentLogin404Count++;
    } else if (loginRes.status === 401) {
      silentLogin404Count = 0;
    }
    const definitiveRefusal = loginRes.status === 401 || (loginRes.status === 404 && silentLogin404Count >= 3);
    if (definitiveRefusal && !configPassword) {
      // Identifiants refusés (compte supprimé, mot de passe changé…) : on repart de zéro
      silentLogin404Count = 0;
      setStoredToken("");
      setStoredPassword("");
      openAuthPanel(
        loginRes.status === 404 ? "register" : "login",
        loginRes.status === 404
          ? "Ton compte n'existe plus sur le serveur : inscris-toi à nouveau."
          : "Mot de passe refusé : reconnecte-toi.",
        pseudo
      );
    }

    return { ok: false, error: loginRes.error || "Connexion au Worker refusée" };
  }

  async function ensureWorkerToken(baseUrl, forceRefresh = false) {
    if (!forceRefresh) {
      const existing = getStoredToken();
      if (existing) return existing;
    }
    if (!loginPromise) {
      loginPromise = loginToWorker(baseUrl).finally(() => {
        loginPromise = null;
      });
    }
    const authResult = await loginPromise;
    return authResult && authResult.ok ? authResult.token : "";
  }

  function resolveWorkerEndpoint(kind) {
    if (kind === "hunts" || kind === "attacks" || kind === "movements") return "/api/movements";
    if (kind === "orders") return "/api/orders";
    if (kind === "players" || kind === "stats") return "/api/players";
    return "/api/state";
  }

  // Les envois « players » et « stats » passent un par un entre onglets (verrou). Un onglet qui obtient le verrou
  // après un autre vérifie d'abord que celui-ci n'a pas déjà envoyé exactement la même chose.
  async function syncWithWorker(payload, dedupKey = null) {
    const kind = (payload && payload.kind) || "state";
    if ((kind !== "players" && kind !== "stats") || !(navigator.locks && typeof navigator.locks.request === "function")) {
      return syncWithWorkerInner(payload, dedupKey);
    }
    let started = false;
    try {
      return await navigator.locks.request(`fmz_send_${kind}`, async () => {
        started = true;
        try {
          const cacheKey = dedupKey === false ? "" : (dedupKey || kind);
          if (cacheKey) {
            const stored = (JSON.parse(localStorage.getItem(SENT_SIG_KEY) || "{}") || {})[cacheKey];
            if (stored && typeof stored.s === "string" && stored.s === payloadSig(payload) && Date.now() - Number(stored.at) < SENT_SIG_TTL_MS) {
              lastSentSig[cacheKey] = stored.s;
              lastSentAt[cacheKey] = Number(stored.at);
            }
          }
        } catch (e) {}
        return syncWithWorkerInner(payload, dedupKey);
      });
    } catch (e) {
      if (started) throw e;
      return syncWithWorkerInner(payload, dedupKey);
    }
  }

  async function syncWithWorkerInner(payload, dedupKey = null) {
    if (!WORKER_CONFIG.enabled) {
      setSyncState("local", "Local seul");
      return { ok: true, mode: "local-only" };
    }

    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (!baseUrl) {
      setSyncState("error", "URL manquante");
      return { ok: false, mode: "missing-endpoint", error: "URL Worker manquante" };
    }

    const kind = (payload && payload.kind) || "state";
    const cacheKey = dedupKey === false ? "" : (dedupKey || kind);
    let sig = "";
    if (cacheKey) {
      try {
        sig = payloadSig(payload);
      } catch (e) {}
      if (sig && lastSentSig[cacheKey] === sig) {
        return { ok: true, mode: "unchanged" };
      }
    }

    const minGap = SEND_MIN_GAP_MS[kind] || 0;
    if (cacheKey && minGap > 0) {
      const sinceLast = Date.now() - (lastSentAt[cacheKey] || 0);
      if (sinceLast < minGap) {
        pendingSends[cacheKey] = { payload, dedupKey };
        if (!pendingTimers[cacheKey]) {
          pendingTimers[cacheKey] = setTimeout(() => {
            pendingTimers[cacheKey] = null;
            const pending = pendingSends[cacheKey];
            delete pendingSends[cacheKey];
            if (pending) syncWithWorker(pending.payload, pending.dedupKey);
          }, minGap - sinceLast + 200);
        }
        return { ok: true, mode: "throttled" };
      }
    }

    if (Date.now() < nextRetryAt) {
      setSyncState("backoff", "Pause synchro");
      return { ok: false, mode: "backoff", error: "Nouvel essai différé" };
    }

    setSyncState("syncing", "Envoi…");
    let token = await ensureWorkerToken(baseUrl, false);
    if (!token) {
      nextRetryAt = Date.now() + RETRY_DELAY_MS;
      setSyncState("error", "Connexion requise");
      return { ok: false, mode: "auth-failed", error: "Impossible d'obtenir un token Worker" };
    }

    // Attaques / chasses : on joint l'heure de l'appareil (?ct=) pour que le Worker corrige une horloge mal réglée
    const path = resolveWorkerEndpoint(kind) + ((kind === "attacks" || kind === "hunts") ? `?ct=${Date.now()}` : "");
    let res = await httpJsonRequest("POST", `${baseUrl}${path}`, payload, token);

    if (!res.ok && res.status === 401) {
      setStoredToken("");
      token = await ensureWorkerToken(baseUrl, true);
      if (token) {
        const retryPath = path.replace(/\?ct=\d+$/, (kind === "attacks" || kind === "hunts") ? `?ct=${Date.now()}` : "");
        res = await httpJsonRequest("POST", `${baseUrl}${retryPath}`, payload, token);
      }
    }

    if (res.ok) {
      if (cacheKey && sig) {
        lastSentSig[cacheKey] = sig;
        lastSentAt[cacheKey] = Date.now();
        saveSentSigs();
      }
      setSyncState("ok", "Synchro OK");
    } else {
      nextRetryAt = Date.now() + RETRY_DELAY_MS;
      setSyncState("error", "Erreur synchro");
    }

    return res;
  }

  function archiveFinishedHunts(activeList, now = Date.now()) {
    const activeIds = new Set((activeList || []).map((h) => String(h.sig || h.id)));
    const prevStored = readJsonArray(STORAGE_KEYS.hunts);
    const history = readJsonArray(STORAGE_KEYS.huntHistory);
    const existingIds = new Set(history.map((item) => String(item.sig || item.id)));
    const myNorm = normalizePseudo(getDevUser());
    let added = false;

    for (const h of prevStored) {
      if (!h) continue;
      const id = String(h.sig || h.id);
      if (Number(h.arrivalAt || 0) <= now && !activeIds.has(id) && !existingIds.has(id)) {
        history.unshift({
          ...h,
          finishedAt: Number(h.arrivalAt) || now
        });
        existingIds.add(id);
        added = true;
        if (normalizePseudo(h.player) === myNorm) {
          const areaLabel = h.area ? ` (+${formatNumber(h.area)} cm²)` : "";
          spawnCelebrationBurst("hunt", `🏹 Chasse terminée${areaLabel}`);
        }
      }
    }

    if (added) {
      writeJsonArray(STORAGE_KEYS.huntHistory, history.slice(0, 25));
    }
  }

  function checkFinishedConvoysCelebration(now = Date.now()) {
    const rawMov = readJsonArray(STORAGE_KEYS.movements);
    const activeMov = [];
    const myNorm = normalizePseudo(getDevUser());
    let finishedMine = null;

    for (const m of rawMov) {
      if (!m) continue;
      if (Number(m.arrivalAt || 0) <= now - 5000) {
        if (m.type === "convoy") {
          const fromN = normalizePseudo((m.from && m.from.name) || m.createdBy || "");
          const toN = normalizePseudo((m.to && m.to.name) || "");
          if (fromN === myNorm || toN === myNorm) {
            finishedMine = m;
          }
        }
      } else {
        activeMov.push(m);
      }
    }

    if (activeMov.length !== rawMov.length) {
      writeJsonArray(STORAGE_KEYS.movements, activeMov);
    }

    if (finishedMine) {
      const peer = normalizePseudo((finishedMine.to && finishedMine.to.name) || "") === myNorm
        ? playerDisplayName((finishedMine.from && finishedMine.from.name) || "Alliance")
        : playerDisplayName((finishedMine.to && finishedMine.to.name) || "Alliance");
      spawnCelebrationBurst("convoy", `🚚 Convoi livré (${peer})`);
    }
  }

  function recordHuntBenchmark(huntItem, now = Date.now()) {
    if (!huntItem || !huntItem.area || huntItem.area <= 0) return;
    const totalDurationSec = Math.max(
      1,
      Math.round((Number(huntItem.arrivalAt || now) - Number(huntItem.firstSeenAt || huntItem.detectedAt || now)) / 1000)
    );
    const benchmarks = readJsonArray(STORAGE_KEYS.huntBenchmarks);
    const areaKey = Number(huntItem.area);
    const existingIdx = benchmarks.findIndex((b) => Number(b.area) === areaKey);

    const entry = {
      area: areaKey,
      durationSec: totalDurationSec,
      player: huntItem.player || getDevUser(),
      updatedAt: now
    };

    if (existingIdx >= 0) {
      const prev = benchmarks[existingIdx];
      benchmarks[existingIdx] = {
        ...prev,
        durationSec: Math.max(Number(prev.durationSec || 0), totalDurationSec),
        updatedAt: now
      };
    } else {
      benchmarks.unshift(entry);
    }

    const sorted = benchmarks
      .sort((a, b) => Number(b.updatedAt || 0) - Number(a.updatedAt || 0))
      .slice(0, 12);
    writeJsonArray(STORAGE_KEYS.huntBenchmarks, sorted);
  }

  function mergeRemoteHunts(remoteHunts) {
    const now = Date.now();
    const myNorm = normalizePseudo(getDevUser());
    const localList = readCleanTimedArray(STORAGE_KEYS.hunts, now);
    const mineLocal = localList.filter((h) => normalizePseudo(h.player) === myNorm);

    const othersRemote = remoteHunts
      .filter((m) => normalizePseudo(m.from && m.from.name) !== myNorm && Number(m.arrivalAt) > now)
      .map((m) => ({
        id: String(m.id),
        sig: String(m.id),
        type: "hunt",
        player: (m.from && m.from.name) || "Joueur",
        area: Number(m.area) || 0,
        source: m.source === "forum" ? "forum" : "",
        troops: [],
        arrivalLabel: m.arrivalLabel || "",
        firstSeenAt: Number(m.startAt) || now,
        detectedAt: Number(m.startAt) || now,
        arrivalAt: Number(m.arrivalAt),
        active: true
      }));

    const merged = dedupeForumHunts(mineLocal.concat(othersRemote));
    archiveFinishedHunts(merged, now);
    writeJsonArray(STORAGE_KEYS.hunts, merged);
    return merged;
  }

  function mergeRemoteAttacks(remoteAttacks) {
    const now = Date.now();
    const myNorm = normalizePseudo(getDevUser());
    const localList = readCleanTimedArray(STORAGE_KEYS.attacks, now);
    const mineLocal = localList.filter((a) => normalizePseudo(a.attacker) === myNorm);

    const othersRemote = remoteAttacks
      .filter((m) => normalizePseudo(m.from && m.from.name) !== myNorm && Number(m.arrivalAt) > now)
      .map((m) => {
        const targetName = (m.to && m.to.name) || "";
        const troops = Array.isArray(m.troops) ? m.troops : [];
        const totalAnts = Number(m.ants) || troops.reduce((s, t) => s + (Number(t.quantity) || 0), 0);
        return {
          id: String(m.id),
          sig: String(m.id),
          type: "attack",
          attacker: (m.from && m.from.name) || "Inconnu",
          target: targetName,
          targetPseudo: normalizePseudo(targetName),
          targetKind: m.targetKind || "",
          source: m.source === "forum" ? "forum" : "",
          troops,
          ants: totalAnts,
          arrivalLabel: m.arrivalLabel || "",
          detectedAt: Number(m.startAt) || now,
          arrivalAt: Number(m.arrivalAt),
          active: true
        };
      });

    // Ses propres attaques présentes sur le serveur mais absentes du local (lecture de la page Armée ratée, autre
    // appareil…) : on les remet pour que le joueur les voie aussi. La page Armée les retirera si elles n'y sont plus.
    const mineRestored = remoteAttacks
      .filter((m) => normalizePseudo(m.from && m.from.name) === myNorm && Number(m.arrivalAt) > now)
      .map((m) => {
        const troops = Array.isArray(m.troops) ? m.troops : [];
        const targetName = (m.to && m.to.name) || "";
        return {
          id: String(m.id),
          sig: String(m.id),
          type: "attack",
          attacker: (m.from && m.from.name) || getDevUser(),
          target: targetName,
          targetPseudo: normalizePseudo(targetName),
          targetKind: m.targetKind || "",
          source: m.source === "forum" ? "forum" : "",
          troops,
          ants: Number(m.ants) || troops.reduce((s, t) => s + (Number(t.quantity) || 0), 0),
          arrivalLabel: m.arrivalLabel || "",
          detectedAt: Number(m.startAt) || now,
          arrivalAt: Number(m.arrivalAt),
          active: true
        };
      })
      .filter((r) => !mineLocal.some((l) => sameAttackKey(l, r)));

    const merged = dedupeForumAttacks(mineLocal.concat(mineRestored, othersRemote));
    writeJsonArray(STORAGE_KEYS.attacks, merged);
    return merged;
  }

  function convoyPartiesKey(m) {
    const fromN = normalizePseudo((m.from && m.from.name) || m.createdBy || "");
    const toN = normalizePseudo((m.to && m.to.name) || "");
    return `${fromN}|${toN}|${Number(m.wood || 0)}|${Number(m.apples || 0)}`;
  }

  // Un même convoi ne doit exister qu'une fois (même règle que le Worker) :
  //  - mêmes parties + arrivées à moins de 3 min (bruit de mesure) ;
  //  - ou même durée affichée (+/- 5 s) : une relecture d'un compte à rebours figé garde la même durée,
  //    alors que deux vrais convois envoyés à des moments différents ont des durées restantes différentes ;
  //  - ou, si la durée est inconnue, arrivées à moins de 10 min.
  const CONVOY_SAME_TOL_MS = 180000;
  const CONVOY_LEGACY_TOL_MS = 10 * 60 * 1000;
  const CONVOY_SAME_DURATION_S = 5;
  const CONVOY_SAME_DURATION_MAX_GAP_MS = 12 * 3600 * 1000;

  // aLast : arrivée la plus tardive des copies déjà absorbées par `a` (la dérive répétée reste dans la tolérance)
  function convoySameCore(keyA, arrA, durA, keyB, arrB, durB, aLast) {
    if (keyA !== keyB) return false;
    const lo = Number(arrA || 0);
    const hi = Math.max(lo, Number(aLast || 0));
    const arr = Number(arrB || 0);
    const gap = arr < lo ? lo - arr : arr > hi ? arr - hi : 0;
    if (gap <= CONVOY_SAME_TOL_MS) return true;
    const da = Number(durA);
    const db = Number(durB);
    if (da > 0 && db > 0) return Math.abs(da - db) <= CONVOY_SAME_DURATION_S && gap <= CONVOY_SAME_DURATION_MAX_GAP_MS;
    return gap <= CONVOY_LEGACY_TOL_MS;
  }

  function isSameConvoy(a, b) {
    if (!a || !b) return false;
    if (a.id !== undefined && b.id !== undefined && String(a.id) === String(b.id)) return true;
    return convoySameCore(convoyPartiesKey(a), a.arrivalAt, a.duration, convoyPartiesKey(b), b.arrivalAt, b.duration);
  }

  // Garde, pour chaque convoi, la copie à l'arrivée la plus précoce (la dérive ne va que vers le futur).
  // keyOf / arrOf / durOf permettent de l'appliquer aussi bien aux mouvements qu'aux lignes d'affichage.
  function dedupeByConvoy(list, keyOf, arrOf, durOf, isConvoy = () => true) {
    const items = list.filter((x) => x && isConvoy(x));
    items.sort((x, y) => Number(arrOf(x)) - Number(arrOf(y)));
    const keptByKey = new Map();
    const dropped = new Set();
    for (const x of items) {
      const k = keyOf(x);
      const kept = keptByKey.get(k) || [];
      const same = kept.find((e) => convoySameCore(k, arrOf(e.item), durOf(e.item), k, arrOf(x), durOf(x), e.last));
      if (same) {
        dropped.add(x);
        same.last = Math.max(same.last, Number(arrOf(x)) || 0);
      } else {
        kept.push({ item: x, last: Number(arrOf(x)) || 0 });
        keptByKey.set(k, kept);
      }
    }
    return list.filter((x) => !dropped.has(x));
  }

  function dedupeConvoyList(list) {
    return dedupeByConvoy(
      list,
      convoyPartiesKey,
      (m) => m.arrivalAt,
      (m) => m.duration,
      (m) => m.type === "convoy"
    );
  }

  function convoyDedupeKey(m) {
    const fromN = normalizePseudo((m.from && m.from.name) || m.createdBy || "");
    const toN = normalizePseudo((m.to && m.to.name) || "");
    const wood = Number(m.wood || 0);
    const apples = Number(m.apples || 0);
    const arrMin = Math.round(Number(m.arrivalAt || 0) / 60000);
    return `${fromN}|${toN}|${wood}|${apples}|${arrMin}`;
  }

  function mergeRemoteConvoys(remoteConvoys) {
    const now = Date.now();
    checkFinishedConvoysCelebration(now);
    const localList = readCleanTimedArray(STORAGE_KEYS.movements, now);
    const combined = [];
    for (const m of localList) {
      if (m && Number(m.arrivalAt) > now) combined.push(m);
    }
    for (const m of remoteConvoys) {
      if (m && m.id !== undefined && Number(m.arrivalAt) > now) combined.push(m);
    }
    // Le Worker est la référence : ses convois sont déjà sans doublon, mais un cache local pollué par un
    // ancien script est nettoyé ici à chaque synchro.
    const merged = dedupeConvoyList(combined);

    writeJsonArray(STORAGE_KEYS.movements, merged);
    return merged;
  }

  let presenceByKey = {};
  // Onglet « Script » (visible par DEADKAT seulement) : version du script de chaque joueur, renvoyée par le Worker
  let scriptVersionByKey = {};
  let scriptPanelOpen = false;
  let scriptVersionsRev = 0;
  const SCRIPT_VIEWER_KEY = "deadkat";
  // Vrai seulement si DEADKAT est réellement connecté : pseudo enregistré ET jeton valide.
  // (Sans pseudo enregistré, getDevUser() renvoie « DEADKAT » par défaut : un joueur non connecté passait pour DEADKAT.)
  function isDeadkatSession() {
    return hasStoredDevUser() && normalizePseudo(getDevUser()) === SCRIPT_VIEWER_KEY && !!getStoredToken();
  }
  function isScriptViewer() {
    return isDeadkatSession();
  }
  // ---- Statuts d'accès (DEADKAT) : inscriptions à valider, passage recrue / membre ----
  let pendingAccess = [];
  let accessUsers = [];
  const notifiedPending = new Set();

  function workerBaseUrl() {
    return String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
  }

  async function loadAccessUsers() {
    if (!isScriptViewer()) return;
    const base = workerBaseUrl();
    const token = getStoredToken();
    if (!base || !token) return;
    const res = await httpJsonRequest("GET", `${base}/api/auth/users`, undefined, token);
    if (res.ok && res.data && Array.isArray(res.data.users)) {
      accessUsers = res.data.users;
      scriptVersionsRev++;
      renderGlobalBubble(true);
    }
  }

  // Appelée à chaque synchro : le Worker joint les inscriptions en attente pour l'administrateur
  function applyAccessInfo(data) {
    if (!isScriptViewer() || !data || !Array.isArray(data.pending)) return;
    const list = data.pending.filter((p) => p && p.pseudo);
    const before = pendingAccess.map((p) => p.pseudo).join("|");
    const after = list.map((p) => p.pseudo).join("|");
    pendingAccess = list;
    const fresh = list.filter((p) => !notifiedPending.has(normalizePseudo(p.pseudo)));
    fresh.forEach((p) => notifiedPending.add(normalizePseudo(p.pseudo)));
    if (fresh.length) {
      showImportedToast(`🔔 ${fresh.map((p) => p.pseudo).join(", ")} demande${fresh.length > 1 ? "nt" : ""} à rejoindre : ouvre « 🧩 Script »`);
    }
    if (before !== after) {
      scriptVersionsRev++;
      if (scriptPanelOpen) loadAccessUsers();
      renderGlobalBubble(true);
    }
  }

  // Réinitialisation directe du mot de passe d'un joueur par DEADKAT (admin).
  // Le Worker exige une session admin pour accepter cet appel (POST /api/auth/users) :
  // voir worker.js, qui réécrit le hash+sel du membre visé si un mot de passe est fourni.
  async function resetPasswordFor(pseudo) {
    if (!isScriptViewer() || !pseudo) return;
    const base = workerBaseUrl();
    const token = getStoredToken();
    if (!base || !token) return;
    const newPass = window.prompt(`Nouveau mot de passe pour ${pseudo} (4 caractères minimum) :`, "");
    if (newPass === null) return; // annulé
    if (newPass.length < 4) {
      showImportedToast("Mot de passe trop court (4 caractères minimum).");
      return;
    }
    if (!window.confirm(`Confirmer la réinitialisation du mot de passe de ${pseudo} ?`)) return;
    const res = await httpJsonRequest("POST", `${base}/api/auth/users`, { pseudo, password: newPass }, token);
    if (res.ok) {
      showImportedToast(`🔑 Mot de passe de ${pseudo} réinitialisé.`);
    } else {
      showImportedToast(`Erreur : ${(res.data && res.data.error) || res.error || "échec"}`);
    }
  }

  async function setAccessFor(pseudo, access) {
    const base = workerBaseUrl();
    const token = getStoredToken();
    if (!base || !token || !pseudo) return;
    if (access === "refuser" && !window.confirm(`Refuser et supprimer le compte de ${pseudo} ?`)) return;
    const res = await httpJsonRequest("POST", `${base}/api/auth/access`, { pseudo, access }, token);
    pendingAccess = pendingAccess.filter((p) => normalizePseudo(p.pseudo) !== normalizePseudo(pseudo));
    if (res.ok) {
      showImportedToast(access === "refuser" ? `${pseudo} refusé` : `${pseudo} : ${access === "membre" ? "membre" : "recrue"}`);
    } else {
      showImportedToast(`Erreur : ${(res.data && res.data.error) || res.error || "échec"}`);
    }
    // Même en cas d'erreur, l'entrée « en attente » a pu être nettoyée côté serveur (compte fantôme) :
    // on recharge toujours la liste pour refléter l'état réel.
    await loadAccessUsers();
    scriptVersionsRev++;
    renderGlobalBubble(true);
  }

  function buildAccessHtml() {
    const map = new Map();
    accessUsers.filter((u) => u && !u.isAdmin).forEach((u) => map.set(normalizePseudo(u.pseudo), { pseudo: u.pseudo, access: u.access || "membre" }));
    pendingAccess.forEach((p) => { if (!map.has(normalizePseudo(p.pseudo))) map.set(normalizePseudo(p.pseudo), { pseudo: p.pseudo, access: "pending" }); });
    const rows = Array.from(map.values());
    if (!rows.length) return "";
    const order = { pending: 0, recrue: 1, membre: 2 };
    rows.sort((a, b) => (order[a.access] ?? 3) - (order[b.access] ?? 3) || a.pseudo.localeCompare(b.pseudo, "fr", { sensitivity: "base" }));
    const label = { pending: "⏳ En attente", recrue: "👁 Recrue", membre: "✅ Membre" };
    const color = { pending: "#fbbf24", recrue: "#94a3b8", membre: "#34d399" };
    const btn = (u, a, t) =>
      `<button class="fmz-gb-btn" type="button" data-acc-set="${a}" data-acc-user="${esc(u.pseudo)}" style="margin-right:6px;margin-top:4px">${t}</button>`;
    const html = rows
      .map((u) => {
        const resetBtn =
          u.access === "pending"
            ? ""
            : `<button class="fmz-gb-btn" type="button" data-pwd-reset="${esc(u.pseudo)}" style="margin-right:6px;margin-top:4px">🔑 Réinitialiser le mot de passe</button>`;
        const actions =
          (u.access === "pending"
            ? btn(u, "membre", "✅ Membre") + btn(u, "recrue", "👁 Recrue") + btn(u, "refuser", "❌ Refuser")
            : u.access === "recrue"
              ? btn(u, "membre", "→ Membre")
              : btn(u, "recrue", "→ Recrue")) + resetBtn;
        return `
          <div class="fmz-gb-row">
            <div class="fmz-gb-row-top">
              <span>${esc(u.pseudo)}</span>
              <span style="color:${color[u.access] || "#94a3b8"};font-weight:700">${label[u.access] || esc(u.access)}</span>
            </div>
            <div class="fmz-gb-sub">${actions}</div>
          </div>`;
      })
      .join("");
    return `
      <div class="fmz-gb-summary" style="display:flex;flex-direction:column;gap:4px">
        <div><b>🔐 Accès des joueurs</b></div>
        <div style="color:#94a3b8;font-size:11px">Recrue : voit tout sauf les attaques et les chasses des autres. Membre : voit tout. Un changement s'applique à la prochaine synchro du joueur.</div>
      </div>
      ${html}
      <div style="height:8px"></div>`;
  }

  let presenceFetchedAt = 0;
  let presenceWriteMs = 3 * 60 * 1000;
  const presenceClearedLocal = {};
  const PRESENCE_ONLINE_MS = 8 * 60 * 1000;

  async function pullPresence(baseUrl, token, force = false) {
    // La présence n'est affichée que dans la bulle Stats : inutile de l'interroger en arrière-plan.
    if (!force && !isStatsBubbleOpen() && !scriptPanelOpen) return;
    if (Date.now() - presenceFetchedAt < (force ? 30 * 1000 : 3 * 60 * 1000)) return;
    presenceFetchedAt = Date.now();
    const res = await httpJsonRequest("GET", `${baseUrl}/api/presence`, undefined, token);
    if (!res.ok || !res.data || res.data.ok !== true) return;
    const map = {};
    const vmap = {};
    Object.values(res.data.players || {}).forEach((v) => {
      if (v && v.name) {
        map[normalizePseudo(v.name)] = Number(v.at) || 0;
        if (v.v) vmap[normalizePseudo(v.name)] = String(v.v);
      }
    });
    if (JSON.stringify(vmap) !== JSON.stringify(scriptVersionByKey)) scriptVersionsRev++;
    scriptVersionByKey = vmap;
    Object.keys(presenceClearedLocal).forEach((k) => {
      if ((map[k] || 0) <= presenceClearedLocal[k]) map[k] = 0;
    });
    presenceByKey = map;
    if (Number(res.data.writeMs) > 0) presenceWriteMs = Number(res.data.writeMs);
    try {
      renderGlobalBubble(false);
    } catch (e) {}
  }

  function presenceInfo(name) {
    const key = normalizePseudo(name);
    if (!key) return null;
    if (key === normalizePseudo(getDevUser())) return { online: true, text: "en ligne" };
    const at = presenceByKey[key];
    if (!at) return null;
    const ago = Math.max(0, Date.now() - at);
    if (ago < PRESENCE_ONLINE_MS) return { online: true, text: "en ligne" };
    const min = Math.round(ago / 60000);
    if (min < 60) return { online: false, text: `il y a ${Math.max(5, Math.round(min / 5) * 5)} min` };
    const h = Math.floor(min / 60);
    if (h < 24) return { online: false, text: `il y a ${h} h` };
    return { online: false, text: `il y a ${Math.floor(h / 24)} j` };
  }

  function presenceHtml(name) {
    const p = presenceInfo(name);
    if (!p) return "";
    return `<span class="fmz-gb-presence${p.online ? " on" : ""}" title="Vu actif avec le script (précision ~5 min)">${p.online ? "● " : ""}${esc(p.text)}</span>`;
  }

  async function requestPresenceRefresh() {
    try {
      if (!WORKER_CONFIG.enabled) return;
      const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
      const token = baseUrl ? getStoredToken() : "";
      if (token) await pullPresence(baseUrl, token, true);
    } catch (e) {}
  }

  // ---- Cadence de synchro adaptative -------------------------------------------------
  // Urgent (déplacement imminent) : 45 s · demandes de convoi ouvertes : 90 s · calme : 3 min puis 10 min
  // Inactif 10 min : 10 min · onglet caché : 15 min (resynchro immédiate au retour). Les compte à rebours restent 100 % locaux.
  let unchangedStreak = 0;
  let lastPullAt = 0;
  let pullTimer = null;

  function hasUrgentMovement(now) {
    const soon = now + 15 * 60 * 1000;
    const past = now - 60 * 1000;
    const keys = [STORAGE_KEYS.attacks, STORAGE_KEYS.movements];
    for (const key of keys) {
      const list = readJsonArray(key);
      for (const m of list) {
        const t = Number(m && m.arrivalAt);
        if (t > past && t < soon) return true;
      }
    }
    return false;
  }

  // Dernière action de l'utilisateur : un onglet laissé ouvert sans toucher interroge beaucoup moins le Worker.
  let lastUserActivityAt = Date.now();
  const IDLE_AFTER_MS = 10 * 60 * 1000;

  function computeSyncDelay() {
    if (document.hidden) return 5 * 60 * 1000;
    const now = Date.now();
    const idle = now - lastUserActivityAt > IDLE_AFTER_MS;
    if (hasUrgentMovement(now)) return idle ? 90000 : 30000;
    if (idle) return 10 * 60 * 1000;
    const hasOpenOrder = Array.isArray(convoyOrders) && convoyOrders.some((o) => o && o.status !== "done");
    if (hasOpenOrder) return unchangedStreak >= 4 ? 120000 : 60000;
    return unchangedStreak >= 4 ? 5 * 60 * 1000 : 90000;
  }

  function schedulePull(delay) {
    if (pullTimer) clearTimeout(pullTimer);
    pullTimer = setTimeout(runScheduledPull, Math.max(500, Number(delay) || 60000));
  }

  async function runScheduledPull() {
    pullTimer = null;
    try {
      const changed = await pullFromWorker(false);
      if (changed) renderGlobalBubble(true);
    } catch (e) {}
    let next = 60000;
    try {
      next = computeSyncDelay();
    } catch (e) {}
    schedulePull(next);
  }

  async function pullFromWorker(force = false) {
    if (!WORKER_CONFIG.enabled) {
      setSyncState("local", "Local seul");
      return false;
    }
    const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
    if (!baseUrl) {
      setSyncState("error", "URL manquante");
      return false;
    }
    if (force) {
      nextRetryAt = 0;
    }
    if (!claimSyncLeader(force)) return false;
    if (!force && Date.now() < nextRetryAt) {
      setSyncState("backoff", "Pause synchro");
      return false;
    }

    setSyncState("syncing", "Synchro…");
    let token = await ensureWorkerToken(baseUrl, false);
    if (!token) {
      nextRetryAt = Date.now() + RETRY_DELAY_MS;
      setSyncState("error", "Connexion requise");
      return false;
    }

    const syncQs = ["scope=active", `sv=${encodeURIComponent(SCRIPT_VERSION)}`];
    if (!force && (document.hidden || Date.now() - lastUserActivityAt > IDLE_AFTER_MS)) syncQs.push("bg=1");
    if (!force && lastSyncUpdatedAt) syncQs.push(`since=${lastSyncUpdatedAt}`);
    const syncUrl = `${baseUrl}/api/sync?${syncQs.join("&")}`;
    let res = await httpJsonRequest("GET", syncUrl, undefined, token);

    if (!res.ok && res.status === 401) {
      setStoredToken("");
      token = await ensureWorkerToken(baseUrl, true);
      if (token) {
        res = await httpJsonRequest("GET", syncUrl, undefined, token);
      }
    }

    if (!res.ok) {
      nextRetryAt = Date.now() + RETRY_DELAY_MS;
      setSyncState("error", "Erreur synchro");
      return false;
    }

    setSyncState("ok", "Synchro OK");
    const data = res.data || {};
    lastPullAt = Date.now();
    try { applyAccessInfo(data); } catch (e) {}
    const remoteStamp = typeof data.updatedAt === "number" ? data.updatedAt : null;
    // Rien de nouveau : on peut avancer tout de suite. Sinon la version n'est mémorisée qu'une fois les données
    // appliquées (une erreur en cours de route ne doit pas faire croire que tout est à jour).
    if (data.unchanged && remoteStamp !== null) lastSyncUpdatedAt = remoteStamp;
    savePullState();
    if (data.unchanged) unchangedStreak++;
    else unchangedStreak = 0;

    pullPresence(baseUrl, token).catch(() => {});

    if (data.unchanged) return false;

    if (Array.isArray(data.members) && data.members.length) {
      applyMembersAuth(data.members, "remote");
    }
    try {
      const cfgData = {};
      if ("colonies" in data) cfgData.colonies = data.colonies;
      if ("coords" in data) cfgData.coords = data.coords;
      if ("shares" in data) cfgData.shares = data.shares;
      if ("partners" in data) cfgData.partners = data.partners;
      if ("enemies" in data) cfgData.enemies = data.enemies;
      applyRemoteAllianceCfg(cfgData);
    } catch (e) {}

    // Auto-réparation : si le Worker connaît moins de joueurs que ce navigateur (base vidée / incomplète),
    // on oublie les empreintes d'envoi pour que le prochain scan renvoie la liste complète.
    try {
      const remoteCount = Array.isArray(data.players) ? data.players.filter((p) => p && Number(p.tdc) > 0).length : 0;
      const localCount = Object.entries(readAllianceTdcMap()).filter(
        ([k, v]) => k && !k.startsWith("_") && v && v.source === "alliance_page" && Number(v.tdc) > 0
      ).length;
      if (localCount > remoteCount) {
        delete lastSentSig.lddlp_players; delete lastSentAt.lddlp_players;
        delete lastSentSig.lddlp_stats; delete lastSentAt.lddlp_stats;
        saveSentSigs(true);
        pushLocalPlayersToWorker();
      }
    } catch (e) {}

    if (Array.isArray(data.players)) {
      ingestRemotePlayersTdc(data.players);
    } else if (data.state && Array.isArray(data.state.players)) {
      ingestRemotePlayersTdc(data.state.players);
    }

    const rawStats =
      data.stats ||
      data.statistics ||
      (data.state && (data.state.stats || data.state.statistics)) ||
      null;
    if (rawStats && typeof rawStats === "object") {
      ingestRemoteStats(rawStats);
    }

    const allMovements = Array.isArray(data.movements) ? data.movements : [];
    mergeRemoteHunts(allMovements.filter((m) => m && m.type === "hunt"));
    mergeRemoteAttacks(allMovements.filter((m) => m && m.type === "attack"));
    mergeRemoteConvoys(allMovements.filter((m) => m && m.type === "convoy"));

    if (Array.isArray(data.orders)) {
      const remoteOrders = data.orders.filter((o) => o && o.id).map((o) => ({
        ...o,
        deliveries: Array.isArray(o.deliveries) ? o.deliveries : []
      }));
      applyPendingOrderOps(remoteOrders);
      convoyOrders = remoteOrders;
      writeJsonArray(STORAGE_KEYS.convoyOrders, convoyOrders);
    }

    // Livraisons pas encore confirmées par le Worker : nouvel essai à chaque synchro
    try { flushPendingOrderOps(); } catch (e) {}

    if (remoteStamp !== null) {
      lastSyncUpdatedAt = remoteStamp;
      savePullState();
    }
    return true;
  }

  // Seule la page "alliance.php?Membres" (sans autre paramètre) est celle de NOTRE alliance.
  function isOwnMembersUrl() {
    return /(?:^\?|&)membres(?:[=&/]|$)/i.test(window.location.search);
  }

  function isMembersPageView() {
    if (!PATH.includes("alliance.php")) return false;
    const bodyText = document.body ? document.body.innerText || "" : "";
    const hasMembersTitle = /membres/i.test(bodyText) || SEARCH.includes("membres") || HREF.includes("membres");
    if (!hasMembersTitle) return false;
    return /\bpseudo\b|\bjoueur\b|\bmembre\b/i.test(bodyText) && /\bterrain\b|\btdc\b|\bcm(?:²|2)\b|\bsuperficie\b/i.test(bodyText);
  }

  // ---- Rangs d'alliance : G = Greniers, P = Passeurs, C = Chasseurs, + recrues ----
  // 100 % local : la page Membres est lue, la correspondance pseudo → rang est gardée dans le navigateur
  // et réutilisée pour colorer les pseudos partout dans le script. Aucun appel réseau.
  const RANK_MAP_KEY = "fmz_member_ranks_v1";
  const RANK_LABELS = { C: "Chasseurs", G: "Greniers", P: "Passeurs", R: "Recrues" };
  /* RANK-CORE-START */
  // Priorité si plusieurs tags : C, puis G, puis P, puis recrue.
  function parseRankTag(rawText) {
    const t = String(rawText || "").replace(/\s+/g, " ").trim();
    if (!t) return { type: "", tag: "" };
    const edge = "(?:^|[^A-Za-zÀ-ÿ0-9])";
    const end = "(?![A-Za-zÀ-ÿ0-9])";
    if (new RegExp(edge + "C" + end).test(t)) return { type: "C", tag: "C" };
    // G seul (ou G1, G2…) = grenier
    const g = t.match(new RegExp(edge + "G(\\d{1,2})?" + end));
    if (g) return { type: "G", tag: "G" + (g[1] || "") };
    // Passeur : un palier S, XS, M, X, XL ou XXL juste devant (ex. "S Passeur", "M P3") fixe son palier de part, qui prévaut sur le poids de passeur.
    const pLv = () => {
      const m = t.match(new RegExp(edge + "(XXL|XL|XS|S|M|X)[^A-Za-zÀ-ÿ0-9]*(?:P\\d{1,2}|passeurs?)" + end, "i"));
      return m ? m[1].toUpperCase() : "";
    };
    const pm = t.match(new RegExp(edge + "P(\\d{1,2})" + end));
    if (pm) { const lv = pLv(); return { type: "P", tag: "P" + pm[1], ...(lv ? { lv } : {}) }; }
    // Rôles écrits en toutes lettres (ex. "Chef // Grenier", "Passeur // Gestionnaire chaine",
    // "Diplomate // Chasseur") : même priorité C, puis G, puis P, puis recrue.
    const word = (w) => new RegExp(edge + w + "s?" + end, "i");
    if (word("chasseur").test(t)) return { type: "C", tag: "C" };
    const gw = t.match(new RegExp(edge + "grenier" + "s?(?:\\s*(\\d{1,2}))?" + end, "i"));
    if (gw) return { type: "G", tag: "G" + (gw[1] || "") };
    const pw = t.match(new RegExp(edge + "passeur" + "s?(?:\\s*(\\d{1,2}))?" + end, "i"));
    if (pw) { const lv = pLv(); return { type: "P", tag: "P" + (pw[1] || ""), ...(lv ? { lv } : {}) }; }
    if (/recrue/i.test(t)) {
      // Palier de part : une lettre isolee S, M ou X dans le grade (ex. "S Recrue 5")
      const lv = t.match(new RegExp(edge + "(XXL|XL|XS|S|M|X)" + end));
      return { type: "R", tag: "recrue", lv: lv ? lv[1] : "" };
    }
    return { type: "", tag: "" };
  }
  /* RANK-CORE-END */

  let rankMapCache = null;
  let rankMapCacheAt = 0;

  function readRankMap() {
    const now = Date.now();
    if (rankMapCache && now - rankMapCacheAt < 3000) return rankMapCache;
    let map = {};
    try {
      const parsed = JSON.parse(localStorage.getItem(RANK_MAP_KEY) || "{}");
      if (parsed && typeof parsed === "object") map = parsed;
    } catch (e) {}
    rankMapCache = map;
    rankMapCacheAt = now;
    return map;
  }

  function writeRankMap(map) {
    rankMapCache = map;
    rankMapCacheAt = Date.now();
    try {
      localStorage.setItem(RANK_MAP_KEY, JSON.stringify(map));
    } catch (e) {}
  }

  function rankOf(name) {
    const key = normalizePseudo(name);
    if (!key) return null;
    const r = readRankMap()[key];
    return r && r.t ? r : null;
  }

  // Grade affiché à gauche du pseudo : [G1], [P2], [C], [R] (recrue)
  function rankBadgeText(r) {
    if (!r || !r.t) return "";
    if (r.t === "P" && r.lv) return `[${r.lv} ${r.tag}]`;
    if (r.t === "G" || r.t === "P") return `[${r.tag}]`;
    if (r.t === "R") return r.lv ? `[R-${r.lv}]` : "[R]";
    return `[${r.t}]`;
  }

  // Version texte brut (messages, confirmations) : "[P1] Pseudo"
  function rankPrefix(name) {
    const b = rankBadgeText(rankOf(name));
    return b ? b + " " : "";
  }

  // Pseudo prêt à afficher dans l'interface du script : "[P1] Pseudo", coloré selon son rang (sinon texte simple).
  function pnHtml(name) {
    const r = rankOf(name);
    if (!r) return esc(name);
    const label = RANK_LABELS[r.t] + (r.t === "G" || r.t === "P" ? " · " + r.tag : "");
    return `<span class="fmz-rk fmz-rk-${r.t}" title="${esc(label)}">${esc(rankBadgeText(r))} ${esc(name)}</span>`;
  }

  // Un joueur de l'alliance (ou un ennemi enregistré) peut ouvrir sa page joueur
  function isLinkablePlayer(name) {
    const k = normalizePseudo(name);
    if (!k) return false;
    return getKnownAllianceKeys().has(k) || !!getEnemyByName(name);
  }

  // Pseudo cliquable : un clic ouvre la page joueur (voir handleGlobalBubbleClick)
  // ---- Onglet « Script » (DEADKAT) : qui a quelle version du script ----
  function buildScriptVersionsHtml(now) {
    const me = normalizePseudo(getDevUser());
    const names = new Map();
    const auth = readMembersAuth();
    if (auth && Array.isArray(auth.names) && auth.names.length) auth.names.forEach((n) => names.set(normalizePseudo(n), n));
    else getKnownAllianceKeys().forEach((k) => names.set(k, k));
    names.set(me, getDevUser());

    // Dernière version connue : la plus haute vue chez un joueur, chez toi ou sur GitHub
    let latest = SCRIPT_VERSION;
    Object.values(scriptVersionByKey).forEach((v) => { if (compareScriptVersions(latest, v) > 0) latest = v; });
    if (updateAvailableInfo.remoteVersion && compareScriptVersions(latest, updateAvailableInfo.remoteVersion) > 0) latest = updateAvailableInfo.remoteVersion;

    const rows = Array.from(names.entries()).map(([key, name]) => {
      const v = key === me ? SCRIPT_VERSION : scriptVersionByKey[key] || "";
      const state = !v ? "unknown" : compareScriptVersions(v, latest) > 0 ? "old" : "ok";
      return { key, name, v, state };
    });
    const order = { old: 0, unknown: 1, ok: 2 };
    rows.sort((a, b) =>
      order[a.state] - order[b.state] ||
      (a.state === "old" ? -compareScriptVersions(a.v, b.v) : 0) ||
      a.name.localeCompare(b.name, "fr", { sensitivity: "base" })
    );
    const nOk = rows.filter((r) => r.state === "ok").length;
    const nOld = rows.filter((r) => r.state === "old").length;
    const nUnk = rows.filter((r) => r.state === "unknown").length;
    const color = { ok: "#34d399", old: "#fbbf24", unknown: "#94a3b8" };

    const rowsHtml = rows
      .map((r) => {
        const p = presenceInfo(r.name);
        const seen = p ? (p.online ? "● en ligne" : p.text) : "jamais vu";
        const label = r.v ? `v${esc(r.v)}` : "inconnue";
        return `
          <div class="fmz-gb-row">
            <div class="fmz-gb-row-top">
              <span>${pnLinkHtml(r.name)}</span>
              <span style="color:${color[r.state]};font-weight:700">${label}${r.state === "old" ? " ⬆️" : ""}</span>
            </div>
            <div class="fmz-gb-sub">${esc(seen)}</div>
          </div>`;
      })
      .join("");

    return `
      <div class="fmz-gb-head">
        <b>🧩 Versions du script</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-sv-refresh" class="fmz-gb-btn" type="button" title="Rafraîchir maintenant">🔄</button>
          <button id="fmz-gb-sv-close" class="fmz-gb-btn" type="button" title="Fermer">✕ Fermer</button>
        </div>
      </div>
      ${buildAccessHtml()}
      <div class="fmz-gb-summary" style="display:flex;flex-direction:column;gap:4px">
        <div>Dernière version : <b>v${esc(latest)}</b></div>
        <div><span style="color:${color.ok}">✔ ${nOk} à jour</span> · <span style="color:${color.old}">⬆️ ${nOld} en retard</span> · <span style="color:${color.unknown}">? ${nUnk} inconnue${nUnk > 1 ? "s" : ""}</span></div>
        <div style="color:#94a3b8;font-size:11px">La version est relevée à la synchro d'un joueur actif. « Inconnue » : pas encore vu depuis cette mise à jour du Worker et du script.</div>
      </div>
      ${rowsHtml || `<div class="fmz-gb-empty">Aucun membre connu.</div>`}
    `;
  }

  function pnLinkHtml(name) {
    const inner = pnHtml(name);
    if (!normalizePseudo(name)) return inner;
    return `<span class="fmz-pl-link" data-open-player="${esc(playerDisplayName(name))}" title="Actions sur ce joueur">${inner}</span>`;
  }

  // ===== Menu d'actions au clic sur un pseudo : profil, fiche du script, message, convoi, attaque =====
  const PENDING_PROFILE_ACTION_KEY = "fmz_pending_profile_action_v1";

  // Fiche joueur du script (ancien comportement du clic sur un pseudo)
  function openPlayerSheet(rawName) {
    const nKey = normalizePseudo(rawName);
    if (!nKey) return;
    selectedPlayerKey = getKnownAllianceKeys().has(nKey) ? nKey : rawName;
    selectedPlayerTab = "combats";
    allianceStatsPageOpen = false;
    scriptPanelOpen = false;
    setStatsBubbleOpen(false);
    setGlobalBubbleOpen(false);
    setConvoyBubbleOpen(false);
    setAllianceBubbleOpen(false);
    setEnemiesBubbleOpen(false);
    setPlayersBubbleOpen(true);
    renderGlobalBubble(true);
  }

  function closePlayerMenu() {
    const m = document.getElementById("fmz-pl-menu");
    if (m) m.remove();
  }

  function ensurePlayerMenuStyles() {
    if (document.getElementById("fmz-pl-menu-style")) return;
    const st = document.createElement("style");
    st.id = "fmz-pl-menu-style";
    st.textContent = `
      .fmz-pl-link{cursor:pointer;text-decoration:underline dotted rgba(148,163,184,.65);text-underline-offset:2px}
      #fmz-pl-menu{position:fixed;z-index:2147483647;min-width:200px;max-width:calc(100vw - 16px);background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:12px;box-shadow:0 10px 32px rgba(0,0,0,.65);padding:6px;font:14px/1.3 sans-serif}
      #fmz-pl-menu .fmz-pl-menu-h{padding:6px 10px 8px;font-weight:700;color:#fcd34d;border-bottom:1px solid #334155;margin-bottom:4px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      #fmz-pl-menu button{display:block;width:100%;text-align:left;padding:10px 12px;margin:0;border:0;border-radius:8px;background:transparent;color:#f8fafc;font:inherit;cursor:pointer}
      #fmz-pl-menu button:hover,#fmz-pl-menu button:active{background:#1e293b}
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function showPlayerMenu(anchorEl, rawName) {
    const name = playerDisplayName(rawName);
    if (!name) return;
    closePlayerMenu();
    ensurePlayerMenuStyles();
    const isMe = normalizePseudo(name) === normalizePseudo(getDevUser());
    const items = [{ act: "profile", label: "👤 Profil Fourmizzz" }];
    if (isLinkablePlayer(name)) items.push({ act: "sheet", label: "📋 Fiche (script)" });
    if (!isMe) {
      items.push({ act: "message", label: "✉️ Envoyer un message" });
      items.push({ act: "convoy", label: "🚚 Envoyer un convoi" });
      items.push({ act: "attack", label: "⚔️ Attaquer" });
    }
    const m = document.createElement("div");
    m.id = "fmz-pl-menu";
    m.setAttribute("data-name", name);
    m.innerHTML = `<div class="fmz-pl-menu-h">${esc(name)}</div>` +
      items.map((it) => `<button type="button" data-pl-act="${it.act}">${it.label}</button>`).join("");
    document.body.appendChild(m);
    const r = anchorEl.getBoundingClientRect();
    const mw = m.offsetWidth, mh = m.offsetHeight;
    const left = Math.max(8, Math.min(r.left, window.innerWidth - mw - 8));
    let top = r.bottom + 6;
    if (top + mh > window.innerHeight - 8) top = Math.max(8, r.top - mh - 6);
    m.style.left = left + "px";
    m.style.top = top + "px";
  }

  function runPlayerAction(act, name) {
    closePlayerMenu();
    const profileUrl = `/Membre.php?Pseudo=${encodeURIComponent(name)}`;
    if (act === "profile") { window.location.href = profileUrl; return; }
    if (act === "sheet") { openPlayerSheet(name); return; }
    if (act === "convoy") {
      queuePendingCommerceFill({ recipient: name, apples: 0, wood: 0 });
      try { setConvoyBubbleOpen(false); } catch (e) {}
      window.location.href = "/commerce.php";
      return;
    }
    if (act === "message" || act === "attack") {
      // On passe par la page profil du joueur, qui porte les liens « Envoyer un message » / « Attaquer » du site
      try {
        sessionStorage.setItem(PENDING_PROFILE_ACTION_KEY, JSON.stringify({ act, name, expiresAt: Date.now() + 30 * 1000 }));
      } catch (e) {}
      window.location.href = profileUrl;
    }
  }

  // Sur la page profil : clique automatiquement le lien du site demandé depuis le menu
  function runPendingProfileAction() {
    if (!window.location.pathname.toLowerCase().endsWith("membre.php")) return;
    let raw = "";
    try { raw = sessionStorage.getItem(PENDING_PROFILE_ACTION_KEY) || ""; } catch (e) {}
    if (!raw) return;
    let data = null;
    try { data = JSON.parse(raw); } catch (e) {}
    const drop = () => { try { sessionStorage.removeItem(PENDING_PROFILE_ACTION_KEY); } catch (e) {} };
    if (!data || Number(data.expiresAt || 0) < Date.now()) {
      drop();
      if (data) showImportedToast("Lien introuvable sur la page profil : utilise les boutons du site");
      return;
    }
    let pseudo = "";
    new URLSearchParams(window.location.search).forEach((v, k) => { if (k.toLowerCase() === "pseudo") pseudo = v; });
    if (normalizePseudo(pseudo) !== normalizePseudo(data.name)) return;
    const re = data.act === "message" ? /envoyer un message|message/i : /attaquer/i;
    const el = Array.from(document.querySelectorAll("a, button, input[type='submit'], input[type='button']"))
      .filter((x) => !x.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #fmz-pl-menu"))
      .find((x) => re.test(String(x.textContent || x.value || "")));
    if (!el) return; // réessaie au prochain passage (la page peut encore se charger) jusqu'à expiration
    drop();
    el.click();
  }

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    const item = t.closest("#fmz-pl-menu [data-pl-act]");
    if (item) {
      e.preventDefault();
      e.stopPropagation();
      const menu = document.getElementById("fmz-pl-menu");
      runPlayerAction(item.getAttribute("data-pl-act"), (menu && menu.getAttribute("data-name")) || "");
      return;
    }
    const link = t.closest("[data-open-player]");
    if (link) {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      showPlayerMenu(link, link.getAttribute("data-open-player") || "");
      return;
    }
    if (!t.closest("#fmz-pl-menu")) closePlayerMenu();
  }, true);
  // ===== Planification d'attaques (onglet « 📅 », réservé à DEADKAT) =====
  // Le script ne construit aucune requête : il recharge la page, ouvre la page d'attaque comme un clic de lien,
  // remplit le formulaire du site et clique sur son bouton « Attaquer … ». Simulation activée par défaut.
  const SCHED_KEY = "fmz_sched_v1";
  const SCHED_MAX_ACTIVE = 3;
  const SCHED_PREP_MS = 120 * 1000; // on ouvre la page d'attaque 2 min avant l'heure de lancement
  const SCHED_CONFIRM_MS = 5000; // compte à rebours visible avant le clic
  const SCHED_UI_SEL = ".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #fmz-sch-panel, #fmz-sch-banner";
  const SCHED_STATUS_LABEL = {
    pending: "⏳ En attente",
    navigating: "🧭 Ouverture de la page d'attaque",
    ready: "✅ Prête, envoi à l'heure",
    sent: "⚔️ Envoyée",
    simulated: "🧪 Simulée (rien envoyé)",
    cancelled: "🚫 Annulée",
    failed: "❌ Échec",
    missed: "⌛ Manquée"
  };
  let schedPanelOpen = false;
  let schedLaunching = false;

  function schedRead() {
    try {
      const a = JSON.parse(localStorage.getItem(SCHED_KEY) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }
  function schedWrite(list) {
    try { localStorage.setItem(SCHED_KEY, JSON.stringify(list.slice(-30))); } catch (e) {}
  }
  function schedActive(j) {
    return j && (j.status === "pending" || j.status === "navigating" || j.status === "ready");
  }
  function schedUpdate(id, patch) {
    const l = schedRead();
    const j = l.find((x) => x.id === id);
    if (j) { Object.assign(j, patch); schedWrite(l); }
    return j || null;
  }
  function schedFmt(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${p(d.getDate())}/${p(d.getMonth() + 1)} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }
  function schedToLocalInput(ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}T${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  }

  // « Jeune Soldate Naine = 100000 » ou « Soldate : tout », une unité par ligne
  function schedParseTroops(text) {
    const out = [];
    const errors = [];
    String(text || "").split(/\n/).forEach((raw) => {
      const line = raw.trim();
      if (!line) return;
      const m = line.match(/^(.+?)\s*[=:]\s*(.+)$/);
      if (!m) { errors.push(`Ligne illisible : « ${line} »`); return; }
      const unit = foldName(m[1]);
      if (!ATTACK_UNIT_LABELS.includes(unit)) { errors.push(`Unité inconnue : « ${m[1].trim()} »`); return; }
      const rawQty = m[2].trim().toLowerCase();
      if (/^(tout|toutes?|max)$/.test(rawQty)) { out.push({ unit, qty: "max" }); return; }
      const q = parseFrInt(rawQty);
      if (!q || q <= 0) { errors.push(`Quantité invalide : « ${line} »`); return; }
      out.push({ unit, qty: q });
    });
    return { troops: out, errors };
  }

  function schedUnitRows() {
    const skip = ["hidden", "submit", "button", "checkbox", "radio", "image", "reset"];
    const rows = [];
    document.querySelectorAll("tr").forEach((tr) => {
      if (tr.closest(SCHED_UI_SEL)) return;
      const first = tr.querySelector("td, th");
      if (!first) return;
      const label = foldName(first.textContent);
      if (!ATTACK_UNIT_LABELS.includes(label)) return;
      const input = Array.from(tr.querySelectorAll("input")).find((el) => !el.disabled && !skip.includes(String(el.type || "text").toLowerCase()));
      if (input) rows.push({ label, tr, input });
    });
    return rows;
  }

  function schedSetValue(input, v) {
    try { input.focus(); } catch (e) {}
    input.value = String(v);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  }

  function schedFindAttackButton() {
    return Array.from(document.querySelectorAll("button, input[type='submit'], input[type='button']")).find(
      (el) => !el.closest(SCHED_UI_SEL) && /^\s*attaquer\s+\S/i.test(String(el.value || el.textContent || ""))
    ) || null;
  }

  function schedPageTargetIs(job) {
    if (!IS_ENNEMIE) return false;
    return normalizePseudo(getAttackPageTargetPseudo()) === normalizePseudo(job.target);
  }

  // Remplit le formulaire de la page d'attaque (sans rien envoyer). Retourne { ok, msg }
  function schedFillForm(job) {
    if (!IS_ENNEMIE) return { ok: false, msg: "Pas sur la page d'attaque (ennemie.php)" };
    if (!schedPageTargetIs(job)) return { ok: false, msg: "La page d'attaque ne vise pas " + job.target };
    // Lieu visé
    if (job.kind) {
      const sel = Array.from(document.querySelectorAll("select")).find((el) => {
        if (el.closest(SCHED_UI_SEL)) return false;
        return Array.from(el.options).some((o) => /terrain|fourmili|d[oô]me/i.test(o.textContent || ""));
      });
      if (!sel) return { ok: false, msg: "Menu du lieu visé introuvable" };
      const re = job.kind === "Dôme" ? /d[oô]me|loge/i : job.kind === "Fourmilière" ? /fourmili/i : /terrain/i;
      const opt = Array.from(sel.options).find((o) => re.test(o.textContent || ""));
      if (!opt) return { ok: false, msg: "Lieu « " + job.kind + " » introuvable" };
      sel.value = opt.value;
      sel.dispatchEvent(new Event("change", { bubbles: true }));
    }
    // Armée
    const rows = schedUnitRows();
    if (!rows.length) return { ok: false, msg: "Champs d'armée introuvables" };
    let total = 0;
    const missing = [];
    const maxOfRow = (row) => {
      let best = 0;
      row.tr.querySelectorAll("td, th").forEach((c) => {
        if (c.contains(row.input)) return;
        String(c.textContent || "").replace(/(\d[\d\s\u00a0]*)/g, (m) => { const n = parseFrInt(m); if (n > best) best = n; return m; });
      });
      return best;
    };
    const wantsAll = (job.troops || []).some((t) => t.unit === "*");
    if (wantsAll) {
      rows.forEach((row) => {
        const q = maxOfRow(row);
        if (q > 0) { schedSetValue(row.input, q); total += q; }
      });
    }
    (job.troops || []).filter((t) => t.unit !== "*").forEach((t) => {
      const row = rows.find((r) => r.label === t.unit);
      if (!row) { missing.push(t.unit); return; }
      let qty = t.qty;
      if (qty === "max") {
        let best = 0;
        row.tr.querySelectorAll("td, th").forEach((c) => {
          if (c.contains(row.input)) return;
          String(c.textContent || "").replace(/(\d[\d\s\u00a0]*)/g, (m) => { const n = parseFrInt(m); if (n > best) best = n; return m; });
        });
        qty = best;
      }
      if (!qty || qty <= 0) { missing.push(t.unit + " (quantité 0)"); return; }
      schedSetValue(row.input, qty);
      total += qty;
    });
    if (missing.length) return { ok: false, msg: "Unités non remplies : " + missing.join(", ") };
    if (total <= 0) return { ok: false, msg: "Aucune fourmi à envoyer" };
    return { ok: true, msg: `Formulaire rempli : ${formatNumber(total)} fourmis → ${job.target}`, ants: total };
  }

  function schedOnProfileOf(job) {
    if (!window.location.pathname.toLowerCase().endsWith("membre.php")) return false;
    let pseudo = "";
    new URLSearchParams(window.location.search).forEach((v, k) => { if (k.toLowerCase() === "pseudo") pseudo = v; });
    return normalizePseudo(pseudo) === normalizePseudo(job.target);
  }

  // Sur le profil, « Attaquer : Terrain de chasse / Fourmilière / Loge Impériale » sont des liens ennemie.php?Attaquer=…&lieu=…
  // (avec un jeton propre à la page : on clique le lien du site, on ne reconstruit jamais l'adresse).
  function schedFindProfileAttackLink(job) {
    if (!schedOnProfileOf(job)) return null;
    const kindRe = job.kind === "Dôme" ? /loge|d[oô]me/i : job.kind === "Fourmilière" ? /fourmili/i : /terrain/i;
    const anchors = Array.from(document.querySelectorAll("a[href]")).filter(
      (a) => !a.closest(SCHED_UI_SEL) && /ennemie\.php\?[^#]*attaquer=/i.test(a.getAttribute("href") || "")
    );
    return anchors.find((a) => kindRe.test(a.textContent || "")) || null;
  }

  function schedGoToProfile(job) {
    // Un lien vers le profil sur la page ? On clique dessus comme un joueur. Sinon, ouverture de la page profil.
    const sel = `a[href*="Pseudo=${encodeURIComponent(job.target)}"], a[href*="pseudo=${encodeURIComponent(job.target)}"]`;
    let link = null;
    try { link = Array.from(document.querySelectorAll(sel)).find((a) => !a.closest(SCHED_UI_SEL)); } catch (e) {}
    if (link) link.click();
    else window.location.href = `/Membre.php?Pseudo=${encodeURIComponent(job.target)}`;
  }

  function schedEnsureStyles() {
    if (document.getElementById("fmz-sch-style")) return;
    const st = document.createElement("style");
    st.id = "fmz-sch-style";
    st.textContent = `
      #fmz-sch-panel{position:fixed;left:8px;right:8px;bottom:70px;max-height:calc(100vh - 150px);overflow:auto;z-index:2147483000;background:#0f172a;color:#f8fafc;border:1px solid #475569;border-radius:14px;box-shadow:0 12px 34px rgba(0,0,0,.65);padding:12px;font:14px/1.35 sans-serif}
      #fmz-sch-panel h3{margin:0 0 8px;font-size:16px;color:#fcd34d}
      #fmz-sch-panel label{display:block;margin:8px 0 3px;font-size:12px;color:#cbd5e1}
      #fmz-sch-panel input[type=text],#fmz-sch-panel input[type=datetime-local],#fmz-sch-panel select,#fmz-sch-panel textarea{width:100%;box-sizing:border-box;background:#020617;color:#f8fafc;border:1px solid #334155;border-radius:8px;padding:8px;font:inherit}
      #fmz-sch-panel textarea{min-height:64px}
      #fmz-sch-panel .row{display:flex;gap:8px;flex-wrap:wrap;margin-top:10px}
      #fmz-sch-panel button{background:#1e293b;color:#f8fafc;border:1px solid #475569;border-radius:8px;padding:9px 12px;font:inherit;cursor:pointer}
      #fmz-sch-panel button.primary{background:#b45309;border-color:#f59e0b}
      #fmz-sch-panel .job{border-top:1px solid #334155;margin-top:10px;padding-top:8px}
      #fmz-sch-panel .muted{color:#94a3b8;font-size:12px}
      #fmz-sch-msg{margin-top:8px;min-height:16px;color:#fca5a5;font-size:13px}
      #fmz-sch-banner{position:fixed;top:8px;left:8px;right:8px;z-index:2147483100;background:#7c2d12;color:#fff;border:1px solid #f59e0b;border-radius:12px;padding:10px 12px;font:14px/1.3 sans-serif;display:flex;gap:10px;align-items:center;justify-content:space-between;box-shadow:0 8px 24px rgba(0,0,0,.6)}
      #fmz-sch-banner button{background:#111827;color:#fff;border:1px solid #f59e0b;border-radius:8px;padding:8px 12px;font:inherit;cursor:pointer}
      #fmz-gb-sch-fab.active{outline:2px solid #fcd34d}
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  function schedJobsHtml() {
    const list = schedRead().slice().reverse();
    if (!list.length) return `<div class="muted">Aucune programmation.</div>`;
    return list.map((j) => {
      const troops = (j.troops || []).map((t) => `${t.unit === "*" ? "Toutes les unités" : esc(schedCap(t.unit))} ${t.qty === "max" ? "(tout)" : formatNumber(t.qty)}`).join(", ");
      return `<div class="job">
        <div><b>${esc(j.target)}</b> · ${esc(j.kind === "Dôme" ? "Loge Impériale" : (j.kind || "Terrain de chasse"))} · ${esc(SCHED_STATUS_LABEL[j.status] || j.status)}${j.simulate ? " · 🧪 simulation" : ""}</div>
        <div class="muted">Lancement : ${schedFmt(j.launchAt)}${j.refreshAt ? " · Actualisation : " + schedFmt(j.refreshAt) : ""}</div>
        <div class="muted">${troops}</div>
        ${j.log ? `<div class="muted">${esc(j.log)}</div>` : ""}
        ${schedActive(j) ? `<div class="row"><button type="button" data-sch="cancel" data-id="${esc(j.id)}">Annuler</button></div>` : ""}
      </div>`;
    }).join("");
  }

  function schedCap(label) {
    return String(label || "").replace(/(^|\s)(\S)/g, (m, sp, c) => sp + c.toUpperCase());
  }
  function schedUnitRowHtml(unit, qty) {
    const opts = [`<option value="*"${unit === "*" ? " selected" : ""}>Toutes les unités</option>`]
      .concat(ATTACK_UNIT_LABELS.map((u) => `<option value="${esc(u)}"${u === unit ? " selected" : ""}>${esc(schedCap(u))}</option>`)).join("");
    return `<div class="sch-unit" style="display:flex;gap:6px;margin-bottom:6px">
      <select class="sch-unit-sel" style="flex:2">${opts}</select>
      <input type="text" class="sch-unit-qty" inputmode="numeric" placeholder="tout" value="${esc(qty || "")}" style="flex:1;min-width:0">
      <button type="button" data-sch="rmunit" title="Retirer">✕</button>
    </div>`;
  }
  function schedHms(prefix, d) {
    const p = (n) => String(n).padStart(2, "0");
    const v = (x) => (d ? p(x) : "");
    return `<div class="hms" style="display:flex;gap:6px;align-items:center">
      <input type="text" inputmode="numeric" maxlength="2" id="fmz-sch-${prefix}h" placeholder="HH" value="${d ? v(d.getHours()) : ""}" style="text-align:center"> :
      <input type="text" inputmode="numeric" maxlength="2" id="fmz-sch-${prefix}m" placeholder="MM" value="${d ? v(d.getMinutes()) : ""}" style="text-align:center"> :
      <input type="text" inputmode="numeric" maxlength="2" id="fmz-sch-${prefix}s" placeholder="SS" value="${d ? v(d.getSeconds()) : ""}" style="text-align:center">
    </div>`;
  }
  function schedSetHms(prefix, ts) {
    const d = new Date(ts);
    const p = (n) => String(n).padStart(2, "0");
    const set = (id, val) => { const el = document.getElementById(id); if (el) el.value = val; };
    set(`fmz-sch-${prefix}h`, p(d.getHours()));
    set(`fmz-sch-${prefix}m`, p(d.getMinutes()));
    set(`fmz-sch-${prefix}s`, p(d.getSeconds()));
  }
  function schedDayOffsetOf(ts) {
    const a = new Date(); a.setHours(0, 0, 0, 0);
    const b = new Date(ts); b.setHours(0, 0, 0, 0);
    return Math.round((b.getTime() - a.getTime()) / 86400000);
  }

  function schedRenderPanel() {
    let p = document.getElementById("fmz-sch-panel");
    const fab = document.getElementById("fmz-gb-sch-fab");
    if (fab) fab.classList.toggle("active", schedPanelOpen);
    if (!schedPanelOpen || !isScriptViewer()) {
      if (p) p.remove();
      return;
    }
    schedEnsureStyles();
    if (!p) {
      p = document.createElement("div");
      p.id = "fmz-sch-panel";
      const defLaunch = Date.now() + 10 * 60 * 1000;
      const dayOff = Math.min(2, Math.max(0, schedDayOffsetOf(defLaunch)));
      p.innerHTML = `
        <h3>📅 Attaque programmée</h3>
        <div class="muted">Le script remplit le formulaire du site et clique sur « Attaquer ». Garde cet onglet ouvert. Simulation cochée = rien n'est envoyé.</div>
        <label>Joueur ciblé (pseudo)</label>
        <input type="text" id="fmz-sch-target" autocomplete="off" placeholder="Pseudo">
        <label>Lieu visé</label>
        <select id="fmz-sch-kind"><option>Terrain de chasse</option><option>Fourmilière</option><option value="Dôme">Loge Impériale</option></select>
        <label>Armée envoyée (nombre vide = tout)</label>
        <div id="fmz-sch-troops">${schedUnitRowHtml("*", "")}</div>
        <div class="row" style="margin-top:2px"><button type="button" data-sch="addunit">+ Ajouter une unité</button></div>
        <label>Jour</label>
        <select id="fmz-sch-day">
          <option value="0"${dayOff === 0 ? " selected" : ""}>Aujourd'hui</option>
          <option value="1"${dayOff === 1 ? " selected" : ""}>Demain</option>
          <option value="2"${dayOff === 2 ? " selected" : ""}>Après-demain</option>
        </select>
        <label>🚀 Lancer l'attaque à (heure : minute : seconde)</label>
        ${schedHms("l", new Date(defLaunch))}
        <div class="row" style="margin-top:6px">
          <button type="button" data-sch="preset-launch" data-sec="60">dans 1 min</button>
          <button type="button" data-sch="preset-launch" data-sec="300">dans 5 min</button>
          <button type="button" data-sch="preset-launch" data-sec="600">dans 10 min</button>
        </div>
        <label>🔄 Actualiser la page à (facultatif)</label>
        ${schedHms("r", null)}
        <div class="row" style="margin-top:6px">
          <button type="button" data-sch="preset-refresh" data-sec="30">30 s avant</button>
          <button type="button" data-sch="preset-refresh" data-sec="60">1 min avant</button>
          <button type="button" data-sch="preset-refresh" data-sec="120">2 min avant</button>
          <button type="button" data-sch="preset-refresh" data-sec="0">Aucune</button>
        </div>
        <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="fmz-sch-sim" checked> Simulation (remplir sans envoyer)</label>
        <div id="fmz-sch-msg"></div>
        <div class="row">
          <button type="button" class="primary" data-sch="add">Programmer</button>
          <button type="button" data-sch="test">Tester le remplissage ici</button>
          <button type="button" data-sch="close">Fermer</button>
        </div>
        <h3 style="margin-top:14px">Programmations</h3>
        <div id="fmz-sch-list">${schedJobsHtml()}</div>
        <div class="row"><button type="button" data-sch="clear">Effacer les terminées</button></div>
      `;
      document.body.appendChild(p);
    } else {
      const l = document.getElementById("fmz-sch-list");
      if (l) l.innerHTML = schedJobsHtml();
    }
  }

  function schedMsg(t) {
    const el = document.getElementById("fmz-sch-msg");
    if (el) el.textContent = t || "";
  }

  // HH / MM / SS (MM et SS vides = 0). Retourne 0 si l'heure est vide, -1 si elle est invalide.
  function schedTimeFromFields(prefix, dayOffset) {
    const get = (k) => String((document.getElementById(`fmz-sch-${prefix}${k}`) || {}).value || "").trim();
    const hs = get("h"), ms = get("m"), ss = get("s");
    if (!hs && !ms && !ss) return 0;
    if (!hs) return -1;
    const h = Number(hs), m = ms ? Number(ms) : 0, sec = ss ? Number(ss) : 0;
    if (![h, m, sec].every(Number.isInteger) || h < 0 || h > 23 || m < 0 || m > 59 || sec < 0 || sec > 59) return -1;
    const d = new Date();
    d.setDate(d.getDate() + dayOffset);
    d.setHours(h, m, sec, 0);
    return d.getTime();
  }

  function schedReadForm() {
    const v = (id) => { const el = document.getElementById(id); return el ? el.value : ""; };
    const errors = [];
    const target = playerDisplayName(v("fmz-sch-target"));
    const troops = [];
    document.querySelectorAll("#fmz-sch-troops .sch-unit").forEach((row) => {
      const unit = row.querySelector(".sch-unit-sel").value;
      const raw = String(row.querySelector(".sch-unit-qty").value || "").trim().toLowerCase();
      let qty = "max";
      if (raw && !/^(tout|toutes?|max)$/.test(raw)) {
        qty = parseFrInt(raw);
        if (!qty || qty <= 0) { errors.push(`Nombre invalide : « ${raw} »`); return; }
      }
      if (troops.some((t) => t.unit === unit)) { errors.push("Une unité est choisie deux fois."); return; }
      troops.push({ unit, qty });
    });
    if (troops.some((t) => t.unit === "*") && troops.length > 1) errors.push("« Toutes les unités » ne se combine pas avec une autre ligne.");
    if (troops.some((t) => t.unit === "*" && t.qty !== "max")) errors.push("« Toutes les unités » s'envoie en entier : laisse le nombre vide.");
    const dayOffset = Number(v("fmz-sch-day")) || 0;
    const launchAt = schedTimeFromFields("l", dayOffset);
    const refreshAt = schedTimeFromFields("r", dayOffset);
    if (launchAt === -1) errors.push("Heure de lancement invalide (HH de 0 à 23, MM et SS de 0 à 59).");
    if (refreshAt === -1) errors.push("Heure d'actualisation invalide.");
    const sim = document.getElementById("fmz-sch-sim");
    return { target, kind: v("fmz-sch-kind") || "Terrain de chasse", troops, errors, refreshAt: Math.max(0, refreshAt), launchAt: Math.max(0, launchAt), simulate: sim ? !!sim.checked : true };
  }

  function schedHandlePanelClick(e) {
    const btn = e.target.closest && e.target.closest("[data-sch]");
    if (!btn) return;
    const act = btn.getAttribute("data-sch");
    if (act === "close") { schedPanelOpen = false; schedRenderPanel(); return; }
    if (act === "addunit") {
      const box = document.getElementById("fmz-sch-troops");
      if (box && box.children.length < 8) box.insertAdjacentHTML("beforeend", schedUnitRowHtml("jeune soldate naine", ""));
      return;
    }
    if (act === "rmunit") {
      const box = document.getElementById("fmz-sch-troops");
      const row = btn.closest(".sch-unit");
      if (box && row && box.children.length > 1) row.remove();
      return;
    }
    if (act === "preset-launch") {
      const ts = Date.now() + Number(btn.getAttribute("data-sec") || 60) * 1000;
      schedSetHms("l", ts);
      const day = document.getElementById("fmz-sch-day");
      if (day) day.value = String(Math.min(2, Math.max(0, schedDayOffsetOf(ts))));
      return schedMsg("");
    }
    if (act === "preset-refresh") {
      const sec = Number(btn.getAttribute("data-sec") || 0);
      if (!sec) {
        ["h", "m", "s"].forEach((k) => { const el = document.getElementById(`fmz-sch-r${k}`); if (el) el.value = ""; });
        return schedMsg("");
      }
      const f = schedReadForm();
      if (!f.launchAt) return schedMsg("Règle d'abord l'heure de lancement.");
      schedSetHms("r", f.launchAt - sec * 1000);
      return schedMsg("");
    }
    if (act === "cancel") {
      schedUpdate(btn.getAttribute("data-id"), { status: "cancelled", log: "Annulée par DEADKAT" });
      schedRenderPanel(); schedRenderBanner();
      return;
    }
    if (act === "clear") {
      schedWrite(schedRead().filter(schedActive));
      schedRenderPanel();
      return;
    }
    if (act === "test") {
      const f = schedReadForm();
      if (!f.target) return schedMsg("Indique un pseudo.");
      if (f.errors.length) return schedMsg(f.errors[0]);
      if (!f.troops.length) return schedMsg("Indique au moins une unité.");
      if (!IS_ENNEMIE) return schedMsg("Ouvre d'abord la page d'attaque de ce joueur (clic sur son pseudo → Attaquer), puis reviens ici.");
      const r = schedFillForm({ target: f.target, kind: f.kind, troops: f.troops });
      schedMsg(r.msg);
      if (r.ok) showImportedToast(r.msg + " (rien envoyé)");
      return;
    }
    if (act === "add") {
      const f = schedReadForm();
      const now = Date.now();
      if (!f.target) return schedMsg("Indique un pseudo.");
      if (f.errors.length) return schedMsg(f.errors[0]);
      if (!f.troops.length) return schedMsg("Indique au moins une unité.");
      if (!f.launchAt) return schedMsg("Indique l'heure de lancement.");
      if (f.launchAt < now + 20 * 1000) return schedMsg("L'heure de lancement est passée ou trop proche (20 s minimum). Essaie « Demain » ou un bouton « dans … min ».");
      if (f.refreshAt && (f.refreshAt < now || f.refreshAt > f.launchAt - 20 * 1000)) return schedMsg("L'actualisation doit être dans le futur et au moins 20 s avant le lancement.");
      if (schedRead().filter(schedActive).length >= SCHED_MAX_ACTIVE) return schedMsg(`Maximum ${SCHED_MAX_ACTIVE} programmations actives.`);
      const list = schedRead();
      list.push({
        id: now + "_" + Math.floor(Math.random() * 1e6),
        target: f.target, kind: f.kind, troops: f.troops,
        refreshAt: f.refreshAt || 0, launchAt: f.launchAt, simulate: f.simulate,
        status: "pending", refreshed: false, tries: 0, log: ""
      });
      schedWrite(list);
      schedMsg("");
      showImportedToast(`Programmée : ${f.target} à ${schedFmt(f.launchAt)}${f.simulate ? " (simulation)" : ""}`);
      schedRenderPanel(); schedRenderBanner();
    }
  }

  function schedRenderBanner() {
    let b = document.getElementById("fmz-sch-banner");
    const active = isScriptViewer() ? schedRead().filter(schedActive).sort((x, y) => x.launchAt - y.launchAt) : [];
    if (!active.length) { if (b) b.remove(); return; }
    schedEnsureStyles();
    const j = active[0];
    const left = Math.max(0, Math.ceil((j.launchAt - Date.now()) / 1000));
    const txt = left <= 5
      ? `⚔️ Envoi sur <b>${esc(j.target)}</b> dans ${left} s${j.simulate ? " (simulation)" : ""}…`
      : `📅 Attaque programmée sur <b>${esc(j.target)}</b> à ${schedFmt(j.launchAt)}${j.simulate ? " (simulation)" : ""}${active.length > 1 ? ` · +${active.length - 1}` : ""}`;
    if (!b) {
      b = document.createElement("div");
      b.id = "fmz-sch-banner";
      b.addEventListener("click", (e) => {
        const c = e.target.closest && e.target.closest("[data-sch-cancel]");
        if (!c) return;
        schedUpdate(c.getAttribute("data-sch-cancel"), { status: "cancelled", log: "Annulée par DEADKAT" });
        schedRenderBanner(); schedRenderPanel();
      });
      document.body.appendChild(b);
    }
    const html = `<span>${txt}</span><button type="button" data-sch-cancel="${esc(j.id)}">Annuler</button>`;
    if (b.getAttribute("data-sig") !== html) { b.setAttribute("data-sig", html); b.innerHTML = html; }
  }

  function schedLaunch(jobId) {
    if (schedLaunching) return;
    schedLaunching = true;
    try {
      const job = schedRead().find((x) => x.id === jobId);
      if (!job || job.status !== "ready") return; // annulée entre-temps
      if (job.simulate) {
        const r = schedFillForm(job);
        schedUpdate(job.id, { status: r.ok ? "simulated" : "failed", log: r.ok ? "Simulation : formulaire rempli, rien envoyé" : r.msg });
        showImportedToast(r.ok ? "Simulation terminée : rien envoyé" : "Échec : " + r.msg);
        return;
      }
      const r = schedFillForm(job);
      if (!r.ok) { schedUpdate(job.id, { status: "failed", log: r.msg }); showImportedToast("Échec : " + r.msg); return; }
      const btn = schedFindAttackButton();
      if (!btn) { schedUpdate(job.id, { status: "failed", log: "Bouton « Attaquer » introuvable" }); showImportedToast("Échec : bouton Attaquer introuvable"); return; }
      const label = String(btn.value || btn.textContent || "").match(/^\s*attaquer\s+(.+?)\s*!?\s*$/i);
      if (!label || normalizePseudo(label[1]) !== normalizePseudo(job.target)) {
        schedUpdate(job.id, { status: "failed", log: "Le bouton ne vise pas " + job.target });
        showImportedToast("Échec : mauvaise cible sur le bouton");
        return;
      }
      schedUpdate(job.id, { status: "sent", log: `${r.msg} · envoyée à ${schedFmt(Date.now())}` });
      btn.click();
    } finally {
      schedLaunching = false;
    }
  }

  function schedTick() {
    if (!isScriptViewer() || !document.body) return;
    const now = Date.now();
    const list = schedRead();
    const active = list.filter(schedActive).sort((a, b) => a.launchAt - b.launchAt);
    let dirty = false;
    for (const job of active) {
      if (now > job.launchAt + 60 * 1000) { job.status = "missed"; job.log = "Heure de lancement dépassée"; dirty = true; continue; }
      // 1) actualisation demandée
      if (job.refreshAt && !job.refreshed && now >= job.refreshAt) {
        job.refreshed = true;
        schedWrite(list);
        if (now < job.launchAt - 15 * 1000) { window.location.reload(); return; }
        continue;
      }
      // 2) ouverture de la page d'attaque 2 min avant
      if (job.status === "pending" && now >= job.launchAt - SCHED_PREP_MS) {
        if (schedPageTargetIs(job)) { job.status = "ready"; dirty = true; }
        else {
          job.status = "navigating"; job.navAt = now; job.tries = 1;
          schedWrite(list);
          schedGoToProfile(job);
          return;
        }
      }
      if (job.status === "navigating") {
        if (schedPageTargetIs(job)) { job.status = "ready"; dirty = true; }
        else {
          const link = schedFindProfileAttackLink(job);
          if (link) { schedWrite(list); link.click(); return; }
          if (schedOnProfileOf(job) && now - (job.navAt || 0) > 10 * 1000) {
            job.status = "failed";
            job.log = `Lien « ${job.kind} » introuvable sur le profil de ${job.target} (joueur non attaquable ?)`;
            dirty = true;
            showImportedToast("Échec : " + job.log);
            continue;
          }
          if (now - (job.navAt || 0) > 25 * 1000) {
            if ((job.tries || 0) >= 3) { job.status = "failed"; job.log = "Page d'attaque introuvable"; dirty = true; continue; }
            job.tries = (job.tries || 0) + 1; job.navAt = now;
            schedWrite(list);
            schedGoToProfile(job);
            return;
          }
        }
      }
      // 3) prête : on remplit, puis on envoie à l'heure
      if (job.status === "ready") {
        if (!schedPageTargetIs(job)) { job.status = "navigating"; job.navAt = now; dirty = true; continue; }
        if (window.__fmzSchedFilled !== job.id) {
          const r = schedFillForm(job);
          window.__fmzSchedFilled = job.id;
          if (!r.ok) { job.status = "failed"; job.log = r.msg; dirty = true; showImportedToast("Échec : " + r.msg); continue; }
          job.log = r.msg; dirty = true;
        }
        if (now >= job.launchAt) { schedWrite(list); schedLaunch(job.id); return; }
      }
    }
    if (dirty) schedWrite(list);
    schedRenderBanner();
    if (schedPanelOpen) {
      const l = document.getElementById("fmz-sch-list");
      if (l) l.innerHTML = schedJobsHtml();
    }
  }

  document.addEventListener("click", (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (t.closest("#fmz-gb-sch-fab")) {
      e.preventDefault();
      e.stopPropagation();
      if (!isScriptViewer()) return;
      schedPanelOpen = !schedPanelOpen;
      schedRenderPanel();
      return;
    }
    if (schedPanelOpen && t.closest("#fmz-gb-st-fab, #fmz-gb-pl-fab, #fmz-gb-fab, #fmz-gb-al-fab, #fmz-gb-cv-fab, #fmz-gb-en-fab, #fmz-gb-sv-fab")) {
      schedPanelOpen = false;
      schedRenderPanel();
    }
    if (t.closest("#fmz-sch-panel")) schedHandlePanelClick(e);
  }, true);
  setInterval(() => { try { schedTick(); } catch (e) { console.warn("[fmz] planification", e); } }, 500);

  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePlayerMenu(); });
  window.addEventListener("scroll", closePlayerMenu, { passive: true, capture: true });

  function memberTableCols(tbl) {
    const rows = Array.from(tbl.rows || []);
    if (rows.length < 2) return null;
    const head = Array.from(rows[0].cells || []).map((c) => (c.innerText || "").replace(/\s+/g, " ").trim().toLowerCase());
    let pseudo = -1;
    let rank = -1;
    let terrain = -1;
    head.forEach((h, idx) => {
      if (pseudo === -1 && (h.includes("pseudo") || h.includes("joueur") || h.includes("membre"))) pseudo = idx;
      if (rank === -1 && h.includes("rang")) rank = idx;
      if (terrain === -1 && (h.includes("terrain") || h.includes("tdc") || h.includes("cm²") || h.includes("cm2") || h.includes("superficie"))) terrain = idx;
    });
    if (pseudo === -1 || terrain === -1 || rank === -1) return null;
    return { pseudo, rank };
  }

  function renderRankLegend(counts, total, anchorTable) {
    const sig = ["G", "P", "C", "R"].map((k) => counts[k] || 0).join("-") + "-" + (counts.other || 0) + "-" + total;
    let el = document.getElementById("fmz-rank-legend");
    if (!el) {
      el = document.createElement("div");
      el.id = "fmz-rank-legend";
      el.style.cssText =
        "display:flex;flex-wrap:wrap;gap:4px 14px;align-items:center;margin:6px 0 8px;padding:6px 10px;" +
        "font-size:13px;line-height:1.4;background:rgba(0,0,0,.07);border-radius:8px;";
    }
    if (el.parentNode !== anchorTable.parentNode || el.nextSibling !== anchorTable) {
      anchorTable.parentNode.insertBefore(el, anchorTable);
    }
    if (el.dataset.sig === sig) return;
    el.dataset.sig = sig;
    const item = (k, label) => {
      return `<span><b style="font-weight:400">${label}</b> ${counts[k] || 0}</span>`;
    };
    el.innerHTML =
      item("G", "Greniers") + item("P", "Passeurs") + item("C", "Chasseurs") + item("R", "Recrues") +
      (counts.other ? `<span>Sans tag ${counts.other}</span>` : "") +
      `<span style="margin-left:auto;color:#333">${total} membres</span>`;
  }

  // ===== Page Membres : bulle bleue (attaque possible) ou rouge (attaque échouée) devant chaque pseudo + légende =====
  const MB_STYLE_ID = "fmz-mb-style";
  let mbLastCalc = 0;
  function applyMemberBubbles() {
    if (!document.body || !isMembersPageView()) return;
    if (!document.getElementById(MB_STYLE_ID)) {
      const st = document.createElement("style");
      st.id = MB_STYLE_ID;
      st.textContent = `
        .fmz-mb-dot{display:inline-block;width:12px;height:12px;border-radius:50%;margin-right:6px;vertical-align:middle;border:2px solid transparent;box-sizing:border-box}
        .fmz-mb-dot.ok{background:#3b82f6;border-color:#93c5fd}
        .fmz-mb-dot.no{background:#ef4444;border-color:#fca5a5}
        .fmz-mb-dot.na{background:#64748b;border-color:#cbd5e1}
        #fmz-mb-legend{display:flex;flex-direction:column;gap:4px;margin:6px 0 8px;padding:6px 10px;font-size:13px;line-height:1.4;background:rgba(0,0,0,.07);border-radius:8px}
        #fmz-mb-legend div{display:flex;align-items:center;gap:8px}
        #fmz-mb-legend .fmz-mb-dot{flex:none;margin:0}
        td.fmz-mb-online::after{content:"● en ligne";display:block;font-size:11px;font-weight:700;color:#15803d;white-space:nowrap}
      `;
      document.head.appendChild(st);
    }
    const tables = Array.from(document.querySelectorAll("table")).filter(
      (tbl) => !(tbl.closest && (tbl.closest(".fmz-inline, #fmz-gb-root") || tbl.closest("#fmz-gb-left-dock"))) && memberTableCols(tbl)
    );
    if (!tables.length) return;

    let lg = document.getElementById("fmz-mb-legend");
    if (!lg) {
      lg = document.createElement("div");
      lg.id = "fmz-mb-legend";
      lg.innerHTML =
        '<div><span class="fmz-mb-dot ok"></span><span><b>Bulle bleue</b> = attaque possible</span></div>' +
        '<div><span class="fmz-mb-dot no"></span><span><b>Bulle rouge</b> = attaque échouée <span style="opacity:.7">(hors 50–300 % maintenant ou à l\'arrivée)</span></span></div>';
    }
    const anchor = document.getElementById("fmz-rank-legend") || tables[0];
    if (lg.parentNode !== anchor.parentNode || lg.nextSibling !== anchor) anchor.parentNode.insertBefore(lg, anchor);

    paintMemberPresence(tables);
    refreshMemberPresence();

    const now = Date.now();
    if (now - mbLastCalc < 5000 && document.querySelector("table .fmz-mb-dot")) return;
    mbLastCalc = now;
    const me = getDevUser();
    const meKey = normalizePseudo(me);
    for (const tbl of tables) {
      const cols = memberTableCols(tbl);
      const rows = Array.from(tbl.rows || []);
      for (let i = 1; i < rows.length; i++) {
        const cells = Array.from(rows[i].cells || []);
        if (cells.length <= cols.pseudo) continue;
        const cell = cells[cols.pseudo];
        const rawPseudo = (cell.innerText || "").replace(/\s+/g, " ").trim();
        if (!isCleanPlayerName(rawPseudo)) continue;
        const isMe = normalizePseudo(rawPseudo) === meKey;
        let cls = "na";
        let title = isMe ? "Ton compte" : "Vérification impossible";
        if (!isMe) {
          try {
            const ev = evaluateTargetAttackability(rawPseudo, me, now);
            cls = ev.safeToAttack === true ? "ok" : (ev.safeToAttack === false ? "no" : "na");
            title = ev.safeReason || title;
          } catch (e) {}
        }
        let dot = cell.querySelector(".fmz-mb-dot");
        if (!dot) {
          dot = document.createElement("span");
          cell.insertBefore(dot, cell.firstChild);
        }
        dot.className = "fmz-mb-dot " + cls;
        dot.title = title;
      }
    }
  }

  // « En ligne » sous le pseudo : ajouté en CSS (::after) pour ne pas modifier le texte lu par le script
  function paintMemberPresence(tables) {
    for (const tbl of tables) {
      const cols = memberTableCols(tbl);
      if (!cols) continue;
      Array.from(tbl.rows || []).slice(1).forEach((row) => {
        const cell = row.cells && row.cells[cols.pseudo];
        if (!cell) return;
        const name = (cell.innerText || "").replace(/\s+/g, " ").trim();
        const p = isCleanPlayerName(name) ? presenceInfo(name) : null;
        cell.classList.toggle("fmz-mb-online", !!(p && p.online));
      });
    }
  }

  function refreshMemberPresence() {
    if (document.hidden || Date.now() - presenceFetchedAt < 3 * 60 * 1000) return;
    requestPresenceRefresh().then(() => {
      paintMemberPresence(Array.from(document.querySelectorAll("table")).filter((t) => !t.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock") && memberTableCols(t)));
    });
  }

  let lastRanksSig = "";

  function applyMemberRanks(force = false, rootDoc = null) {
    const doc = rootDoc || document;
    if (!rootDoc && (!document.body || !isMembersPageView())) return;
    const tables = Array.from(doc.querySelectorAll("table")).filter(
      (tbl) => !(tbl.closest && (tbl.closest(".fmz-inline, #fmz-gb-root") || tbl.closest("#fmz-gb-left-dock"))) && memberTableCols(tbl)
    );
    if (!tables.length) return;
    const sig = tables.map((t) => t.textContent || "").join("||");
    if (!rootDoc && !force && sig === lastRanksSig && document.getElementById("fmz-rank-legend")) return;
    lastRanksSig = sig;

    const next = {};
    const counts = { G: 0, P: 0, C: 0, R: 0, other: 0 };
    let total = 0;

    for (const tbl of tables) {
      const cols = memberTableCols(tbl);
      const rows = Array.from(tbl.rows || []);
      for (let i = 1; i < rows.length; i++) {
        const cells = Array.from(rows[i].cells || []);
        if (cells.length <= Math.max(cols.pseudo, cols.rank)) continue;
        const rawPseudo = (cells[cols.pseudo].innerText || "").replace(/\s+/g, " ").trim();
        if (!isCleanPlayerName(rawPseudo)) continue;
        const rk = parseRankTag(cells[cols.rank].innerText || "");
        const key = normalizePseudo(rawPseudo);
        if (!key) continue;
        total++;
        if (rk.type) {
          next[key] = { t: rk.type, tag: rk.tag, ...(rk.lv ? { lv: rk.lv } : {}) };
          counts[rk.type]++;
        } else {
          counts.other++;
        }

        // Les couleurs d'origine du jeu (rouge / orange / vert) des pseudos sont conservées : on ne touche plus à leur style
      }
    }

    if (total > 0) {
      if (JSON.stringify(next) !== JSON.stringify(readRankMap())) writeRankMap(next);
      if (!rootDoc) renderRankLegend(counts, total, tables[0]);
    }
  }

  function scrapeAllianceMembersTdc(forceScan = false, rootDoc = null) {
    const doc = rootDoc || document;
    if (!rootDoc && (!document.body || !isMembersPageView() || !isOwnMembersUrl())) return 0;

    const isMembersTable = (tbl) => {
      const rows = Array.from(tbl.rows || []);
      if (rows.length < 2) return false;
      const head = Array.from(rows[0].cells || []).map((c) =>
        (c.innerText || "").replace(/\s+/g, " ").trim().toLowerCase()
      );
      const hasPseudo = head.some((h) => h.includes("pseudo") || h.includes("joueur") || h.includes("membre"));
      const hasTerrain = head.some((h) => h.includes("terrain") || h.includes("tdc") || h.includes("cm²") || h.includes("cm2") || h.includes("superficie"));
      return hasPseudo && hasTerrain;
    };
    // Seuls les tableaux de membres comptent (les autres tableaux de la page peuvent changer en continu)
    const tables = Array.from(doc.querySelectorAll("table")).filter(
      (tbl) => !(tbl.closest && (tbl.closest(".fmz-inline, #fmz-gb-root") || tbl.closest("#fmz-gb-left-dock"))) && isMembersTable(tbl)
    );
    if (!tables.length) return 0;
    const currentSig = tables.map((t) => (t.innerText || "").trim()).join("||");
    if (!forceScan && currentSig && currentSig === lastMembersTableSig) {
      return 0;
    }
    lastMembersTableSig = currentSig;

    const scannedNames = {};
    for (const tbl of tables) {
      const hdr = Array.from((tbl.rows[0] && tbl.rows[0].cells) || []).map((c) => (c.innerText || "").replace(/\s+/g, " ").trim().toLowerCase());
      const pIdx = hdr.findIndex((h) => h.includes("pseudo") || h.includes("joueur") || h.includes("membre"));
      if (pIdx < 0) continue;
      Array.from(tbl.rows).slice(1).forEach((row) => {
        const cell = row.cells && row.cells[pIdx];
        const raw = cell ? (cell.innerText || "").replace(/\s+/g, " ").trim() : "";
        if (raw && isCleanPlayerName(raw)) scannedNames[normalizePseudo(raw)] = playerDisplayName(raw);
      });
    }
    const scannedList = Object.values(scannedNames);
    if (scannedList.length) applyMembersAuth(scannedList);

    const map = cleanAllianceTdcMap();
    const now = Date.now();
    let count = 0;

    for (const tbl of tables) {
      const rows = Array.from(tbl.rows || []);
      if (rows.length < 2) continue;

      let pseudoColIdx = -1;
      let terrainColIdx = -1;

      const headerCells = Array.from(rows[0].cells || []).map((c) =>
        (c.innerText || "").replace(/\s+/g, " ").trim().toLowerCase()
      );
      headerCells.forEach((h, idx) => {
        if (h.includes("pseudo") || h.includes("joueur") || h.includes("membre")) {
          if (pseudoColIdx === -1) pseudoColIdx = idx;
        }
        if (h.includes("terrain") || h.includes("tdc") || h.includes("cm²") || h.includes("cm2") || h.includes("superficie")) {
          if (terrainColIdx === -1) terrainColIdx = idx;
        }
      });

      if (pseudoColIdx === -1 || terrainColIdx === -1) continue;

      for (let i = 1; i < rows.length; i++) {
        const cells = Array.from(rows[i].cells || []);
        if (cells.length <= Math.max(pseudoColIdx, terrainColIdx)) continue;

        const rawPseudo = (cells[pseudoColIdx].innerText || "").replace(/\s+/g, " ").trim();
        const rawTerrain = (cells[terrainColIdx].innerText || "").replace(/\s+/g, " ").trim();

        const norm = normalizePseudo(rawPseudo);
        const tdcVal = parseLeadingFrNumber(rawTerrain);
        if (!norm || !Number.isFinite(tdcVal) || tdcVal <= 0) continue;

        if (!isCleanPlayerName(rawPseudo)) continue;
        registerAllianceMemberPseudo(rawPseudo);

        const prevHist = map[norm] && Array.isArray(map[norm].hist) ? map[norm].hist : null;
        map[norm] = {
          pseudo: rawPseudo,
          tdc: Math.floor(tdcVal),
          alliance: OWN_ALLIANCE_TAG,
          source: "alliance_page",
          updatedAt: now,
          ...(prevHist ? { hist: prevHist } : {})
        };
        count++;
      }
    }

    // Empreinte des données réellement lues (pseudo + TDC), indépendante de la mise en page
    const dataSig = Object.entries(map)
      .filter(([k, v]) => k && !k.startsWith("_") && v && v.source === "alliance_page" && v.updatedAt === now)
      .map(([k, v]) => `${k}:${v.tdc}`)
      .sort()
      .join("|");
    const dataUnchanged = !!dataSig && dataSig === lastMembersDataSig;
    if (dataUnchanged && !forceScan && now - lastMembersImportAt < 120000) {
      return 0;
    }
    lastMembersDataSig = dataSig;
    lastMembersImportAt = now;

    if (count > 0) {
      map._lastScanAt = now;
      writeAllianceTdcMap(map);
      const statsPayload = computeAndStoreAllianceStatsFromMap(map, now);
      const playersList = buildPlayersPayloadList(map, now);
      // Les stats partent APRÈS les joueurs : le Worker doit d'abord connaître la liste officielle des membres.
      const playersPush = syncWithWorker({ kind: "players", alliance: OWN_ALLIANCE_TAG, players: playersList, members: scannedList }, "lddlp_players");
      if (statsPayload) {
        Promise.resolve(playersPush).catch(() => {}).then(() =>
          syncWithWorker({ kind: "stats", alliance: OWN_ALLIANCE_TAG, stats: statsPayload }, "lddlp_stats")
        );
      }
      if (!dataUnchanged || forceScan) showImportedToast(`Membres importés (${count})`);
    }
    return count;
  }

  // Liste des joueurs envoyée au Worker : TDC lus sur la page Membres (avec leur date de lecture) + profil connu
  function buildPlayersPayloadList(map, now) {
    const profilesMap = readPlayerProfilesMap();
    const knownKeys = getKnownAllianceKeys();
    return Object.entries(map)
      .filter(([k, v]) => k && !k.startsWith("_") && knownKeys.has(k) && v && v.tdc > 0)
      .map(([k, v]) => {
        const prof = profilesMap[k] || {};
        return {
          name: playerDisplayName(v.pseudo),
          pseudo: playerDisplayName(v.pseudo),
          tdc: Math.floor(v.tdc),
          tdcAt: Number(v.updatedAt) || now,
          alliance: OWN_ALLIANCE_TAG,
          attackSpeed: prof.attackSpeed ?? null,
          buildings: cleanLevelMap(prof.buildings, BUILDING_NAMES),
          lab: cleanLevelMap(prof.lab, LAB_NAMES),
          updatedAt: prof.updatedAt || now
        };
      });
  }

  // Renvoie au Worker la liste des joueurs (TDC lus sur la page Membres) puis les stats, sans relire la page.
  function pushLocalPlayersToWorker() {
    const auth = readMembersAuth();
    if (!auth) return;
    const map = readAllianceTdcMap();
    const now = Date.now();
    const playersList = buildPlayersPayloadList(map, now);
    if (!playersList.length) return;
    const statsPayload = computeAndStoreAllianceStatsFromMap(map, now);
    const push = syncWithWorker({ kind: "players", alliance: OWN_ALLIANCE_TAG, players: playersList, members: auth.names }, "lddlp_players");
    if (statsPayload) {
      Promise.resolve(push).catch(() => {}).then(() =>
        syncWithWorker({ kind: "stats", alliance: OWN_ALLIANCE_TAG, stats: statsPayload }, "lddlp_stats")
      );
    }
  }

  // Le script ne dispose d'aucune API Fourmizzz : il lit les pages du jeu. Pour garder la liste des membres
  // à jour sans que personne n'ouvre la page Membres, il la recharge lui-même (même site, session du joueur).
  const MEMBERS_FETCH_KEY = "fmz_members_fetch_at_v1";
  const MEMBERS_FETCH_EVERY_MS = 5 * 60 * 1000;
  let membersFetchBusy = false;

  function refreshMembersInBackground(force = false) {
    return withTabLock("fmz_members_refresh", () => refreshMembersInBackgroundInner(force));
  }

  async function refreshMembersInBackgroundInner(force = false) {
    if (membersFetchBusy) return;
    let last = 0;
    try { last = Number(localStorage.getItem(MEMBERS_FETCH_KEY) || 0); } catch (e) {}
    if (!force && Date.now() - last < MEMBERS_FETCH_EVERY_MS) return;
    membersFetchBusy = true;
    try {
      try { localStorage.setItem(MEMBERS_FETCH_KEY, String(Date.now())); } catch (e) {}
      const res = await fetch(`${window.location.origin}/alliance.php?Membres`, { credentials: "same-origin" });
      if (!res.ok) return;
      const html = await res.text();
      const doc = new DOMParser().parseFromString(html, "text/html");
      if (!doc.querySelector("table")) return;
      const n = scrapeAllianceMembersTdc(true, doc);
      applyMemberRanks(true, doc);
      if (n > 0) renderGlobalBubble(true);
    } catch (e) {
      // pas de réseau / page indisponible : on réessaiera au prochain passage
    } finally {
      membersFetchBusy = false;
    }
  }

  // Pages du jeu rechargées en arrière-plan (comme la page Membres) : le joueur n'a plus à ouvrir
  // Construction / Laboratoire pour que ses bâtiments et technologies soient à jour sur sa fiche.
  const OWN_PAGES_FETCH_KEY = "fmz_own_pages_fetch_at_v1";
  const OWN_PAGES_FETCH_EVERY_MS = 15 * 60 * 1000;
  let ownPagesFetchBusy = false;

  function htmlToLinedText(html) {
    const doc = new DOMParser().parseFromString(html, "text/html");
    doc.querySelectorAll("script,style,noscript").forEach((el) => el.remove());
    doc.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
    doc.querySelectorAll("tr,td,th,div,p,li,h1,h2,h3,h4,h5,h6,table,ul,ol").forEach((el) => el.appendChild(doc.createTextNode("\n")));
    return ((doc.body && doc.body.textContent) || "").replace(/[ \t\u00a0]+/g, " ").replace(/ *\n+ */g, "\n");
  }

  function refreshOwnProfilePagesInBackground(force = false) {
    return withTabLock("fmz_ownpages_refresh", () => refreshOwnProfilePagesInBackgroundInner(force));
  }

  async function refreshOwnProfilePagesInBackgroundInner(force = false) {
    if (ownPagesFetchBusy) return;
    let last = 0;
    try { last = Number(localStorage.getItem(OWN_PAGES_FETCH_KEY) || 0); } catch (e) {}
    if (!force && Date.now() - last < OWN_PAGES_FETCH_EVERY_MS) return;
    ownPagesFetchBusy = true;
    try {
      try { localStorage.setItem(OWN_PAGES_FETCH_KEY, String(Date.now())); } catch (e) {}
      const grab = async (path) => {
        const res = await fetch(`${window.location.origin}/${path}`, { credentials: "same-origin" });
        return res.ok ? htmlToLinedText(await res.text()) : "";
      };
      if (!IS_CONSTRUCTION) {
        const t = await grab("construction.php");
        if (t) scrapeConstructionPage(true, t);
      }
      if (!IS_LABORATOIRE) {
        const t = await grab("laboratoire.php");
        if (t) scrapeLaboratoirePage(true, t);
      }
    } catch (e) {
      // pas de réseau / page indisponible : on réessaiera au prochain passage
    } finally {
      ownPagesFetchBusy = false;
    }
  }

  function parseLevelEntryFromLine(lineText) {
    const clean = String(lineText || "").replace(/\s+/g, " ").trim();
    if (!clean) return null;
    const m = clean.match(/^(.+?)\s+niveau\s+(\d+)(?:\s*(?:->|→|➔|➜)\s*(\d+))?/i);
    if (!m) return null;
    const rawName = m[1].replace(/\s+/g, " ").trim();
    const level = parseInt(m[2], 10);
    const targetLevel = m[3] ? parseInt(m[3], 10) : null;
    if (!rawName || !Number.isFinite(level)) return null;
    return {
      name: rawName,
      level,
      targetLevel: targetLevel && Number.isFinite(targetLevel) ? targetLevel : null
    };
  }

  function extractActiveTimersFromLines(lines, now = Date.now()) {
    const timers = [];
    for (let i = 0; i < lines.length; i++) {
      const combined = `${lines[i]} ${lines[i + 1] || ""}`;
      if (/se\s+termine\s+dans\s*:/i.test(combined)) {
        const nameMatch = combined.match(/^[-*\s]*([A-Za-zÀ-ÿ0-9'’\s-]+?)\s+\d+\s+se\s+termine\s+dans\s*:/i) ||
          combined.match(/^[-*\s]*([A-Za-zÀ-ÿ0-9'’\s-]+?)\s+se\s+termine\s+dans\s*:/i);
        const remSec = parseRemainingSeconds(combined);
        const rawDurMatch = combined.match(/se\s+termine\s+dans\s*:\s*([^-\r\n]+?)(?=\s*-\s*Annuler|\s+Termin[ée]|$)/i);
        timers.push({
          rawName: nameMatch ? nameMatch[1].trim() : "",
          remainingText: rawDurMatch ? rawDurMatch[1].trim() : (remSec ? formatDuration(remSec) : ""),
          finishAt: remSec && remSec > 0 ? now + remSec * 1000 : 0
        });
      }
    }
    return timers;
  }

  function matchTimerToEntry(entryName, targetLevel, timers, list) {
    const canon = canonicalLevelName(entryName, list);
    if (!canon) return { remainingText: "", finishAt: 0 };
    const canonFold = foldName(canon);
    const found = timers.find((t) => {
      if (!t.rawName) return false;
      const tFold = foldName(t.rawName);
      return tFold === canonFold || canonFold.startsWith(tFold) || tFold.startsWith(canonFold);
    });
    if (found) return { remainingText: found.remainingText, finishAt: found.finishAt };
    if (targetLevel != null && timers.length === 1) {
      return { remainingText: timers[0].remainingText, finishAt: timers[0].finishAt };
    }
    return { remainingText: "", finishAt: 0 };
  }

  function scrapeConstructionPage(forceScan = false, textOverride = null) {
    if (textOverride == null && (!IS_CONSTRUCTION || !document.body)) return 0;
    const now = Date.now();
    const text = textOverride != null ? textOverride : readPageTextWithoutOwnUi();
    if (textOverride == null) {
      const sig = text.replace(/\s+/g, " ").trim();
      if (!forceScan && sig && sig === lastConstructionSig) return 0;
      lastConstructionSig = sig;
    }

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const timers = extractActiveTimersFromLines(lines, now);
    const buildings = {};

    for (let i = 0; i < lines.length; i++) {
      let entry = parseLevelEntryFromLine(lines[i]);
      if (!entry && i + 1 < lines.length) {
        entry = parseLevelEntryFromLine(`${lines[i]} ${lines[i + 1]}`);
      }
      if (!entry) continue;
      const bName = canonicalLevelName(entry.name, BUILDING_NAMES);
      if (!bName) continue;
      const timerInfo = entry.targetLevel != null ? matchTimerToEntry(bName, entry.targetLevel, timers, BUILDING_NAMES) : { remainingText: "", finishAt: 0 };
      buildings[bName] = {
        level: entry.level,
        targetLevel: entry.targetLevel,
        remainingText: timerInfo.remainingText,
        finishAt: timerInfo.finishAt,
        updatedAt: now
      };
    }

    const count = Object.keys(buildings).length;
    if (count > 0) {
      updatePlayerProfile(getDevUser(), { buildings }, true);
    }
    return count;
  }

  // Nombre d'ouvrières lu dans un texte : « 135 782 », « 1 234 567 », « 1.234.567 », « 1,234,567 »
  // et formes abrégées au-delà du million (« 1,2 M », « 1.5M », « 1,5 million »).
  function parseWorkersFromText(text) {
    const m = String(text || "").match(
      /Ouvri[èe]re(?!s)[\s\u00a0\u202f:]*(\d[\d\u00a0\u202f.,]*(?: \d{3})*)\s*(millions?|M|k)?(?![\p{L}\d])/iu
    );
    if (!m) return null;
    const raw = m[1];
    const unit = (m[2] || "").toLowerCase();
    let n;
    if (unit) {
      const dec = parseFloat(raw.replace(/[\s\u00a0\u202f]/g, "").replace(",", "."));
      if (!Number.isFinite(dec)) return null;
      n = Math.round(dec * (unit === "k" ? 1e3 : 1e6));
    } else {
      n = parseInt(raw.replace(/[^\d]/g, ""), 10);
    }
    return Number.isFinite(n) && n >= 0 ? n : null;
  }

  // Page Reine : « Ouvrière 135 782 » = nombre d'ouvrières du joueur connecté
  function scrapeReinePage(forceScan = false) {
    if (!IS_REINE || !document.body) return 0;
    const text = readPageTextWithoutOwnUi();
    const sig = text.replace(/\s+/g, " ").trim();
    if (!forceScan && sig && sig === lastReineSig) return 0;
    lastReineSig = sig;

    // 1) Lecture par cellule du tableau (« Ouvrière » | nombre) : indépendante de la mise en forme du texte
    let n = null;
    document.querySelectorAll("tr").forEach((tr) => {
      if (n != null) return;
      const cells = Array.from(tr.children || []);
      const idx = cells.findIndex((c) => /^\s*Ouvri[èe]re\s*$/i.test(c.textContent || ""));
      if (idx < 0) return;
      for (let i = idx + 1; i < cells.length && n == null; i++) {
        n = parseWorkersFromText("Ouvrière " + (cells[i].textContent || ""));
      }
    });
    // 2) Sinon, lecture du texte de la page
    if (n == null) n = parseWorkersFromText(text);
    if (n == null) return 0;
    updatePlayerProfile(getDevUser(), { workers: n }, true);
    return n;
  }


  // ===== Page Reine : temps de ponte aux 3 prochains niveaux, totaux vie / attaque / défense sur 24 h, rapport qualité-prix =====
  // Un niveau de Technique de ponte (laboratoire), de Solarium ou de Couveuse (construction) multiplie chacun le temps de ponte
  // par 0,9 (cumulé : ×0,9, puis ×0,9 sur le résultat, etc.). Le temps lu sur la page tient déjà compte des niveaux actuels.
  // Les totaux sur 24 h sont calculés avec le temps de ponte actuel : 86 400 s ÷ temps par fourmi, puis × vie / attaque / défense.
  const REINE_TDP_FACTOR = 0.9;
  const REINE_TDP_STEPS = 3;
  const REINE_COLLAPSE_KEY = "fmz_reine_info_collapsed_v1";
  let lastReineInfoSig = "";

  function parseReineSeconds(raw) {
    const t = String(raw || "").replace(/\u00a0/g, " ").trim();
    if (!t || t.length > 24) return null;
    const m = t.match(/^(?:(\d+)\s*j\s*)?(?:(\d+)\s*h\s*)?(?:(\d+)\s*m(?:in)?\s*)?(?:(\d+(?:[.,]\d+)?)\s*s)?$/i);
    if (!m || (!m[1] && !m[2] && !m[3] && !m[4])) return null;
    const sec = (Number(m[1] || 0) * 86400) + (Number(m[2] || 0) * 3600) + (Number(m[3] || 0) * 60) + Number(String(m[4] || "0").replace(",", "."));
    return Number.isFinite(sec) && sec > 0 ? sec : null;
  }

  function formatReineSeconds(sec) {
    if (sec < 60) return `${sec.toFixed(2)}s`;
    const total = Math.round(sec);
    const h = Math.floor(total / 3600);
    const mi = Math.floor((total % 3600) / 60);
    const se = total % 60;
    return h > 0 ? `${h}h ${String(mi).padStart(2, "0")}m ${String(se).padStart(2, "0")}s` : `${mi}m ${String(se).padStart(2, "0")}s`;
  }

  function reineCollapsed() {
    try { return localStorage.getItem(REINE_COLLAPSE_KEY) === "1"; } catch (e) { return false; }
  }

  function applyReineCollapsed(collapsed) {
    document.querySelectorAll(".fmz-reine-info").forEach((box) => {
      const body = box.querySelector(".fmz-reine-body");
      const arrow = box.querySelector(".fmz-reine-arrow");
      if (body) body.style.display = collapsed ? "none" : "";
      if (arrow) arrow.textContent = collapsed ? "▸" : "▾";
    });
  }

  function setupReineInfo() {
    if (!IS_REINE || !document.body) return;
    const OWN_UI = "#fmz-gb-root, #fmz-gb-left-dock, #fmz-armee-badge-wrap, #fmz-celebration-layer, .fmz-reine-info";
    // 1) Tous les textes qui ressemblent à une durée (« 1.39s », « 17m 15s »)
    const timeNodes = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      const par = node.parentElement;
      if (!par || par.closest(OWN_UI) || /^(SCRIPT|STYLE|NOSCRIPT)$/.test(par.tagName)) continue;
      const sec = parseReineSeconds(node.nodeValue);
      if (sec != null) timeNodes.push({ node, sec });
    }
    if (!timeNodes.length) return;
    const nodeSet = timeNodes.map((t) => t.node);
    const countIn = (el) => nodeSet.reduce((n, tn) => n + (el.contains(tn) ? 1 : 0), 0);
    const rectOf = (tn) => {
      const r = document.createRange();
      r.selectNodeContents(tn);
      return r.getBoundingClientRect();
    };

    // 2) Un bloc par fourmi : le plus grand ancêtre qui ne contient qu'une seule durée
    const blocks = [];
    const seen = new Set();
    timeNodes.forEach(({ node: tn, sec }) => {
      let el = tn.parentElement;
      if (!el) return;
      while (el.parentElement && el.parentElement !== document.body && countIn(el.parentElement) === 1) el = el.parentElement;
      if (seen.has(el)) return;
      const txt = el.textContent || "";
      if (!el.querySelector("img") || /Annuler/i.test(txt)) return; // file d'attente du haut de page
      const br = el.getBoundingClientRect();
      const tr = rectOf(tn);
      if (!(br.width > 0) || tr.left < br.left + br.width * 0.45) return; // la durée par fourmi est dans la colonne de droite
      seen.add(el);
      // Vie / attaque / défense : trois petits nombres dans la colonne de gauche, de haut en bas.
      // Coût en pommes : le nombre juste sous la durée, dans la colonne de droite.
      const stats = [];
      let cost = null;
      let costTop = Infinity;
      const w2 = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      let n2;
      while ((n2 = w2.nextNode())) {
        if (!/^\d{1,4}$/.test((n2.nodeValue || "").trim())) continue;
        const rr = rectOf(n2);
        if (!(rr.width > 0)) continue;
        if (rr.left < br.left + br.width * 0.3) stats.push({ v: Number(n2.nodeValue.trim()), top: rr.top });
        else if (rr.left >= br.left + br.width * 0.45 && rr.top > tr.top + 2 && rr.top < tr.top + 60 && rr.top < costTop) {
          cost = Number(n2.nodeValue.trim());
          costTop = rr.top;
        }
      }
      stats.sort((a, b) => a.top - b.top);
      const st = stats.length === 3 ? stats.map((x) => x.v) : null;
      blocks.push({ el, sec, stats: st, cost: cost > 0 ? cost : null });
    });
    if (!blocks.length) {
      console.warn("[fmz] page Reine : aucune fourmi reconnue pour le temps de ponte");
      return;
    }

    // Rapport qualité-prix : points de stats (vie + attaque + défense) par pomme et par seconde de ponte
    blocks.forEach((b) => {
      if (!b.stats) return;
      b.pts = b.stats[0] + b.stats[1] + b.stats[2];
      b.perSec = b.pts / b.sec;
      b.perApple = b.cost ? b.pts / b.cost : null;
    });
    const withStats = blocks.filter((b) => b.pts > 0);
    const bestSec = withStats.length > 1 ? Math.max(...withStats.map((b) => b.perSec)) : null;
    const apples = withStats.filter((b) => b.perApple != null);
    const bestApple = apples.length > 1 ? Math.max(...apples.map((b) => b.perApple)) : null;

    const sig = JSON.stringify(blocks.map((b) => [b.sec, b.stats, b.cost]));
    if (sig === lastReineInfoSig && document.querySelector(".fmz-reine-info")) return;
    lastReineInfoSig = sig;
    document.querySelectorAll(".fmz-reine-info").forEach((e) => e.remove());

    const nf = (n, d) => Number(n).toLocaleString("fr-FR", { minimumFractionDigits: d, maximumFractionDigits: d });
    const nw = (html) => `<span style="white-space:nowrap">${html}</span>`;
    const collapsed = reineCollapsed();

    blocks.forEach((b) => {
      const { el, sec, stats } = b;
      const perDay = Math.floor(86400 / sec);
      const rows = [];
      for (let k = 1; k <= REINE_TDP_STEPS; k++) {
        const t = sec * Math.pow(REINE_TDP_FACTOR, k);
        const day = Math.floor(86400 / t);
        const gain = Math.round((day / perDay - 1) * 100);
        rows.push(nw(`+${k} niv. : <b>${formatReineSeconds(t)}</b>`) + nw(`${formatNumber(day)} fourmis <span style="color:#166534">(+${gain} %)</span>`));
      }
      let now = nw(`Actuel 24 h : <b>${formatNumber(perDay)}</b> fourmis`);
      if (stats) {
        now +=
          nw(`❤ Vie <b>${formatNumber(perDay * stats[0])}</b>`) +
          nw(`⚔ Att. <b>${formatNumber(perDay * stats[1])}</b>`) +
          nw(`🛡 Déf. <b>${formatNumber(perDay * stats[2])}</b>`);
      }
      let value = "";
      if (b.pts > 0) {
        const star = (ok) => (ok ? " ⭐" : "");
        value += nw(`Stats/s de ponte : <b>${nf(b.perSec, 1)}</b>${star(bestSec != null && b.perSec === bestSec)}`);
        if (b.perApple != null) value += nw(`Stats/pomme : <b>${nf(b.perApple, 2)}</b>${star(bestApple != null && b.perApple === bestApple)}`);
      }
      const line = (inner) => `<div style="display:flex;flex-wrap:wrap;gap:1px 8px">${inner}</div>`;
      const box = document.createElement("div");
      box.className = "fmz-reine-info";
      box.style.cssText = "font:11px/1.4 Arial,sans-serif;color:#3b2a10;background:rgba(255,255,255,.35);border:1px solid rgba(120,85,30,.35);border-radius:6px;padding:3px 6px;margin-top:4px;clear:both";
      box.innerHTML =
        `<div class="fmz-reine-hdr" style="display:flex;justify-content:space-between;gap:6px;cursor:pointer;font-weight:700" title="Replier / déplier">` +
        `<span>⏱ Ponte par niveau de TDP, Solarium ou Couveuse</span><span class="fmz-reine-arrow">${collapsed ? "▸" : "▾"}</span></div>` +
        `<div class="fmz-reine-body" style="${collapsed ? "display:none" : ""}">` +
        rows.map(line).join("") +
        `<div style="border-top:1px dashed rgba(120,85,30,.4);margin-top:2px;padding-top:2px">${line(now)}</div>` +
        (value ? `<div title="Stats = vie + attaque + défense de la fourmi">${line(value)}</div>` : "") +
        `</div>`;
      box.querySelector(".fmz-reine-hdr").addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const next = !reineCollapsed();
        try { localStorage.setItem(REINE_COLLAPSE_KEY, next ? "1" : "0"); } catch (err) {}
        applyReineCollapsed(next);
      });
      // On range l'encart dans la colonne du descriptif : la plus large en texte parmi celles de gauche,
      // jamais la colonne de droite (durée, coût, boutons), qui peut contenir des info-bulles très longues.
      let host = el;
      if (el.tagName === "TR") {
        const br = el.getBoundingClientRect();
        const tds = Array.from(el.children).filter((c) => /^(TD|TH)$/.test(c.tagName));
        const left = tds.filter((c) => {
          const r = c.getBoundingClientRect();
          return r.width > 0 && r.left < br.left + br.width * 0.45;
        });
        const pool = left.length ? left : tds;
        if (pool.length) {
          const ownText = (c) => {
            let n = 0;
            const w = document.createTreeWalker(c, NodeFilter.SHOW_TEXT);
            let t;
            while ((t = w.nextNode())) n += (t.nodeValue || "").trim().length;
            return n;
          };
          host = pool.reduce((best, c) => (ownText(c) > ownText(best) ? c : best), pool[0]);
        }
      }
      host.appendChild(box);
    });
  }

  // ===== Cadran de la pomme (en haut à gauche, sur toutes les pages) : ouvrières, pommes, bois, terrain de chasse =====
  // Lu directement dans la page, même fermé : textContent voit aussi les éléments masqués.
  const OWN_RES_KEY = "fmz_own_resources_v1";
  let lastResPanelSig = "";

  // ===== Ouvrières parties en convoi =====
  // Pendant un convoi, les ouvrières transportent et ne récoltent plus : le cadran n'affiche que celles restées à la
  // fourmilière. Elles sont de nouveau disponibles à l'arrivée du convoi. Le Worker recalcule donc seul le nombre réel
  // à n'importe quelle heure (relevé du joueur + convois partis / revenus depuis) : le joueur n'a pas à se reconnecter.
  // Chaque convoi envoyé porte son nombre d'ouvrières (champ « ants »), calculé avec le ratio PROPRE au joueur.
  const CONVOY_AWAY_KEY = "fmz_convoy_workers_away_v1";
  const CARRY_KEY = "fmz_convoy_carry_v1";

  // Ratio de CE joueur déduit de son étable à pucerons : 10 × (1 + 0,05 × niveau) ressources par ouvrière
  function ownAphidRatio() {
    try {
      const b = (getPlayerProfile(getDevUser()).buildings || {})["Etable à pucerons"];
      const n = Number(b && b.level);
      return Number.isFinite(n) && n >= 0 ? 10 * (1 + 0.05 * n) : 0;
    } catch (e) {
      return 0;
    }
  }

  function readCarryRatio() {
    const byAphid = ownAphidRatio();
    if (byAphid > 0) return byAphid;
    try {
      const r = JSON.parse(localStorage.getItem(CARRY_KEY) || "null");
      return r && Number(r.ratio) > 0 ? Number(r.ratio) : 0;
    } catch (e) {
      return 0;
    }
  }

  // Lit un champ du formulaire de convoi à partir de son libellé (ligne « Matériaux donnés » | champ)
  function readCommerceField(labelRe) {
    const rows = document.querySelectorAll("tr");
    for (const tr of rows) {
      if (tr.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock")) continue;
      const hasLabel = Array.from(tr.children).some((c) => {
        const t = c.textContent || "";
        return t.length < 60 && labelRe.test(t);
      });
      if (!hasLabel) continue;
      const inp = tr.querySelector("input");
      if (!inp) continue;
      const n = parseInt(String(inp.value || "").replace(/\D/g, ""), 10);
      return Number.isFinite(n) ? n : 0;
    }
    return 0;
  }

  // Le jeu calcule seul « Ouvrières requises » quand on saisit la quantité : on en déduit le ratio de CE joueur
  function calibrateCarryRatio() {
    if (!IS_COMMERCE) return;
    try {
      const apples = readCommerceField(/Nourriture\s+donn/i);
      const wood = readCommerceField(/Mat[ée]riaux\s+donn/i);
      const workers = readCommerceField(/Ouvri[èe]res\s+requises/i);
      const total = apples + wood;
      // Seuil abaissé (20 000 → 2 000) : beaucoup de convois (petits réassorts) restaient sous l'ancien seuil et
      // ne calibraient jamais le ratio, surtout pour un joueur qui ne visite pas la page Construction (seule autre
      // source du ratio) — ce qui empêchait tout calcul automatique d'ouvrières pour ces convois.
      if (workers > 0 && total >= 2000) {
        localStorage.setItem(CARRY_KEY, JSON.stringify({ ratio: total / workers, total, at: Date.now() }));
        const byAphid = ownAphidRatio();
        if (byAphid > 0 && Math.abs(byAphid - total / workers) / byAphid > 0.01) {
          console.warn("[LDDLP] Ratio de transport : formule étable à pucerons", byAphid, "≠ formulaire", total / workers);
        }
      }
    } catch (e) {}
  }

  function convoyWorkersNeeded(wood, apples) {
    const ratio = readCarryRatio();
    const total = Math.max(0, Number(wood) || 0) + Math.max(0, Number(apples) || 0);
    return ratio > 0 && total > 0 ? Math.ceil(total / ratio - 1e-6) : 0;
  }

  function readConvoyAway(now = Date.now()) {
    try {
      const raw = JSON.parse(localStorage.getItem(CONVOY_AWAY_KEY) || "[]");
      return (Array.isArray(raw) ? raw : []).filter((e) => e && Number(e.workers) > 0 && Number(e.returnAt) > now - 3 * 86400000);
    } catch (e) {
      return [];
    }
  }

  // Convoi envoyé par le joueur : on garde ses ouvrières (retour = arrivée du convoi) pour son propre calculateur
  function registerConvoyAway(cv, now = Date.now()) {
    try {
      const workers = Math.floor(Number(cv.ants) || 0);
      const arrivalAt = Number(cv.arrivalAt);
      if (!(workers > 0) || !Number.isFinite(arrivalAt)) return;
      const list = readConvoyAway(now).filter((e) => String(e.id) !== String(cv.id));
      list.push({ id: cv.id, workers, startAt: Number(cv.startAt) || now, returnAt: arrivalAt });
      localStorage.setItem(CONVOY_AWAY_KEY, JSON.stringify(list.slice(-30)));
    } catch (e) {}
  }

  let lastWorkersSyncAt = 0;

  function readOwnResources() {
    try {
      const r = JSON.parse(localStorage.getItem(OWN_RES_KEY) || "null");
      return r && typeof r === "object" ? r : null;
    } catch (e) {
      return null;
    }
  }

  // --- Lecture du cadran : par les nœuds de texte (même si le nombre et l'icône sont mélangés dans un même élément),
  // avec l'icône de CHAQUE ligne comme indice (jamais celles des conteneurs voisins), puis l'ordre d'affichage en secours.
  const RES_NUM_RE = /^\d[\d\s\u00a0\u202f\u2009]*$/;
  const RES_MAIL_RE = /mail|messag|enveloppe|envelope|msg|courrier|lettre|inbox|notif/i;
  const RES_KINDS = [
    ["workers", /fourmi|ouvri|worker|\bant\b|population/i],
    ["food", /pomme|nourr|apple|food|fruit/i],
    ["wood", /bois|mat[eé]r|wood|\blog\b|b[uû]che|tronc/i],
    ["tdc", /herbe|grass|terrain|tdc|chasse|pelouse|brin/i]
  ];
  const resPanelCache = { root: null, nextSearchAt: 0, heads: 0, debugHtml: "" };

  function resIsOwnUi(el) {
    return !!(el && el.closest && el.closest('[id^="fmz-"]'));
  }
  function resIsNumNode(n) {
    const t = n.nodeValue;
    return !!t && t.length <= 24 && RES_NUM_RE.test(t.trim());
  }
  function resNumNodes(root) {
    const out = [];
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) if (resIsNumNode(n)) out.push(n);
    return out;
  }
  function resCountNums(root, cap) {
    let c = 0;
    const tw = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) {
      if (resIsNumNode(n) && ++c > cap) break;
    }
    return c;
  }

  function findResourcePanelRoot() {
    const cache = resPanelCache;
    if (cache.root && cache.root.isConnected) return cache.root;
    cache.root = null;
    const now = Date.now();
    if (now < cache.nextSearchAt || !document.body) return null;
    cache.nextSearchAt = now + 2500;
    const pseudo = String(getDevUser() || "").trim();
    if (!pseudo) return null;
    const reHead = new RegExp("^(S\\d+\\s+)?" + pseudo.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "$", "i");
    const heads = [];
    const tw = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = tw.nextNode())) {
      const t = n.nodeValue;
      if (!t || t.length > 60) continue;
      const txt = t.replace(/\s+/g, " ").trim();
      if (!txt || !reHead.test(txt)) continue;
      const el = n.parentElement;
      if (!el || resIsOwnUi(el) || el.closest("script,style,textarea,select,option")) continue;
      heads.push({ el, prefixed: /^S\d+\s/i.test(txt) });
    }
    cache.heads = heads.length;
    cache.debugHtml = "";
    heads.sort((a, b) => Number(b.prefixed) - Number(a.prefixed));
    for (const h of heads) {
      let node = h.el;
      while (node && node !== document.body) {
        const c = resCountNums(node, 12);
        if (c > 11) break; // on est monté trop haut : ce n'est plus le cadran
        if (c >= 4) {
          cache.root = node;
          return node;
        }
        node = node.parentElement;
      }
    }
    if (heads.length) {
      const up = heads[0].el.parentElement && heads[0].el.parentElement.parentElement;
      cache.debugHtml = ((up || heads[0].el).outerHTML || "").replace(/\s+/g, " ").slice(0, 4000);
    }
    return null;
  }

  function readResourcePanel() {
    const root = findResourcePanelRoot();
    if (!root) return null;
    const nodes = resNumNodes(root);
    if (nodes.length < 4) {
      resPanelCache.root = null; // le cadran a été reconstruit : on le recherchera à nouveau
      return null;
    }
    // Nombre de valeurs contenues dans chaque élément : sert à isoler la « ligne » de chaque valeur
    const cnt = new Map();
    nodes.forEach((nd) => {
      for (let e = nd.parentElement; e; e = e.parentElement) {
        cnt.set(e, (cnt.get(e) || 0) + 1);
        if (e === root) break;
      }
    });
    const attrsOf = (e) => {
      let bg = "";
      try { bg = getComputedStyle(e).backgroundImage || ""; } catch (err) {}
      const cls = typeof e.className === "string" ? e.className : (e.getAttribute && e.getAttribute("class")) || "";
      return [e.id || "", cls, e.getAttribute("title") || "", e.getAttribute("alt") || "", e.getAttribute("src") || "",
        e.getAttribute("data-icon") || "", e.getAttribute("style") || "", bg !== "none" ? bg : ""].join(" ");
    };
    const ctxOf = (nd) => {
      const el = nd.parentElement;
      let row = el;
      while (row !== root && row.parentElement && (cnt.get(row.parentElement) || 0) === 1) row = row.parentElement;
      const parts = [];
      for (let e = el; e; e = e.parentElement) {
        parts.push(attrsOf(e));
        if (e === row) break;
      }
      Array.from(row.querySelectorAll("*")).slice(0, 24).forEach((e) => parts.push(attrsOf(e)));
      const prev = row.previousElementSibling;
      if (prev && !cnt.has(prev)) {
        parts.push(attrsOf(prev));
        Array.from(prev.querySelectorAll("*")).slice(0, 8).forEach((e) => parts.push(attrsOf(e)));
      }
      return parts.join(" ");
    };

    const items = nodes
      .map((nd) => ({ value: parseInt(nd.nodeValue.replace(/\D/g, ""), 10), ctx: ctxOf(nd) }))
      .filter((it) => Number.isFinite(it.value));
    items.forEach((it) => {
      it.mail = RES_MAIL_RE.test(it.ctx);
      it.kinds = RES_KINDS.filter(([, re]) => re.test(it.ctx)).map((k) => k[0]);
      it.how = it.mail ? "courrier (ignoré)" : "";
    });
    const live = items.filter((it) => !it.mail);
    const out = {};
    const used = new Set();
    // 1) icône / nom reconnu sans ambiguïté
    live.forEach((it) => {
      if (it.kinds.length === 1 && !(it.kinds[0] in out)) {
        out[it.kinds[0]] = it.value;
        it.how = it.kinds[0] + " (icône)";
        used.add(it);
      }
    });
    // 2) plusieurs types possibles : le premier encore libre
    live.forEach((it) => {
      if (used.has(it)) return;
      const k = it.kinds.find((kk) => !(kk in out));
      if (k) {
        out[k] = it.value;
        it.how = k + " (icône, ambigu)";
        used.add(it);
      }
    });
    // 3) ordre d'affichage (ouvrières, pommes, bois, terrain de chasse) ; les petits compteurs de courrier sont écartés
    const missing = RES_KINDS.map((k) => k[0]).filter((k) => !(k in out));
    let via = "icons";
    if (missing.length) {
      let rest = live.filter((it) => !used.has(it));
      if (rest.length > missing.length) {
        const drop = new Set(rest.slice().sort((a, b) => a.value - b.value).slice(0, rest.length - missing.length));
        rest.filter((it) => drop.has(it)).forEach((it) => { it.how = "écarté (petit compteur)"; });
        rest = rest.filter((it) => !drop.has(it));
      }
      missing.forEach((k, i) => {
        if (rest[i]) {
          out[k] = rest[i].value;
          rest[i].how = k + " (ordre)";
        }
      });
      via = Object.keys(out).length > missing.length ? "mixed" : "order";
    }
    const ok = Number.isFinite(out.food) && Number.isFinite(out.wood);
    const detail = items.map((it) => "  " + it.value + " → " + (it.how || "?") + (it.kinds.length ? "  [" + it.kinds.join(",") + "]" : "")).join("\n");
    return { root, values: out, via, ok, detail };
  }

  const RES_SHARE_AT_KEY = "fmz_res_share_at_v1";
  const RES_SHARE_MS = 30 * 60 * 1000; // partage des stocks avec l'alliance : au plus toutes les 30 min (limite KV)

  function scanResourcePanel() {
    if (!document.body) return;
    const res = readResourcePanel();
    if (!res || !res.ok) return;
    const v = res.values;
    const now = Date.now();
    const sig = [v.workers, v.food, v.wood, v.tdc].join("|");
    if (sig === lastResPanelSig) return;
    lastResPanelSig = sig;
    try {
      localStorage.setItem(OWN_RES_KEY, JSON.stringify({ ...v, at: now }));
    } catch (e) {}
    const me = getDevUser();
    const workersPatch = Number.isFinite(v.workers) ? { workers: v.workers } : {};
    // Partage des stocks exacts (page joueur de chacun) : une fois au premier relevé, puis toutes les 30 min
    let lastShare = 0;
    try { lastShare = Number(localStorage.getItem(RES_SHARE_AT_KEY) || 0); } catch (e) {}
    const knownMe = getKnownAllianceKeys().has(normalizePseudo(me));
    const dueShare = !(now - lastShare >= 0 && now - lastShare < RES_SHARE_MS);
    // Écart entre la vraie valeur du cadran et l'estimation vue par les autres (dépenses, convois non vus…)
    let drift = false;
    if (knownMe && !dueShare && now - lastShare >= STOCK_DRIFT_MIN_GAP_MS) {
      const est = estimatePlayerStock(me, now, { sharedOnly: true });
      if (est && est.known) {
        if (est.capWood && Math.abs(est.wood - v.wood) > STOCK_DRIFT_PCT * est.capWood) drift = true;
        if (est.capFood && Math.abs(est.food - v.food) > STOCK_DRIFT_PCT * est.capFood) drift = true;
      }
    }
    if (knownMe && (dueShare || drift)) {
      try { localStorage.setItem(RES_SHARE_AT_KEY, String(now)); } catch (e) {}
      lastWorkersSyncAt = now;
      updatePlayerProfile(me, { ...workersPatch, food: v.food, wood: v.wood, resAt: now }, true);
      return;
    }
    // Entre deux partages : le profil local garde le dernier relevé partagé, seules les ouvrières sont tenues à jour
    if (!Object.keys(workersPatch).length) return;
    if (now - lastWorkersSyncAt > 5 * 60 * 1000) {
      lastWorkersSyncAt = now;
      updatePlayerProfile(me, workersPatch, true);
    } else {
      updatePlayerProfile(me, workersPatch, false);
    }
  }

  // ===== Estimation des stocks entre deux relevés du cadran =====
  // Dernier relevé réel + production (bois : 1 par cm² de TDC toutes les 30 min ; pommes : champignonnière)
  // + convois reçus arrivés − convois envoyés. Les dépenses sont rattrapées par le prochain relevé (écart > 2 % → envoi immédiat).
  const WOOD_TICK_MS = 30 * 60 * 1000;
  const STOCK_FRESH_MS = 30 * 60 * 1000; // sous ce délai, la valeur n'est pas marquée « estimée »
  const STOCK_DRIFT_PCT = 0.02; // écart cadran / estimation qui déclenche un envoi immédiat
  const STOCK_DRIFT_MIN_GAP_MS = 5 * 60 * 1000;

  function stockCapsOf(prof) {
    const bw = (prof.buildings || {})["Entrepôt de Matériaux"];
    const bf = (prof.buildings || {})["Entrepôt de Nourriture"];
    return {
      capWood: bw ? warehouseCapacity(Number(bw.level)) : null,
      capFood: bf ? warehouseCapacity(Number(bf.level)) : null
    };
  }

  // Tous les convois connus (en route et récemment arrivés) : mouvements, livraisons d'ordres, journal local
  function collectStockConvoys() {
    const map = new Map();
    const add = (fromName, toName, wood, apples, sentAt, arrivalAt) => {
      const w = Number(wood) || 0;
      const a = Number(apples) || 0;
      const arr = Number(arrivalAt) || 0;
      const fromN = normalizePseudo(fromName);
      const toN = normalizePseudo(toName);
      if (!fromN || !toN || !arr || w + a <= 0) return;
      const key = `${fromN}|${toN}|${w}|${a}|${Math.round(arr / 60000)}`;
      const sent = Number(sentAt) || 0;
      const cur = map.get(key);
      if (!cur) map.set(key, { fromN, toN, wood: w, apples: a, sentAt: sent, arrivalAt: arr });
      else if (!cur.sentAt && sent) cur.sentAt = sent;
    };
    try {
      readJsonArray(STORAGE_KEYS.movements).forEach((m) => {
        if (m && m.type === "convoy") add((m.from && m.from.name) || m.createdBy, m.to && m.to.name, m.wood, m.apples, m.startAt, m.arrivalAt);
      });
    } catch (e) {}
    try {
      (convoyOrders || []).forEach((o) => {
        if (!o || !Array.isArray(o.deliveries)) return;
        o.deliveries.forEach((d) => add((d && (d.by || d.loggedBy)) || o.from, o.to, d && d.wood, d && d.apples, d && d.at, d && d.arrivalAt));
      });
    } catch (e) {}
    try {
      (convoyLog || []).forEach((c) => c && add(c.from, c.to, c.wood, c.apples, 0, c.arrivalAt));
    } catch (e) {}
    return Array.from(map.values());
  }

  // opts.sharedOnly : ne part que du dernier relevé partagé (ce que voient les autres), pas du cadran en direct
  function estimatePlayerStock(pseudo, now = Date.now(), opts = {}) {
    const norm = normalizePseudo(pseudo);
    if (!norm) return null;
    const prof = getPlayerProfile(pseudo);
    const caps = stockCapsOf(prof);
    let base = prof.food != null && prof.wood != null && prof.resAt > 0 ? { food: prof.food, wood: prof.wood, at: prof.resAt } : null;
    if (!opts.sharedOnly && norm === normalizePseudo(getDevUser())) {
      const live = readOwnResources();
      if (live && Number.isFinite(Number(live.food)) && Number.isFinite(Number(live.wood)) && Number(live.at) > (base ? base.at : 0)) {
        base = { food: Number(live.food), wood: Number(live.wood), at: Number(live.at) };
      }
    }
    if (!base) return { known: false, ...caps };

    const dt = Math.max(0, now - base.at);
    let wood = base.wood;
    let food = base.food;
    const tdcRaw = getPlayerTdc(pseudo);
    // pas plus de bois que d'ouvrières disponibles, et ce nombre baisse pendant un convoi puis remonte à son arrivée
    if (tdcRaw > 0 && dt > 0) {
      wood += Math.floor(usefulTdcIntegral(tdcRaw, workersModel(pseudo, !!opts.sharedOnly), base.at, now) / WOOD_TICK_MS);
    }
    const champ = (prof.buildings || {})["Champignonnière"];
    const perDay = champ ? CHAMPI_PROD_PER_DAY[Number(champ.level)] : null;
    if (perDay > 0 && dt > 0) food += Math.floor((perDay * dt) / 86400000);

    let inflightWood = 0;
    let inflightFood = 0;
    for (const c of collectStockConvoys()) {
      if (c.fromN === norm && c.sentAt > base.at && c.sentAt <= now) {
        wood -= c.wood;
        food -= c.apples;
      }
      if (c.toN === norm) {
        if (c.arrivalAt > base.at && c.arrivalAt <= now) {
          wood += c.wood;
          food += c.apples;
        } else if (c.arrivalAt > now) {
          inflightWood += c.wood;
          inflightFood += c.apples;
        }
      }
    }
    wood = Math.max(0, wood);
    food = Math.max(0, food);
    if (caps.capWood) wood = Math.min(wood, caps.capWood);
    if (caps.capFood) food = Math.min(food, caps.capFood);
    return { known: true, wood, food, ...caps, at: base.at, estimated: dt > STOCK_FRESH_MS, inflightWood, inflightFood };
  }

  // Place restante pour du bois chez un joueur (convois déjà en route comptés)
  function roomForWood(pseudo, now = Date.now()) {
    const est = estimatePlayerStock(pseudo, now);
    if (!est || !est.known || !est.capWood) return { known: false, est };
    return { known: true, room: Math.max(0, est.capWood - est.wood - est.inflightWood), est };
  }

  function stockAgoLabel(ts, now = Date.now()) {
    if (!ts) return "";
    const sec = Math.max(0, Math.floor((now - Number(ts)) / 1000));
    if (sec < 90) return "à l'instant";
    if (sec < 3600) return `il y a ${Math.round(sec / 60)} min`;
    if (sec < 86400) return `il y a ${Math.floor(sec / 3600)} h ${Math.round((sec % 3600) / 60)} min`;
    return `il y a ${Math.floor(sec / 86400)} j`;
  }

  // Ligne « place dans l'entrepôt de nourriture » du destinataire (convois de pommes en route comptés)
  function orderAppleRoomHtml(o, now) {
    const est = estimatePlayerStock(o.to, now);
    if (!est || !est.known || !est.capFood) return `<div class="fmz-gb-sub">🍎 Entrepôt de pommes : inconnu</div>`;
    const room = Math.max(0, est.capFood - est.food - est.inflightFood);
    const approx = est.estimated ? "≈ " : "";
    const txt = room <= 0 ? "entrepôt plein" : `${approx}${formatNumber(room)} pommes de libre`;
    const age = est.estimated ? ` · relevé ${stockAgoLabel(est.at, now)}` : "";
    return `<div class="fmz-gb-sub">${room <= 0 ? "🔴" : "🟢"} 🍎 Entrepôt de pommes : <b>${txt}</b>${age}</div>`;
  }

  // Ligne « place chez le destinataire » d'une carte d'ordre
  function orderRoomHtml(o, wantWood, now) {
    const to = pnLinkHtml(playerDisplayName(o.to));
    const r = roomForWood(o.to, now);
    if (!r.known) return `<div class="fmz-gb-sub">📦 Place chez ${to} : inconnue</div>`;
    const need = Math.max(0, Number(wantWood) || 0);
    const dot = r.room <= 0 ? "🔴" : r.room >= need ? "🟢" : "🟠";
    const approx = r.est.estimated ? "≈ " : "";
    const txt = r.room <= 0 ? "entrepôt plein" : `${approx}${formatNumber(r.room)} bois`;
    const age = r.est.estimated ? ` · relevé ${stockAgoLabel(r.est.at, now)}` : "";
    return `<div class="fmz-gb-sub">${dot} Place chez ${to} : <b>${txt}</b>${age}</div>`;
  }

  // Outil de diagnostic : montre ce que le script lit dans le cadran et copie son code HTML
  function showResourceDiag() {
    const old = document.getElementById("fmz-res-diag");
    if (old) old.remove();
    const res = readResourcePanel();
    let report;
    if (!res) {
      report =
        "Cadran NON trouvé.\nPseudo cherché : « S5 " + getDevUser() + " » (en-têtes trouvés : " + resPanelCache.heads + ")\n" +
        (resPanelCache.heads ? "En-tête trouvé mais sans 4 nombres à proximité.\n" : "Aucun en-tête à ce nom : le pseudo du script correspond-il à ton compte ?\n") +
        "URL : " + location.href + (resPanelCache.debugHtml ? "\n\n--- HTML autour de l'en-tête ---\n" + resPanelCache.debugHtml : "");
    } else {
      const v = res.values;
      report =
        "Cadran trouvé (méthode : " + res.via + ", complet : " + (res.ok ? "oui" : "non") + ")\n" +
        "Ouvrières : " + v.workers + "\nPommes : " + v.food + "\nBois : " + v.wood + "\nTerrain de chasse : " + v.tdc + "\n" +
        "Valeurs lues :\n" + res.detail + "\n" +
        "URL : " + location.href + "\n\n--- HTML ---\n" + res.root.outerHTML.replace(/\s+/g, " ").slice(0, 7000);
    }
    const box = document.createElement("div");
    box.id = "fmz-res-diag";
    box.style.cssText = "position:fixed;inset:8% 4% auto 4%;z-index:2147483647;background:#1e293b;color:#e2e8f0;border:1px solid #64748b;border-radius:10px;padding:10px;font:12px sans-serif;box-shadow:0 8px 30px rgba(0,0,0,.6)";
    box.innerHTML = `<div style="display:flex;gap:6px;margin-bottom:6px"><button type="button" data-res-diag="copy" style="padding:5px 10px">📋 Copier</button><button type="button" data-res-diag="close" style="padding:5px 10px">✕ Fermer</button></div><textarea readonly style="width:100%;height:46vh;background:#0f172a;color:#e2e8f0;border:1px solid #475569;font:11px monospace"></textarea>`;
    box.querySelector("textarea").value = report;
    box.addEventListener("click", (e) => {
      const b = e.target.closest("[data-res-diag]");
      if (!b) return;
      if (b.getAttribute("data-res-diag") === "close") { box.remove(); return; }
      const ta = box.querySelector("textarea");
      ta.select();
      try { navigator.clipboard.writeText(ta.value); } catch (e2) { document.execCommand("copy"); }
      b.textContent = "✓ Copié";
    });
    document.body.appendChild(box);
  }

  function scrapeLaboratoirePage(forceScan = false, textOverride = null) {
    if (textOverride == null && (!IS_LABORATOIRE || !document.body)) return 0;
    const now = Date.now();
    const text = textOverride != null ? textOverride : readPageTextWithoutOwnUi();
    if (textOverride == null) {
      const sig = text.replace(/\s+/g, " ").trim();
      if (!forceScan && sig && sig === lastLaboSig) return 0;
      lastLaboSig = sig;
    }

    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const timers = extractActiveTimersFromLines(lines, now);
    const lab = {};
    let detectedVa = null;

    for (let i = 0; i < lines.length; i++) {
      let entry = parseLevelEntryFromLine(lines[i]);
      if (!entry && i + 1 < lines.length) {
        entry = parseLevelEntryFromLine(`${lines[i]} ${lines[i + 1]}`);
      }
      if (!entry) continue;
      const labName = canonicalLevelName(entry.name, LAB_NAMES);
      if (!labName) continue;
      const timerInfo = entry.targetLevel != null ? matchTimerToEntry(labName, entry.targetLevel, timers, LAB_NAMES) : { remainingText: "", finishAt: 0 };
      lab[labName] = {
        level: entry.level,
        targetLevel: entry.targetLevel,
        remainingText: timerInfo.remainingText,
        finishAt: timerInfo.finishAt,
        updatedAt: now
      };
      if (labName === "Vitesse d'attaque") {
        detectedVa = entry.level;
      }
    }

    const count = Object.keys(lab).length;
    if (count > 0 || detectedVa != null) {
      const patch = { lab };
      if (detectedVa != null) {
        patch.attackSpeed = detectedVa;
      }
      updatePlayerProfile(getDevUser(), patch, true);
    }
    return count;
  }

  function extractHuntsFromPage() {
    const now = Date.now();
    const playerName = getDevUser();
    const existingArrivals = readCleanTimedArray(STORAGE_KEYS.hunts, now).map((h) => h && h.arrivalAt);
    const fullText = document.body ? document.body.innerText : "";
    const lines = fullText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const blocks = [];
    let current = null;

    for (const line of lines) {
      if (/^-?\s*vos\s+chasseuses?\s+vont\s+conqu[eé]rir\b/i.test(line)) {
        if (current) blocks.push(current);
        current = [line.replace(/^-+\s*/, "")];
      } else if (current) {
        if (/^(?:attaque\(s\)\s+en\s+cours|vos\s+arm[ée]es?|convois?)/i.test(line)) {
          blocks.push(current);
          current = null;
        } else {
          current.push(line);
        }
      }
    }
    if (current) blocks.push(current);

    const detected = [];
    blocks.forEach((blk, idx) => {
      const head = blk[0];
      const remSec = parseRemainingSeconds(head);
      if (remSec === null || remSec <= 0) return;

      const areaMatch = head.match(/conqu[eé]rir\s+([\d\s\u00a0.,]+)\s*cm(?:²|2)/i);
      const area = areaMatch ? parseLeadingFrNumber(areaMatch[1]) : null;
      const arrivalMatch = blk.join(" ").match(/arriv[ée]e?\s+((?:demain\s+)?à\s+\d{1,2}h\d{2})/i);
      const arrivalLabel = arrivalMatch ? arrivalMatch[1] : "";

      const arrivalAt = computeArrivalTimestamp(remSec, now, existingArrivals);
      const sig = buildStableSig(
        [
          normalizePseudo(playerName),
          area || 0
        ],
        arrivalAt,
        arrivalLabel
      );

      detected.push({
        id: "hunt_" + sig + "_" + idx,
        sig,
        type: "hunt",
        player: playerName,
        area,
        troops: [],
        arrivalLabel,
        firstSeenAt: now,
        detectedAt: now,
        arrivalAt,
        active: true
      });
    });

    return detected;
  }

  function reconcileHunts() {
    const now = Date.now();
    const playerName = getDevUser();
    const normPlayer = normalizePseudo(playerName);
    const currentScan = extractHuntsFromPage();
    const seenSigs = new Set(currentScan.map((h) => h.sig));

    let stored = readCleanTimedArray(STORAGE_KEYS.hunts, now);

    const canPruneHunts = IS_RESSOURCES || currentScan.length > 0;
    stored = stored.filter((h) => {
      if (normalizePseudo(h.player) !== normPlayer) return true;
      if (h.source === "forum") return h.arrivalAt > now; // lue sur le forum : la page Ressources ne la montre pas
      if (!h.active || h.arrivalAt <= now) return false;
      return canPruneHunts ? seenSigs.has(h.sig) : true;
    });

    const bySig = new Map(stored.map((h) => [h.sig, h]));
    for (const item of currentScan) {
      const prev = bySig.get(item.sig);
      if (prev) {
        const diff = Math.abs(prev.arrivalAt - item.arrivalAt);
        const mergedItem = {
          ...prev,
          area: item.area ?? prev.area,
          troops: [],
          arrivalLabel: item.arrivalLabel || prev.arrivalLabel,
          firstSeenAt: Number(prev.firstSeenAt || prev.detectedAt || item.firstSeenAt || now),
          arrivalAt: diff < 180000 ? prev.arrivalAt : item.arrivalAt,
          active: true
        };
        bySig.set(item.sig, mergedItem);
        recordHuntBenchmark(mergedItem, now);
      } else {
        bySig.set(item.sig, item);
        recordHuntBenchmark(item, now);
      }
    }

    const nextHunts = dedupeForumHunts(Array.from(bySig.values()));
    archiveFinishedHunts(nextHunts, now);
    writeJsonArray(STORAGE_KEYS.hunts, nextHunts);
    const myHunts = nextHunts
      .filter((h) => normalizePseudo(h.player) === normPlayer)
      .map((h) => ({
        id: h.id,
        sig: h.sig,
        type: "hunt",
        player: h.player,
        area: h.area || 0,
        arrivalLabel: h.arrivalLabel || "",
        firstSeenAt: h.firstSeenAt,
        detectedAt: h.detectedAt,
        arrivalAt: h.arrivalAt,
        active: true
      }));
    syncWithWorker({ kind: "hunts", player: playerName, hunts: myHunts });
    return nextHunts;
  }

  function findHuntAreaInput() {
    const inputs = Array.from(document.querySelectorAll("input[type='text'], input[type='number'], input:not([type])"))
      .filter((el) => !(el.closest && (el.closest(".fmz-inline, #fmz-gb-root") || el.closest("#fmz-gb-left-dock"))));
    for (const inp of inputs) {
      const ctx = ((inp.parentElement && inp.parentElement.innerText) || "") + " " + (inp.name || "") + " " + (inp.id || "");
      if (/cm(?:²|2)|terrain|superficie/i.test(ctx)) return inp;
    }
    return inputs[0] || null;
  }

  function updateAcquerirTerrainPreview() {
    if (!IS_ACQUERIR_TERRAIN || !document.body) return;
    const areaInp = findHuntAreaInput();
    if (!areaInp) return;

    let previewBox = document.getElementById("fmz-hunt-live-preview");
    if (!previewBox) {
      previewBox = document.createElement("div");
      previewBox.id = "fmz-hunt-live-preview";
      previewBox.style.cssText =
        "margin-top:8px;padding:8px 10px;background:rgba(11,18,32,.9);color:#f0f9ff;border:1px solid rgba(56,189,248,.35);border-radius:10px;font-size:12px;line-height:1.45;font-variant-numeric:tabular-nums;";
      areaInp.insertAdjacentElement("afterend", previewBox);
      areaInp.addEventListener("input", updateAcquerirTerrainPreview);
      areaInp.addEventListener("change", updateAcquerirTerrainPreview);
    }

    const areaVal = parseFrInt(areaInp.value) || 0;
    const baseTdc = getPlayerTdc(getDevUser());

    if (areaVal <= 0) {
      previewBox.innerHTML =
        `🎯 <b>Aperçu chasse :</b> saisis un terrain à conquérir pour voir le <b>TDC après chasse</b> et la <b>durée estimée</b>` +
        (baseTdc ? ` (TDC actuel : <b>${formatNumber(baseTdc)} cm²</b>)` : "") +
        `.`;
      return;
    }

    const afterTdc = baseTdc ? baseTdc + areaVal : null;
    const estSec = estimateHuntDurationSec(areaVal);
    previewBox.innerHTML =
      `🎯 <b>Aperçu chasse (+${formatNumber(areaVal)} cm²) :</b><br>` +
      `• TDC : ${baseTdc ? `<b>${formatNumber(baseTdc)} → <span style="color:#6ee7b7">${formatNumber(afterTdc)}</span> cm²</b>` : `<i>TDC actuel inconnu (ouvre Membres)</i>`}<br>` +
      `• Durée estimée : <b>${formatDuration(estSec)}</b>`;
  }

  function setupAcquerirTerrainGuard() {
    if (!IS_ACQUERIR_TERRAIN || !document.body) return;
    updateAcquerirTerrainPreview();
    if (document.body.dataset.fmzHuntGuardBound === "1") return;
    document.body.dataset.fmzHuntGuardBound = "1";

    const readPlannedHuntDurationSec = (areaVal) => {
      const bodyText = document.body ? document.body.innerText : "";
      const durLine = bodyText.split(/\r?\n/).find((l) => /cette\s+chasse\s+durera/i.test(l));
      const parsedSec = durLine ? parseRemainingSeconds(durLine) : null;
      if (parsedSec && parsedSec > 0) return parsedSec;
      return estimateHuntDurationSec(areaVal) || 60;
    };

    const checkHuntImpact = (areaVal) => {
      const now = Date.now();
      const playerName = getDevUser();
      const playerNorm = normalizePseudo(playerName);
      const durSec = readPlannedHuntDurationSec(areaVal);
      const simHunt = {
        id: "sim_hunt_" + now,
        sig: "sim_hunt_" + now,
        type: "hunt",
        player: playerName,
        area: areaVal,
        arrivalAt: now + durSec * 1000
      };

      const beforeSim = simulateTimeline(now, []);
      const afterSim = simulateTimeline(now, [simHunt]);

      const newlyFailing = [];
      for (const [atkId, afterEv] of afterSim.attacks.entries()) {
        if (!afterEv.willFail) continue;
        const beforeEv = beforeSim.attacks.get(atkId);
        if (beforeEv && beforeEv.willFail) continue;

        const atk = afterEv.item;
        const involvesMe =
          normalizePseudo(atk.attacker) === playerNorm ||
          normalizePseudo(atk.target) === playerNorm;
        if (!involvesMe) continue;

        newlyFailing.push(
          `• ${rankPrefix(atk.attacker)}${playerDisplayName(atk.attacker)} → ${rankPrefix(atk.target)}${playerDisplayName(atk.target)} (${afterEv.failReason}, TDC ${formatNumber(afterEv.attacker.before)} vs ${formatNumber(afterEv.target.before)} cm²)`
        );
      }

      return newlyFailing;
    };

    const handleLaunchAttempt = (e) => {
      const areaInp = findHuntAreaInput();
      const areaVal = areaInp ? (parseFrInt(areaInp.value) || 0) : 0;
      if (areaVal <= 0) return;

      const failingAttacks = checkHuntImpact(areaVal);
      if (!failingAttacks.length) return;

      const msg =
        `⚠️ Attention : lancer cette chasse de +${formatNumber(areaVal)} cm² va faire échouer ${failingAttacks.length} attaque(s) en cours (règle 50%–300% du TDC) :\n\n` +
        failingAttacks.join("\n") +
        `\n\nVeux-tu quand même lancer la chasse ?`;

      if (!window.confirm(msg)) {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === "function") e.stopImmediatePropagation();
      }
    };

    document.addEventListener(
      "click",
      (e) => {
        const btn = e.target && e.target.closest ? e.target.closest("input[type='submit'], button") : null;
        if (!btn) return;
        if (btn.closest && (btn.closest(".fmz-inline, #fmz-gb-root") || btn.closest("#fmz-gb-left-dock"))) return;
        const label = ((btn.value || btn.innerText || "")).trim();
        if (/lancer\s+la\s+chasse/i.test(label)) {
          handleLaunchAttempt(e);
        }
      },
      true
    );
  }

  function getIncomingAttacksForCurrentUser() {
    const now = Date.now();
    const meNorm = normalizePseudo(getDevUser());
    if (!meNorm) return [];

    return readCleanTimedArray(STORAGE_KEYS.attacks, now)
      .filter((a) => a && a.arrivalAt > now && normalizePseudo(a.target) === meNorm)
      .sort((a, b) => Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0));
  }

  function getOutgoingAttacksForCurrentUser(now = Date.now()) {
    const meNorm = normalizePseudo(getDevUser());
    if (!meNorm) return [];

    return getAllAllianceAttacks(now).filter((a) => normalizePseudo(a.attacker) === meNorm);
  }

  function getAllAllianceAttacks(now = Date.now()) {
    const seen = new Set();
    return readCleanTimedArray(STORAGE_KEYS.attacks, now)
      .filter((a) => {
        if (!a || Number(a.arrivalAt || 0) <= now) return false;
        const k = String(a.sig || a.id);
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
      })
      .sort((a, b) => Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0));
  }

  function getAllActiveHunts(now = Date.now()) {
    return dedupeForumHunts(readCleanTimedArray(STORAGE_KEYS.hunts, now)
      .filter((h) => h && Number(h.arrivalAt || 0) > now))
      .sort((a, b) => Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0));
  }

  let convoyOrders = readJsonArray(STORAGE_KEYS.convoyOrders);
  convoyOrders.forEach((o) => {
    if (!Array.isArray(o.deliveries)) o.deliveries = [];
  });
  let convoyLog = readJsonArray(STORAGE_KEYS.convoyLog);
  const convoyDrafts = {};
  const applesPctDrafts = {}; // pourcentage de pommes en cours de saisie par le receveur
  const convoyBlocked = {}; // ordres dont l'envoi a été suspendu (entrepôt plein) : { [orderId]: { wood, message } }
  let lastCommerceMessage = "";
  let accountDrawerOpen = false;

  function saveConvoyOrdersLocal() {
    writeJsonArray(STORAGE_KEYS.convoyOrders, convoyOrders);
  }

  function saveConvoyLog() {
    writeJsonArray(STORAGE_KEYS.convoyLog, convoyLog.slice(-50));
  }

  function getConvoySummaryForUser(userName, now = Date.now()) {
    const meNorm = normalizePseudo(userName);
    if (!meNorm) return { incoming: [], outgoing: [] };

    const activeMovements = readCleanTimedArray(STORAGE_KEYS.movements, now).filter(
      (m) => m && m.type === "convoy" && Number(m.arrivalAt || 0) > now
    );

    const byKey = new Map();
    for (const m of activeMovements) {
      const fromName = playerDisplayName((m.from && m.from.name) || m.createdBy || "Joueur");
      const toName = playerDisplayName((m.to && m.to.name) || "Destinataire");
      const wood = Number(m.wood) || 0;
      const apples = Number(m.apples) || 0;
      const arrivalAt = Number(m.arrivalAt);
      const key = `${normalizePseudo(fromName)}|${normalizePseudo(toName)}|${wood}|${apples}|${Math.round(arrivalAt / 60000)}`;
      if (!byKey.has(key)) {
        byKey.set(key, {
          id: String(m.id || key),
          fromName,
          toName,
          wood,
          apples,
          arrivalAt,
          duration: Number(m.duration) || 0,
          ants: Math.floor(Number(m.ants) || 0)
        });
      }
    }

    for (const o of convoyOrders) {
      if (!o || !Array.isArray(o.deliveries)) continue;
      for (const d of o.deliveries) {
        const arrAt = Number(d && d.arrivalAt || 0);
        if (!arrAt || arrAt <= now) continue;
        const fromName = playerDisplayName(d.by || d.loggedBy || o.from || "Joueur");
        const toName = playerDisplayName(o.to || "Destinataire");
        const wood = Number(d.wood) || 0;
        const apples = Number(d.apples) || 0;
        const key = `${normalizePseudo(fromName)}|${normalizePseudo(toName)}|${wood}|${apples}|${Math.round(arrAt / 60000)}`;
        if (!byKey.has(key)) {
          byKey.set(key, {
            id: d.movementId ? String(d.movementId) : key,
            fromName,
            toName,
            wood,
            apples,
            arrivalAt: arrAt
          });
        }
      }
    }

    const all = dedupeByConvoy(
      Array.from(byKey.values()),
      (c) => `${normalizePseudo(c.fromName)}|${normalizePseudo(c.toName)}|${Number(c.wood || 0)}|${Number(c.apples || 0)}`,
      (c) => c.arrivalAt,
      (c) => c.duration
    ).sort((a, b) => a.arrivalAt - b.arrivalAt);
    return {
      incoming: all.filter((c) => normalizePseudo(c.toName) === meNorm),
      outgoing: all.filter((c) => normalizePseudo(c.fromName) === meNorm)
    };
  }
  let importToastTimer = null;
  let lastArmeeSnapshotKey = "";
  let lastCommerceSnapshotKey = "";

  function ensureImportToastContainer() {
    if (!document.body) return null;
    injectGlobalBubbleStyles();

    let wrap = document.getElementById("fmz-armee-badge-wrap");
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = "fmz-armee-badge-wrap";
      wrap.innerHTML = `<div id="fmz-armee-bubble" role="status" aria-live="polite"></div>`;
      document.body.appendChild(wrap);
    } else if (!document.body.contains(wrap)) {
      document.body.appendChild(wrap);
    }
    return wrap;
  }

  function showImportedToast(message = "Données importées") {
    ensureImportToastContainer();
    const bubble = document.getElementById("fmz-armee-bubble");
    if (!bubble) return;
    bubble.innerHTML = `<span class="fmz-toast-check">✓</span><span>${esc(message)}</span>`;
    bubble.classList.remove("show");
    void bubble.offsetWidth;
    bubble.classList.add("show");
    if (importToastTimer) clearTimeout(importToastTimer);
    importToastTimer = setTimeout(() => {
      bubble.classList.remove("show");
    }, 3000);
  }

  // ---------- Attaques lancées : on retient l'armée envoyée au clic sur « Attaquer » ----------
  // Utile quand l'armée est masquée dans « Attaque(s) en cours » (script d'un joueur) : le script reprend
  // alors les fourmis réellement envoyées pour calculer la règle 50–300 %, la prise max, etc.
  function readLaunches() {
    try {
      const a = JSON.parse(localStorage.getItem(STORAGE_KEYS.launchedAttacks) || "[]");
      return Array.isArray(a) ? a : [];
    } catch (e) {
      return [];
    }
  }

  function writeLaunches(arr) {
    try {
      localStorage.setItem(STORAGE_KEYS.launchedAttacks, JSON.stringify(arr.slice(-40)));
    } catch (e) {}
  }

  function launchKindKey(k) {
    return String(k || "")
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z]/g, "");
  }

  function pruneLaunches(list, now) {
    // Rattachée à une attaque : on la garde jusqu'à l'arrivée ; sinon 15 min (attaque refusée par le jeu, par ex.)
    return list.filter((l) => l && (l.arrivalAt > 0 ? l.arrivalAt + 60000 > now : now - Number(l.launchedAt || 0) < 15 * 60 * 1000));
  }

  let lastLaunchCaptureSig = "";
  let lastLaunchCaptureAt = 0;

  function captureAttackLaunch(buttonLabel) {
    const lm = String(buttonLabel || "").match(/^\s*attaquer\s+(.+?)\s*!?\s*$/i);
    if (!lm) return;
    const target = playerDisplayName(lm[1]);
    const targetPseudo = normalizePseudo(target);
    if (!targetPseudo) return;

    // Lieu visé
    let targetKind = "";
    const sel = Array.from(document.querySelectorAll("select")).find((el) => {
      if (el.closest && (el.closest(".fmz-inline, #fmz-gb-root") || el.closest("#fmz-gb-left-dock"))) return false;
      return Array.from(el.options).some((o) => /terrain|fourmili|d[oô]me/i.test(o.textContent || ""));
    });
    if (sel && sel.selectedIndex >= 0) {
      const t = String(sel.options[sel.selectedIndex].textContent || "");
      if (/terrain/i.test(t)) targetKind = "Terrain de chasse";
      else if (/fourmili/i.test(t)) targetKind = "Fourmilière";
      else if (/d[oô]me/i.test(t)) targetKind = "Dôme";
    }

    // Armée envoyée (champs de la colonne « Armée »)
    const troops = [];
    document.querySelectorAll("tr").forEach((tr) => {
      if (tr.closest && (tr.closest(".fmz-inline, #fmz-gb-root") || tr.closest("#fmz-gb-left-dock"))) return;
      const input = tr.querySelector("input[type=text], input[type=number], input:not([type])");
      const first = tr.cells && tr.cells[0];
      if (!input || !first) return;
      const qty = parseFrInt(input.value);
      const name = String(first.innerText || "").replace(/\s+/g, " ").trim();
      if (qty && qty > 0 && name) troops.push({ quantity: qty, name });
    });
    const ants = troops.reduce((sum, t) => sum + t.quantity, 0);
    if (ants <= 0) return;

    const sig = `${targetPseudo}|${targetKind}|${ants}`;
    const now = Date.now();
    if (sig === lastLaunchCaptureSig && now - lastLaunchCaptureAt < 3000) return; // clic + submit = un seul enregistrement
    lastLaunchCaptureSig = sig;
    lastLaunchCaptureAt = now;

    const list = pruneLaunches(readLaunches(), now);
    list.push({
      id: now + "_" + Math.floor(Math.random() * 1e6),
      target,
      targetPseudo,
      targetKind,
      troops,
      ants,
      launchedAt: now,
      arrivalAt: 0
    });
    writeLaunches(list);
    showImportedToast(`Attaque enregistrée : ${formatNumber(ants)} fourmis → ${target}`);
  }

  // Rattache une attaque vue dans « Attaque(s) en cours » à un lancement mémorisé
  function matchLaunchForAttack(item, now) {
    const original = readLaunches();
    const list = pruneLaunches(original, now);
    const sameTarget = (l) =>
      l.targetPseudo === item.targetPseudo &&
      (!l.targetKind || !item.targetKind || launchKindKey(l.targetKind) === launchKindKey(item.targetKind));

    let hit = list.find((l) => l.arrivalAt > 0 && sameTarget(l) && Math.abs(l.arrivalAt - item.arrivalAt) <= 180000) || null;
    let changed = list.length !== original.length;
    if (!hit) {
      const cand = list
        .filter((l) => !l.arrivalAt && sameTarget(l) && Number(l.launchedAt) <= item.arrivalAt && (item.ants <= 0 || l.ants === item.ants))
        .sort((a, b) => a.launchedAt - b.launchedAt)[0];
      if (cand) {
        cand.arrivalAt = item.arrivalAt;
        hit = cand;
        changed = true;
      }
    }
    if (changed) writeLaunches(list);
    return hit;
  }

  let attackLaunchBound = false;
  function bindAttackLaunchCapture() {
    if (attackLaunchBound || !IS_ATTACK_PAGE) return;
    attackLaunchBound = true;
    document.addEventListener(
      "click",
      (e) => {
        const btn = e.target && e.target.closest ? e.target.closest("input[type=submit], input[type=button], button") : null;
        if (!btn) return;
        const label = String(btn.value || btn.textContent || "");
        if (/^\s*attaquer\s+\S/i.test(label)) captureAttackLaunch(label);
      },
      true
    );
    document.addEventListener(
      "submit",
      (e) => {
        const f = e.target;
        if (!f || !f.querySelector) return;
        const btn = f.querySelector("input[type=submit], button[type=submit], button:not([type])");
        const label = String((btn && (btn.value || btn.textContent)) || "");
        if (/^\s*attaquer\s+\S/i.test(label)) captureAttackLaunch(label);
      },
      true
    );
  }

  function extractAttacksFromArmeePage() {
    const now = Date.now();
    const attackerName = getDevUser();
    const existingArrivals = readCleanTimedArray(STORAGE_KEYS.attacks, now).map((a) => a && a.arrivalAt);
    const fullText = document.body ? document.body.innerText : "";
    const lines = fullText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);

    const blocks = [];
    let current = null;

    for (const line of lines) {
      if (/^-?\s*vous\s+allez\s+attaquer\s+/i.test(line)) {
        if (current) blocks.push(current);
        current = [line.replace(/^-+\s*/, "")];
      } else if (current) {
        if (/^(?:troupes(?:\s+en\s+attaques?)?\s*:|arriv[ée]e?\s+(?:demain\s+)?à\s+)/i.test(line)) {
          current.push(line);
        } else if (/^-?\s*vous\s+(?:allez|chassez|convoquez)/i.test(line)) {
          blocks.push(current);
          current = null;
        }
      }
    }
    if (current) blocks.push(current);

    const parsed = [];
    blocks.forEach((blk, idx) => {
      const head = blk[0];
      const remSec = parseRemainingSeconds(head);
      if (remSec === null || remSec <= 0) return;

      const targetMatch = head.match(/vous\s+allez\s+attaquer\s+(.+?)\s+dans\s+/i);
      const rawTargetFull = targetMatch ? targetMatch[1].trim() : "";
      const kindMatch = rawTargetFull.match(/\((Terrain de chasse|Fourmilière|Fourmiliere|Dôme|Dome)\)\s*$/i);
      const targetKind = kindMatch ? kindMatch[1] : "";
      const targetRaw = playerDisplayName(
        kindMatch ? rawTargetFull.slice(0, kindMatch.index).trim() : rawTargetFull
      );
      const targetPseudo = normalizePseudo(targetRaw);

      if (!targetPseudo) return;

      const troopLine = blk.find((l) => /troupes(?:\s+en\s+attaques?)?\s*:/i.test(l)) || "";
      let troops = parseTroopsList(troopLine);
      let totalAnts = troops.reduce((sum, t) => sum + (Number(t.quantity) || 0), 0);
      if (totalAnts <= 0) {
        const antMatch = blk.join(" ").match(/([\d\s\u00a0.,]+)\s+fourmis?\b/i);
        if (antMatch) {
          totalAnts = parseFrInt(antMatch[1]) || 0;
        }
      }

      const arrivalLine = blk.find((l) => /arriv[ée]e?\s+(?:demain\s+)?à\s+/i.test(l)) || "";
      const arrivalMatch = arrivalLine.match(/arriv[ée]e?\s+((?:demain\s+)?à\s+\d{1,2}h\d{2})/i);
      const arrivalLabel = arrivalMatch ? arrivalMatch[1] : "";

      const arrivalAt = computeArrivalTimestamp(remSec, now, existingArrivals);

      // Armée masquée sur la page : on reprend les fourmis envoyées au lancement
      let antsSource = "";
      const launched = matchLaunchForAttack({ targetPseudo, targetKind, arrivalAt, ants: totalAnts }, now);
      if (launched && totalAnts <= 0) {
        troops = launched.troops.map((t) => ({ quantity: t.quantity, name: t.name }));
        totalAnts = launched.ants;
        antsSource = "lancement";
      }

      const sig = buildStableSig(
        [
          normalizePseudo(attackerName),
          targetPseudo,
          totalAnts,
          troops.map((t) => `${t.quantity}:${t.name.toLowerCase()}`).join("|")
        ],
        arrivalAt,
        arrivalLabel
      );

      parsed.push({
        id: "atk_" + sig + "_" + idx,
        sig,
        type: "attack",
        attacker: playerDisplayName(attackerName),
        target: targetRaw,
        targetPseudo,
        targetKind,
        troops,
        ants: totalAnts,
        antsSource,
        arrivalLabel,
        rawText: blk.join(" "),
        detectedAt: now,
        arrivalAt,
        active: true
      });
    });

    return parsed;
  }

  // La page Armée est-elle bien chargée ET sans aucune attaque en cours ? (sert à distinguer « le joueur a annulé /
  // ses attaques sont arrivées » d'une lecture ratée de la page, qui ne doit rien effacer)
  function armeeEmptyConfirmed() {
    try {
      if (!IS_ARMEE || !document.body || document.readyState !== "complete") return false;
      const text = readPageTextWithoutOwnUi();
      if (text.length < 300) return false;
      return !text.split(/\r?\n/).some(
        (l) => /attaquer/i.test(l) && /\d+\s*(?:jours?|j|heures?|h|minutes?|mins?|m|secondes?|secs?|s)\b/i.test(l)
      );
    } catch (e) {
      return false;
    }
  }

  function reconcileArmeeAttacks() {
    const now = Date.now();
    const attackerName = getDevUser();
    const normAttacker = normalizePseudo(attackerName);
    const currentScan = extractAttacksFromArmeePage();
    const seenSigs = new Set(currentScan.map((a) => a.sig));

    let stored = readCleanTimedArray(STORAGE_KEYS.attacks, now);

    // Sur ennemie.php (page de lancement), la liste des attaques en cours n'est pas affichée :
    // on ne supprime donc jamais d'attaque connue depuis cette page.
    const emptyConfirmed = currentScan.length === 0 && armeeEmptyConfirmed();
    const canPruneAttacks = currentScan.length > 0 || emptyConfirmed;
    stored = stored.filter((a) => {
      if (normalizePseudo(a.attacker) !== normAttacker) return true;
      if (a.source === "forum") return a.arrivalAt > now; // lue sur le forum : la page Armée ne la montre pas
      if (!a.active || a.arrivalAt <= now) return false;
      return canPruneAttacks ? seenSigs.has(a.sig) : true;
    });

    const bySig = new Map(stored.map((a) => [a.sig, a]));
    let addedOrUpdatedCount = 0;

    for (const item of currentScan) {
      const prev = bySig.get(item.sig);
      if (prev) {
        const diff = Math.abs(prev.arrivalAt - item.arrivalAt);
        bySig.set(item.sig, {
          ...prev,
          attacker: playerDisplayName(attackerName),
          target: item.target,
          targetPseudo: item.targetPseudo,
          targetKind: item.targetKind || prev.targetKind,
          troops: item.troops.length ? item.troops : prev.troops,
          ants: item.ants || prev.ants,
          antsSource: item.antsSource || prev.antsSource || "",
          arrivalLabel: item.arrivalLabel || prev.arrivalLabel,
          rawText: item.rawText || prev.rawText || "",
          arrivalAt: diff < 180000 ? prev.arrivalAt : item.arrivalAt,
          active: true
        });
      } else {
        bySig.set(item.sig, item);
        addedOrUpdatedCount++;
      }
    }

    const nextAttacks = dedupeForumAttacks(Array.from(bySig.values()));
    writeJsonArray(STORAGE_KEYS.attacks, nextAttacks);
    const myAttacks = nextAttacks.filter((a) => normalizePseudo(a.attacker) === normAttacker);
    syncWithWorker({ kind: "attacks", attacker: attackerName, attacks: myAttacks, confirmedEmpty: !myAttacks.length && emptyConfirmed });

    const snapshotKey = currentScan.map((a) => a.sig).sort().join("||");
    if (currentScan.length > 0 && (addedOrUpdatedCount > 0 || snapshotKey !== lastArmeeSnapshotKey)) {
      lastArmeeSnapshotKey = snapshotKey;
    } else if (currentScan.length === 0) {
      lastArmeeSnapshotKey = "";
    }

    return nextAttacks;
  }

  function removeLegacyRessourcesPanel() {
    const oldPanel = document.getElementById("fmz-panel");
    if (oldPanel) oldPanel.remove();
    const oldStyle = document.getElementById("fmz-script-style");
    if (oldStyle) oldStyle.remove();
  }

  function findPlayerByPseudo(name) {
    const n = normalizePseudo(name);
    return DEFAULT_PLAYERS.find((p) => normalizePseudo(p.name) === n) || null;
  }

  function orderDelivered(o) {
    let wood = 0;
    let apples = 0;
    for (const d of (o && o.deliveries) || []) {
      wood += Math.max(0, Number(d && d.wood) || 0);
      apples += Math.max(0, Number(d && d.apples) || 0);
    }
    return { wood, apples, total: wood + apples };
  }

  // Reste à livrer (bois + pommes : les deux comptent dans le montant de l'ordre)
  function orderRemaining(o) {
    return Math.max(0, (Number(o && o.amount) || 0) - orderDelivered(o).total);
  }

  // Demande du receveur : part de l'envoi à livrer en pommes (0 = tout en bois)
  function orderApplesPct(o) {
    const p = Math.round(Number(o && o.applesPct));
    return p > 0 && p <= 100 ? p : 0;
  }

  // Reste à livrer, réparti en bois / pommes selon la demande du receveur
  function orderRemainingSplit(o) {
    const rem = orderRemaining(o);
    const pct = orderApplesPct(o);
    if (!rem) return { wood: 0, apples: 0, rem: 0, pct };
    const targetApples = Math.round(((Number(o && o.amount)) || 0) * pct / 100);
    const apples = Math.min(rem, Math.max(0, targetApples - orderDelivered(o).apples));
    return { wood: rem - apples, apples, rem, pct };
  }

  function getOngoingDirectConvoys(now = Date.now()) {
    const raw = readCleanTimedArray(STORAGE_KEYS.movements, now).filter(
      (m) => m && m.type === "convoy" && Number(m.arrivalAt || 0) > now
    );
    return dedupeConvoyList(raw);
  }

  // ---------- Cycle d'un ordre de convoi ----------
  // todo        : à livrer (en tout ou en partie), lot de moins de 24 h
  // late        : à livrer, lot de plus de 24 h non soldé : reste visible, ne bloque plus le lot suivant
  //               et le reste dû vient EN PLUS des ordres du nouveau lot (report)
  // processing  : tout est couvert par des convois, le dernier n'est pas encore arrivé
  // treated     : le dernier convoi est arrivé, l'ordre reste affiché 24 h puis est archivé
  // hidden      : archivé
  const TREATED_KEEP_MS = 24 * 60 * 60 * 1000;
  const ORDER_LATE_MS = 24 * 60 * 60 * 1000;

  function isOrderLate(o, now = Date.now()) {
    return !!o && o.status !== "done" && Number(o.createdAt) > 0 && now - Number(o.createdAt) >= ORDER_LATE_MS;
  }

  function orderLastArrivalAt(o) {
    let max = 0;
    for (const d of (o && o.deliveries) || []) {
      const t = Number(d && d.arrivalAt || 0);
      if (Number.isFinite(t) && t > max) max = t;
    }
    return max;
  }

  function getOrderState(o, now = Date.now()) {
    if (!o) return { state: "hidden" };
    if (o.status !== "done") {
      const lateAt = Number(o.createdAt) > 0 ? Number(o.createdAt) + ORDER_LATE_MS : 0;
      if (lateAt && now >= lateAt) return { state: "late", lateAt, lateMs: now - lateAt };
      return { state: "todo", lateAt };
    }
    const lastArr = orderLastArrivalAt(o);
    if (lastArr > now) return { state: "processing", arrivalAt: lastArr };
    const treatedAt = lastArr || Number(o.doneAt || 0);
    if (!treatedAt) return { state: "hidden" };
    const expiresAt = treatedAt + TREATED_KEEP_MS;
    if (now >= expiresAt) return { state: "hidden" };
    return { state: "treated", treatedAt, expiresAt };
  }

  function convoyOrdersSig(now = Date.now()) {
    return convoyOrders
      .map((o) => `${o && o.id}:${getOrderState(o, now).state}:${o && Array.isArray(o.deliveries) ? o.deliveries.length : 0}:${orderApplesPct(o)}`)
      .join(",");
  }

  // Seuls le donneur (livraison) et le receveur (réception) sont concernés par un ordre.
  function isOrderGiver(o, user) {
    return !!o && samePseudo(o.from, user);
  }

  // Livreurs autorisés à livrer n'importe quel ordre (sauf ceux qu'ils reçoivent eux-mêmes) : DEADKAT, legrotteuh, peps.
  const ORDER_DELIVERY_PROXIES = ["deadkat", "legrotteuh", "peps"];
  function isDeliveryProxy(user) {
    return ORDER_DELIVERY_PROXIES.includes(normalizePseudo(user));
  }
  function canDeliverOrder(o, user) {
    return !!o && (isOrderGiver(o, user) || (isDeliveryProxy(user) && !samePseudo(o.to, user)));
  }

  function isOrderReceiver(o, user) {
    return !!o && samePseudo(o.to, user);
  }

  function getOrdersToDeliver(user) {
    return convoyOrders.filter((o) => o && o.status !== "done" && canDeliverOrder(o, user) && orderRemaining(o) > 0);
  }

  function sortOrdersByTravel(list) {
    const nowTs = Date.now();
    return list.slice().sort((a, b) => {
      const la = isOrderLate(a, nowTs) ? 0 : 1;
      const lb = isOrderLate(b, nowTs) ? 0 : 1;
      if (la !== lb) return la - lb; // les ordres en retard passent en premier
      const ta = Number(a.travelSec) > 0 ? Number(a.travelSec) : Infinity;
      const tb = Number(b.travelSec) > 0 ? Number(b.travelSec) : Infinity;
      if (ta !== tb) return ta < tb ? -1 : 1;
      return Number(a.createdAt || 0) - Number(b.createdAt || 0);
    });
  }

  function clampNonNegativeInt(raw) {
    const n = Math.floor(Number(raw || 0));
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function resourceTokenFromImg(img) {
    const s = `${img.getAttribute("src") || ""} ${img.alt || ""} ${img.title || ""} ${img.className || ""}`.toLowerCase();
    if (/pomme|apple|food|nourri/.test(s)) return "🍎";
    if (/bois|wood|mat[eé]riau/.test(s)) return "🪵";
    return "";
  }

  function readBodyTextWithResourceIcons() {
    const swaps = [];
    try {
      document.body.querySelectorAll("img").forEach((img) => {
        if (!img.parentNode || (img.closest && img.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock"))) return;
        const tok = resourceTokenFromImg(img);
        if (!tok) return;
        const t = document.createTextNode(` ${tok} `);
        img.parentNode.replaceChild(t, img);
        swaps.push([t, img]);
      });
      return document.body.innerText || "";
    } finally {
      swaps.forEach(([t, img]) => {
        if (t.parentNode) t.parentNode.replaceChild(img, t);
      });
    }
  }

  function extractResourceAmounts(lineText, containerEl = null) {
    const text = String(lineText || "");
    let wood = 0;
    let apples = 0;

    const pairRe = /(\d{1,3}(?:[\s\u00a0]\d{3})+|\d+)\s*(🍎|🪵|pommes?\b|nourriture\b|bois\b|mat[ée]riaux?\b)/gi;
    let pm;
    let foundPair = false;
    while ((pm = pairRe.exec(text)) !== null) {
      const n = parseLeadingFrNumber(pm[1]);
      if (n === null) continue;
      foundPair = true;
      if (/🍎|pomme|nourriture/i.test(pm[2])) apples = Math.max(apples, Math.floor(n));
      else wood = Math.max(wood, Math.floor(n));
    }
    if (foundPair) return { wood, apples };

    const woodPatterns = [
      /([\d\s\u00a0.,]+)\s*(?:🪵|bois\b|mat[ée]riaux?\b)/gi,
      /(?:🪵|bois\b|mat[ée]riaux?)\s*[:x×-]?\s*([\d\s\u00a0.,]+)/gi
    ];
    const applePatterns = [
      /([\d\s\u00a0.,]+)\s*(?:🍎|pommes?\b|nourriture\b)/gi,
      /(?:🍎|pommes?\b|nourriture)\s*[:x×-]?\s*([\d\s\u00a0.,]+)/gi
    ];

    for (const re of woodPatterns) {
      let m;
      while ((m = re.exec(text)) !== null) {
        const n = parseLeadingFrNumber(m[1]);
        if (n !== null && n > wood) wood = Math.floor(n);
      }
    }

    for (const re of applePatterns) {
      let m;
      while ((m = re.exec(text)) !== null) {
        const n = parseLeadingFrNumber(m[1]);
        if (n !== null && n > apples) apples = Math.floor(n);
      }
    }

    if (wood === 0 && apples === 0 && containerEl) {
      const imgs = Array.from(containerEl.querySelectorAll("img"));
      for (const img of imgs) {
        const src = String(img.getAttribute("src") || img.alt || "").toLowerCase();
        const nextText = (img.nextSibling && img.nextSibling.textContent) || "";
        const prevText = (img.previousSibling && img.previousSibling.textContent) || "";
        const qty = parseLeadingFrNumber(nextText) ?? parseLeadingFrNumber(prevText);
        if (qty !== null && qty > 0) {
          if (src.includes("bois") || src.includes("wood")) {
            wood += Math.floor(qty);
          } else if (src.includes("pomme") || src.includes("apple") || src.includes("food")) {
            apples += Math.floor(qty);
          }
        }
      }
    }

    if (wood === 0 && apples === 0) {
      const allNums = Array.from(text.matchAll(/\d{1,3}(?:[\s\u00a0]\d{3})+|\d+/g))
        .map((m) => parseLeadingFrNumber(m[0]))
        .filter((n) => n !== null);
      const nums = allNums.filter((n) => n > 0);
      if (allNums.length >= 2) {
        apples = Math.floor(allNums[0]);
        wood = Math.floor(allNums[1]);
      } else if (nums.length === 1) {
        const lower = text.toLowerCase();
        const idxApple = lower.search(/pomme|🍎/);
        const idxWood = lower.search(/bois|🪵/);
        if (idxApple !== -1 && (idxWood === -1 || idxApple < idxWood)) {
          apples = Math.floor(nums[0]);
        } else {
          wood = Math.floor(nums[0]);
        }
      }
    }

    return { wood, apples };
  }

  function queuePendingCommerceFill(payload) {
    if (!payload) return;
    try {
      localStorage.setItem(
        STORAGE_KEYS.pendingCommerceFill,
        JSON.stringify({
          recipient: String(payload.recipient || ""),
          apples: clampNonNegativeInt(payload.apples),
          wood: clampNonNegativeInt(payload.wood),
          expiresAt: Date.now() + 3 * 60 * 1000
        })
      );
    } catch (e) {}
  }

  // Liste (et non plus une seule entrée) : si on prépare plusieurs livraisons avant que la précédente soit
  // détectée sur la page Commerce, un localStorage.setItem UNIQUE écrasait l'entrée précédente, qui ne pouvait
  // alors plus jamais être rattachée au bon ordre — c'est ce qui laissait certains ordres « en cours » à tort.
  function readPendingConvoyMatches() {
    try {
      const raw = JSON.parse(localStorage.getItem(STORAGE_KEYS.pendingConvoyMatch) || "[]");
      const now = Date.now();
      return (Array.isArray(raw) ? raw : []).filter((it) => it && Number(it.expiresAt || 0) > now);
    } catch (e) {
      return [];
    }
  }

  function writePendingConvoyMatches(list) {
    try {
      localStorage.setItem(STORAGE_KEYS.pendingConvoyMatch, JSON.stringify(list.slice(-20)));
    } catch (e) {}
  }

  function queuePendingConvoyMatch(payload) {
    if (!payload || !payload.orderId) return;
    const list = readPendingConvoyMatches();
    list.push({
      orderId: String(payload.orderId),
      recipient: String(payload.recipient || ""),
      wood: clampNonNegativeInt(payload.wood),
      apples: clampNonNegativeInt(payload.apples),
      createdAt: Date.now(),
      expiresAt: Date.now() + 10 * 60 * 1000
    });
    writePendingConvoyMatches(list);
  }

  function consumePendingConvoyMatch(recipientNorm) {
    const list = readPendingConvoyMatches();
    if (!list.length) return null;
    // La plus ancienne entrée encore valide pour ce destinataire : on respecte l'ordre de préparation.
    const idx = list.findIndex((it) => !recipientNorm || normalizePseudo(it.recipient) === recipientNorm);
    if (idx < 0) {
      writePendingConvoyMatches(list);
      return null;
    }
    const item = list[idx];
    list.splice(idx, 1);
    writePendingConvoyMatches(list);
    return item;
  }

  function fillCommerceFormFields({ recipient, apples, wood }) {
    if (!IS_COMMERCE) return { filledCount: 0, totalVisibleFields: 0 };

    const isVisibleField = (el) => {
      if (!el || (el.closest && (el.closest(".fmz-inline, #fmz-gb-root") || el.closest("#fmz-gb-left-dock")))) return false;
      const type = String(el.type || "").toLowerCase();
      if (["hidden", "submit", "button", "checkbox", "radio", "reset", "file", "image"].includes(type)) {
        return false;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0 && rect.height > 0;
    };

    const dispatchChange = (el) => {
      if (!el) return;
      ["keydown", "keypress", "input", "keyup", "change"].forEach((t) => {
        try {
          el.dispatchEvent(new Event(t, { bubbles: true }));
        } catch (e) {}
      });
    };

    // Saisie caractère par caractère (clavier + évènements « input ») : certains champs avec
    // autocomplétion ignorent ou effacent une valeur posée d'un coup.
    const typeInto = (el, strVal) => {
      const proto = HTMLInputElement.prototype;
      const desc = Object.getOwnPropertyDescriptor(proto, "value");
      const setVal = (v) => { if (desc && desc.set) desc.set.call(el, v); else el.value = v; };
      const key = (type, ch) => {
        try { el.dispatchEvent(new KeyboardEvent(type, { key: ch, bubbles: true, cancelable: true })); } catch (e) {}
      };
      setVal("");
      el.dispatchEvent(new Event("input", { bubbles: true }));
      let acc = "";
      for (const ch of strVal) {
        acc += ch;
        key("keydown", ch);
        key("keypress", ch);
        setVal(acc);
        try {
          el.dispatchEvent(new InputEvent("input", { data: ch, inputType: "insertText", bubbles: true }));
        } catch (e) {
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
        key("keyup", ch);
      }
      el.dispatchEvent(new Event("change", { bubbles: true }));
      return String(el.value) === strVal;
    };

    // Vraie saisie du navigateur : les évènements générés sont « de confiance », donc acceptés par les
    // autocomplétions qui ignorent ou effacent les évènements simulés
    const execInsertText = (el, strVal) => {
      if (typeof document.execCommand !== "function") return false;
      try { el.focus({ preventScroll: true }); } catch (e) { try { el.focus(); } catch (e2) {} }
      try { el.select(); } catch (e) {}
      let ok = false;
      try { ok = document.execCommand("insertText", false, strVal); } catch (e) {}
      return !!ok && String(el.value) === strVal;
    };

    const writeField = (el, val, typed = false) => {
      if (!el || val === undefined || val === null || val === "") return false;
      const strVal = String(val);
      if (typed && el.tagName !== "SELECT" && el.tagName !== "TEXTAREA") {
        if (String(el.value) === strVal) return true;
        try { if (execInsertText(el, strVal)) return true; } catch (e) {}
        try { if (typeInto(el, strVal)) return true; } catch (e) {}
        // sinon : valeur posée d'un coup (suite de la fonction)
      }
      if (el.tagName === "SELECT") {
        const target = strVal.trim().toLowerCase();
        const opt = Array.from(el.options).find(
          (o) =>
            String(o.value || "").trim().toLowerCase() === target ||
            String(o.textContent || "").trim().toLowerCase().includes(target)
        );
        if (opt) {
          el.value = opt.value;
          dispatchChange(el);
          return true;
        }
        return false;
      }
      try {
        const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, "value");
        if (setter && setter.set) setter.set.call(el, strVal);
        else el.value = strVal;
      } catch (e) {
        el.value = strVal;
      }
      dispatchChange(el);
      return String(el.value) === strVal;
    };

    const fields = Array.from(document.querySelectorAll("input, select")).filter(isVisibleField);

    const ctxOf = (el) => {
      const attrs = `${el.name || ""} ${el.id || ""} ${el.placeholder || ""} ${el.title || ""} ${el.getAttribute("aria-label") || ""}`.toLowerCase();
      let near = "";
      try {
        if (el.labels && el.labels.length) near += " " + Array.from(el.labels).map((l) => l.textContent).join(" ");
      } catch (e) {}
      const cell = el.closest && el.closest("td, th, li, p");
      const prevCell = cell && cell.previousElementSibling;
      if (prevCell) near += " " + prevCell.textContent;
      let p = el.previousSibling;
      for (let n = 0; p && n < 3; n++, p = p.previousSibling) near += " " + (p.textContent || "");
      return { attrs, text: near.toLowerCase().slice(0, 200) };
    };
    const RE_RECIPIENT = /destinataire|dest\b|pseudo|joueur|cible|recipient/;
    const RE_APPLES = /pomme|nourri|food|apple/;
    const RE_WOOD = /bois|mat[eé]riau|wood/;
    const ctxs = new Map(fields.map((f) => [f, ctxOf(f)]));
    const findField = (re, exclude) => {
      const cand = fields.filter((f) => !exclude.includes(f));
      return (
        cand.find((f) => re.test(ctxs.get(f).attrs)) ||
        cand.find((f) => re.test(ctxs.get(f).text)) ||
        null
      );
    };
    let applesEl = findField(RE_APPLES, []);
    let woodEl = findField(RE_WOOD, [applesEl]);
    // Libellé de la ligne du tableau : plus fiable que les attributs du champ (accepté seulement s'il n'y a qu'un champ concerné)
    const byRowLabel = (re) => {
      const m = fields.filter((f) => {
        const r = f.closest("tr");
        return r && re.test(foldName(r.textContent));
      });
      return m.length === 1 ? m[0] : null;
    };
    let recipientEl = byRowLabel(/destinataire/);
    if (!recipientEl || recipientEl === applesEl || recipientEl === woodEl) {
      recipientEl = findField(RE_RECIPIENT, [applesEl, woodEl]);
    }
    if (!recipientEl) {
      recipientEl =
        fields.find((f) => f !== applesEl && f !== woodEl && f.tagName !== "SELECT" && /^(text|search|)$/.test(String(f.type || "").toLowerCase())) ||
        fields[1] ||
        null;
    }
    if (!applesEl) applesEl = fields[2] || null;
    if (!woodEl) woodEl = fields[3] || null;

    let filledCount = 0;
    if (recipient && writeField(recipientEl, recipient, true)) filledCount++;
    if (Number(apples) > 0 && writeField(applesEl, Math.floor(Number(apples)))) filledCount++;
    if (Number(wood) > 0 && writeField(woodEl, Math.floor(Number(wood)))) filledCount++;

    try {
      console.info("[FMZ] remplissage commerce", {
        recipient: recipientEl && { name: recipientEl.name, id: recipientEl.id, placeholder: recipientEl.placeholder, value: recipientEl.value },
        apples: applesEl && { name: applesEl.name, id: applesEl.id },
        wood: woodEl && { name: woodEl.name, id: woodEl.id }
      });
    } catch (e) {}

    return {
      filledCount,
      totalVisibleFields: fields.length,
      recipientEl,
      recipientOk: !!(recipientEl && String(recipientEl.value || "").trim())
    };
  }

  // Pose le pseudo directement (sans évènement « change », que l'autocomplétion du site peut interpréter comme une saisie invalide)
  function forceSetCommerceRecipient(el, name) {
    if (!el || !el.isConnected) return;
    try {
      const desc = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value");
      if (desc && desc.set) desc.set.call(el, String(name));
      else el.value = String(name);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    } catch (e) {}
  }

  // Menu d'autocomplétion ouvert sous le champ : clique la suggestion qui correspond au pseudo, comme le ferait le joueur
  function pickRecipientSuggestion(inputEl, name) {
    if (!inputEl || !name) return false;
    const want = foldName(name);
    const ir = inputEl.getBoundingClientRect();
    let best = null;
    document.querySelectorAll("li, div, span, td, p, a").forEach((el) => {
      if (el === inputEl || el.contains(inputEl)) return;
      if (el.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #fmz-gb-guide")) return;
      if (el.children.length > 3 || foldName(el.textContent) !== want) return;
      const r = el.getBoundingClientRect();
      if (!(r.width > 0 && r.height > 0)) return;
      if (r.top < ir.bottom - 4 || r.top > ir.bottom + 450) return;
      if (r.right < ir.left || r.left > ir.right) return;
      // Un menu déroulant est positionné en absolu/fixe ; le texte normal de la page (ex. « Convois en cours ») ne l'est pas
      let floating = false;
      for (let n = el; n && n !== document.body; n = n.parentElement) {
        const pos = getComputedStyle(n).position;
        if (pos === "absolute" || pos === "fixed") { floating = true; break; }
      }
      if (!floating) return;
      const link = el.closest("a[href]");
      if (link && !/^(#|javascript:)/i.test(link.getAttribute("href") || "")) return;
      const area = r.width * r.height;
      if (!best || area < best.area) best = { el, area };
    });
    if (!best) return false;
    const opts = { bubbles: true, cancelable: true, view: window };
    ["pointerdown", "mousedown", "pointerup", "mouseup", "click"].forEach((t) => {
      try {
        best.el.dispatchEvent(t.startsWith("pointer") ? new PointerEvent(t, opts) : new MouseEvent(t, opts));
      } catch (e) {}
    });
    return true;
  }

  // Vérifie quelques instants après la saisie : le site peut avoir vidé le champ ou laissé son menu ouvert
  function ensureCommerceRecipient(el, name) {
    if (!el || !el.isConnected || !name) return;
    const want = foldName(name);
    // Menu ouvert : on valide la suggestion (renseigne aussi d'éventuels champs cachés du site)
    const picked = pickRecipientSuggestion(el, name);
    setTimeout(() => {
      if (!el.isConnected) return;
      if (foldName(el.value) !== want && !String(el.value || "").trim()) forceSetCommerceRecipient(el, name);
    }, picked ? 300 : 0);
  }

  // Remplit, puis revérifie plusieurs fois (le site peut vider le champ après coup) ; à défaut, indique le pseudo à saisir
  function fillCommerceWithRetries(data) {
    const delays = [0, 250, 800, 1600, 3000, 5000];
    let lastRes = null;
    delays.forEach((ms, i) => {
      setTimeout(() => {
        const res = fillCommerceFormFields(data);
        if (res) lastRes = res;
        if (data.recipient && res && res.recipientEl) {
          const el = res.recipientEl;
          setTimeout(() => ensureCommerceRecipient(el, data.recipient), 450);
        }
        if (i === 0 && res && res.filledCount > 0) {
          lastCommerceMessage = `✓ Champs pré-remplis pour ${data.recipient || "destinataire"} (🪵 ${formatNumber(data.wood)} · 🍎 ${formatNumber(data.apples)}).`;
          showImportedToast(`Formulaire pré-rempli (${data.recipient || "destinataire"})`);
          renderGlobalBubble();
        }
      }, ms);
    });

    // Contrôle final, après le dernier essai et sa vérification
    setTimeout(() => {
      if (!data.recipient) return;
      const rel = lastRes && lastRes.recipientEl;
      if (rel && String(rel.value || "").trim()) return;
      const diag = rel
        ? `champ détecté : name="${rel.name || ""}" id="${rel.id || ""}" placeholder="${rel.placeholder || ""}" type="${rel.type || rel.tagName}"`
        : `aucun champ destinataire trouvé (${(lastRes && lastRes.totalVisibleFields) || 0} champs visibles)`;
      lastCommerceMessage = `⚠️ Destinataire non rempli (${diag}). Saisis « ${data.recipient} » (copié dans le presse-papiers).`;
      showImportedToast(`Saisis le destinataire : ${data.recipient}`);
      try { navigator.clipboard.writeText(String(data.recipient)); } catch (e) {}
      renderGlobalBubble();
    }, delays[delays.length - 1] + 1000);
  }

  function consumePendingCommerceFillIfNeeded() {
    if (!IS_COMMERCE) return;
    let raw = "";
    try {
      raw = localStorage.getItem(STORAGE_KEYS.pendingCommerceFill) || "";
    } catch (e) {}
    if (!raw) return;

    let data = null;
    try {
      data = JSON.parse(raw);
    } catch (e) {}

    try {
      localStorage.removeItem(STORAGE_KEYS.pendingCommerceFill);
    } catch (e) {}

    if (!data || Number(data.expiresAt || 0) < Date.now()) return;

    fillCommerceWithRetries(data);
  }

  // Mémoire (durée de vie de la page) du premier instant où une ligne de convoi a été lue avec CE temps restant.
  // Si la page n'actualise pas son compte à rebours (onglet en arrière-plan, texte figé), relire la même ligne
  // plus tard ne doit pas repousser l'arrivée : arrivée = première lecture + temps restant lu.
  const convoyLineFirstSeen = new Map();

  function anchoredConvoyReadTime(lineKey, remSec, now) {
    // Les lectures qui n'ont pas été revues depuis 10 min (compte à rebours qui bouge à chaque lecture) sont oubliées
    if (convoyLineFirstSeen.size > 50) {
      for (const [k, v] of convoyLineFirstSeen) {
        if (now - v.last > 10 * 60 * 1000) convoyLineFirstSeen.delete(k);
      }
    }
    let e = convoyLineFirstSeen.get(lineKey);
    if (!e || now - e.first > remSec * 1000) {
      e = { first: now, last: now };
      convoyLineFirstSeen.set(lineKey, e);
    }
    e.last = now;
    return e.first;
  }

  function extractOngoingConvoysFromCommercePage() {
    if (!IS_COMMERCE || !document.body) return [];
    const now = Date.now();
    const senderName = getDevUser();
    const existingArrivals = readCleanTimedArray(STORAGE_KEYS.movements, now)
      .filter((m) => m && m.type === "convoy")
      .map((m) => m.arrivalAt);

    const fullText = readBodyTextWithResourceIcons();
    const lines = fullText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const parsed = [];
    const seenKeys = new Set();

    for (let i = 0; i < lines.length; i++) {
      let line = lines[i].replace(/^-+\s*/, "");
      if (!/(?:vous\s+allez\s+livrer|vous\s+allez\s+recevoir|convoi\s+vers|livraison\s+(?:vers|à|a))/i.test(line)) continue;

      if (!/\bdans\s+/i.test(line) && i + 1 < lines.length && /\bdans\s+/i.test(lines[i + 1])) {
        line = `${line} ${lines[i + 1].trim()}`;
      }

      const remSec = parseRemainingSeconds(line);
      if (remSec === null || remSec <= 0) continue;

      const isIncoming = /vous\s+allez\s+recevoir/i.test(line);
      const m = line.match(
        /(?:vous\s+allez\s+(?:livrer|recevoir)|livraison)\s+(.+?)\s+(?:à|a|vers|de|par)\s+([^\s]+(?:\s+[^\s]+)*?)\s+dans\s+/i
      );
      if (!m) continue;

      const resPart = m[1];
      const peerRaw = playerDisplayName(m[2].trim());
      const peerNorm = normalizePseudo(peerRaw);
      if (!peerNorm) continue;

      const fromName = isIncoming ? peerRaw : senderName;
      const toName = isIncoming ? senderName : peerRaw;
      const fromNorm = normalizePseudo(fromName);
      const toNorm = normalizePseudo(toName);

      const { wood, apples } = extractResourceAmounts(resPart);
      if (apples <= 0 && wood <= 0) continue;

      const readAt = anchoredConvoyReadTime(`${fromNorm}|${toNorm}|${wood}|${apples}|${remSec}`, remSec, now);
      const arrivalAt = computeArrivalTimestamp(remSec, readAt, existingArrivals);
      const minuteBucket = Math.round(arrivalAt / 60000);
      const dedupeKey = `${fromNorm}|${toNorm}|${wood}|${apples}|${minuteBucket}`;
      if (seenKeys.has(dedupeKey)) continue;
      seenKeys.add(dedupeKey);

      const id = `cv_${fromNorm}_${toNorm}_${apples}_${wood}_${minuteBucket}`;

      parsed.push({
        id,
        type: "convoy",
        from: findPlayerByPseudo(fromName) || { name: fromName, x: 0, y: 0, va: 0 },
        to: findPlayerByPseudo(toName) || { name: toName, x: 0, y: 0, va: 0 },
        duration: remSec,
        startAt: readAt,
        arrivalAt,
        wood,
        apples,
        createdBy: fromName
      });
    }

    return parsed;
  }

  function reconcileCommerceConvoys() {
    if (!IS_COMMERCE) return;
    const now = Date.now();
    const senderName = getDevUser();
    const detected = extractOngoingConvoysFromCommercePage();
    if (!detected.length) {
      lastCommerceSnapshotKey = "";
      return;
    }

    const movements = readCleanTimedArray(STORAGE_KEYS.movements, now);
    const dedupedMovements = movements.slice();
    const newlyDetected = [];

    for (const cv of detected) {
      const idx = dedupedMovements.findIndex((m) => isSameConvoy(m, cv));
      if (idx >= 0) {
        const prevSame = dedupedMovements[idx];
        cv.id = prevSame.id;
        cv.arrivalAt = prevSame.arrivalAt;
        cv.orderId = prevSame.orderId || "";
        dedupedMovements[idx] = { ...prevSame, ...cv };
      } else {
        // Ouvrières parties avec le convoi : enregistrées AVANT l'écriture, sinon la liste locale ne les garde pas
        if (samePseudo((cv.from && cv.from.name) || cv.createdBy || senderName, senderName)) {
          const needNow = convoyWorkersNeeded(cv.wood, cv.apples);
          if (needNow > 0) cv.ants = needNow;
        }
        dedupedMovements.push(cv);
        newlyDetected.push(cv);
      }
    }

    writeJsonArray(STORAGE_KEYS.movements, dedupedMovements);

    let ordersChanged = false;
    for (const cv of newlyDetected) {
      const fromName = (cv.from && cv.from.name) || cv.createdBy || senderName;
      const fromNorm = normalizePseudo(fromName);
      const destName = (cv.to && cv.to.name) || "";
      const destNorm = normalizePseudo(destName);
      const pendingMatch = consumePendingConvoyMatch(destNorm);
      if (samePseudo(fromName, senderName)) {
        const need = convoyWorkersNeeded(cv.wood, cv.apples);
        if (need > 0) { cv.ants = need; registerConvoyAway(cv, now); }
      }

      // Un convoi n'est imputé que sur un ordre dont le joueur connecté est le DONNEUR
      // et dont le destinataire est bien celui du convoi.
      let matchingOrder = null;
      if (samePseudo(fromName, senderName) && (cv.wood > 0 || cv.apples > 0)) {
        const candidates = convoyOrders
          .filter((o) => o && o.status !== "done" && canDeliverOrder(o, fromName) && normalizePseudo(o.to) === destNorm && orderRemaining(o) > 0);
        if (pendingMatch && pendingMatch.orderId) {
          matchingOrder = candidates.find((o) => String(o.id) === String(pendingMatch.orderId)) || null;
        }
        if (!matchingOrder) {
          matchingOrder = sortOrdersByTravel(candidates)[0] || null;
        }
      }

      if (matchingOrder) {
        cv.orderId = matchingOrder.id;
        const delivery = {
          by: fromName,
          loggedBy: senderName,
          wood: cv.wood,
          apples: cv.apples,
          at: now,
          arrivalAt: cv.arrivalAt,
          movementId: cv.id,
          ...(Number(cv.ants) > 0 ? { ants: Math.floor(Number(cv.ants)) } : {})
        };
        const dupDelivery = matchingOrder.deliveries.some(
          (d) =>
            d &&
            (String(d.movementId || "") === String(delivery.movementId || "") ||
              (normalizePseudo(d.by) === normalizePseudo(delivery.by) &&
                Number(d.wood || 0) === Number(delivery.wood || 0) &&
                Number(d.apples || 0) === Number(delivery.apples || 0) &&
                Math.abs(Number(d.arrivalAt || 0) - Number(delivery.arrivalAt || 0)) <= 180000))
        );
        if (!dupDelivery) {
          matchingOrder.deliveries.push(delivery);
          if (orderRemaining(matchingOrder) <= 0) {
            matchingOrder.status = "done";
            matchingOrder.doneAt = orderLastArrivalAt(matchingOrder) || now;
          }
          delete convoyDrafts[matchingOrder.id];
          ordersChanged = true;
          queueOrderOp({ kind: "orders", action: "deliver", id: matchingOrder.id, delivery });
        }
      }

      const alreadyLogged = convoyLog.some(
        (item) =>
          normalizePseudo(item.from) === fromNorm &&
          normalizePseudo(item.to) === destNorm &&
          Number(item.wood || 0) === Number(cv.wood || 0) &&
          Number(item.apples || 0) === Number(cv.apples || 0) &&
          Math.abs(Number(item.arrivalAt || 0) - Number(cv.arrivalAt || 0)) <= 180000
      );
      if (!alreadyLogged) {
        convoyLog.push({
          from: fromName,
          to: destName || "Destinataire",
          wood: cv.wood,
          apples: cv.apples,
          orderId: cv.orderId || "",
          arrivalAt: cv.arrivalAt
        });
      }
      syncWithWorker({ kind: "movements", action: "create", movement: cv }, `convoy_${cv.id}`);
    }

    if (newlyDetected.length > 0) {
      saveConvoyLog();
      if (ordersChanged) saveConvoyOrdersLocal();
      lastCommerceMessage = `✓ ${newlyDetected.length} convoi(s) importé(s) depuis la page Commerce.`;
    }

    const snapshotKey = detected.map((c) => convoyDedupeKey(c)).sort().join("||");
    if (newlyDetected.length > 0 || snapshotKey !== lastCommerceSnapshotKey) {
      lastCommerceSnapshotKey = snapshotKey;
    }
  }


  // ---------- Forum : lecture des messages ----------
  const FORUM_DATE_RE = /^\d{1,2}\s+[a-zéèêûôîàç]+\.?\s+à\s+\d{1,2}h\d{2}$/i;
  const FORUM_STOP_RE = /^(?:répondre|général|convois|flood)\b/i;

  function forumTopicId() {
    try {
      return new URLSearchParams(window.location.search).get("jt") || "";
    } catch (e) {
      return "";
    }
  }

  function forumHash(str) {
    let h = 5381;
    for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) >>> 0;
    return h.toString(36);
  }

  function extractForumMessages(textOverride) {
    const text = typeof textOverride === "string" ? textOverride : ((document.body && document.body.innerText) || "");
    const lines = text.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const messages = [];
    let cur = null;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (FORUM_DATE_RE.test(line) && i > 0) {
        if (cur) messages.push(cur);
        cur = { author: lines[i - 1], date: line, body: [] };
        continue;
      }
      if (!cur) continue;
      if (FORUM_STOP_RE.test(line)) {
        messages.push(cur);
        cur = null;
        continue;
      }
      cur.body.push(line);
    }
    if (cur) messages.push(cur);
    return messages.map((m) => ({
      ...m,
      body: m.body.filter((l) => !/convoi\s+envoy/i.test(l)).join("\n"),
      reports: m.body.filter((l) => /convoi\s+envoy/i.test(l))
    }));
  }

  // ---------- Forum : attaques postées par les joueurs (copiées depuis leur page Armée) ----------
  // Le temps restant (« dans 8h 33m 4s ») est relatif à l'heure du message : arrivée = heure du post + durée.
  // Les heures du jeu sont en heure de Paris, quel que soit le fuseau de l'appareil.
  function parisParts(ts) {
    try {
      const f = new Intl.DateTimeFormat("en-GB", {
        timeZone: "Europe/Paris", hourCycle: "h23",
        year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit"
      });
      const p = {};
      f.formatToParts(new Date(ts)).forEach((x) => { p[x.type] = x.value; });
      return { y: +p.year, mo: +p.month - 1, d: +p.day, h: +p.hour % 24, mi: +p.minute, s: +p.second };
    } catch (e) {
      const d = new Date(ts);
      return { y: d.getFullYear(), mo: d.getMonth(), d: d.getDate(), h: d.getHours(), mi: d.getMinutes(), s: d.getSeconds() };
    }
  }

  function parisOffsetMs(ts) {
    const p = parisParts(ts);
    return Date.UTC(p.y, p.mo, p.d, p.h, p.mi, p.s) - Math.floor(ts / 1000) * 1000;
  }

  function parisWallToTs(y, mo, d, h, mi) {
    const guess = Date.UTC(y, mo, d, h, mi, 0);
    let ts = guess - parisOffsetMs(guess);
    ts = guess - parisOffsetMs(ts);
    return ts;
  }

  const FORUM_MONTHS = ["jan", "fev", "mar", "avr", "mai", "juin", "juil", "aou", "sep", "oct", "nov", "dec"];

  // « 30 nov. à 07h47 » -> timestamp (année déduite : jamais dans le futur)
  function parseForumPostDate(label, now = Date.now()) {
    const m = String(label || "").trim().match(/^(\d{1,2})\s+([a-zéèêûôîàç]+)\.?\s+à\s+(\d{1,2})h(\d{2})$/i);
    if (!m) return 0;
    const word = m[2].normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    const mo = FORUM_MONTHS.findIndex((k) => word.startsWith(k));
    if (mo < 0) return 0;
    const y = parisParts(now).y;
    let ts = parisWallToTs(y, mo, +m[1], +m[3], +m[4]);
    if (ts > now + 36 * 3600 * 1000) ts = parisWallToTs(y - 1, mo, +m[1], +m[3], +m[4]);
    return ts;
  }

  // Lignes « Vous allez attaquer X (Terrain de chasse) dans 8h 33m 4s / Troupes… / Arrivée à 22h59 » d'un message
  function parseForumAttacksFromBody(body, postAt, now = Date.now()) {
    const lines = String(body || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const blocks = [];
    let cur = null;
    for (const line of lines) {
      if (/^-*\s*vous\s+allez\s+attaquer\s+/i.test(line)) {
        if (cur) blocks.push(cur);
        cur = [line.replace(/^-+\s*/, "")];
      } else if (cur) {
        if (/^(?:troupes(?:\s+en\s+attaques?)?\s*:|arriv[ée]e?\s+(?:demain\s+)?à\s+)/i.test(line)) cur.push(line);
        else if (/^-*\s*vous\s+(?:chassez|convoquez)/i.test(line)) { blocks.push(cur); cur = null; }
      }
    }
    if (cur) blocks.push(cur);

    const out = [];
    for (const blk of blocks) {
      const head = blk[0].replace(/\s*-\s*(?:annuler|retour)\b.*$/i, "").trim();
      const tm = head.match(/vous\s+allez\s+attaquer\s+(.+?)\s+dans\s+(.+)$/i);
      if (!tm) continue;
      const rawTargetFull = tm[1].trim();
      const kindMatch = rawTargetFull.match(/\((Terrain de chasse|Fourmilière|Fourmiliere|Dôme|Dome)\)\s*$/i);
      const targetKind = kindMatch ? kindMatch[1] : "";
      const targetRaw = playerDisplayName(kindMatch ? rawTargetFull.slice(0, kindMatch.index).trim() : rawTargetFull);
      if (!normalizePseudo(targetRaw)) continue;

      // « 8H 33 » (minutes sans unité, texte tronqué) -> « 8H 33m »
      const durTxt = tm[2].trim().replace(/(\d+\s*(?:heures?|h))\s+(\d+)\s*$/i, "$1 $2m");
      const remSec = parseRemainingSeconds("dans " + durTxt);
      if (remSec === null || remSec <= 0) continue;
      let arrivalAt = postAt + remSec * 1000;

      // « Arrivée à 22h59 » (heure de Paris, à la minute) : sert de contrôle si l'heure du post ne colle pas
      const arrivalLine = blk.find((l) => /arriv[ée]e?\s+(?:demain\s+)?à\s+/i.test(l)) || "";
      const lm = arrivalLine.match(/arriv[ée]e?\s+(?:demain\s+)?à\s+(\d{1,2})h(\d{2})/i);
      if (lm) {
        const p = parisParts(arrivalAt);
        let best = null;
        for (const dd of [-1, 0, 1]) {
          const ts = parisWallToTs(p.y, p.mo, p.d + dd, +lm[1], +lm[2]);
          if (best === null || Math.abs(ts - arrivalAt) < Math.abs(best - arrivalAt)) best = ts;
        }
        if (best !== null && Math.abs(best - arrivalAt) > 90000) arrivalAt = best;
      }
      if (arrivalAt <= now) continue;

      const troops = parseTroopsList(blk.find((l) => /troupes(?:\s+en\s+attaques?)?\s*:/i.test(l)) || "");
      const ants = troops.reduce((s, t) => s + (Number(t.quantity) || 0), 0);
      const ap = parisParts(arrivalAt);
      const pad = (n) => String(n).padStart(2, "0");
      out.push({
        target: targetRaw,
        targetPseudo: normalizePseudo(targetRaw),
        targetKind,
        troops,
        ants,
        arrivalAt,
        arrivalLabel: `à ${pad(ap.h)}h${pad(ap.mi)}`,
        startAt: postAt
      });
    }
    return out;
  }

  function sameAttackKey(a, b) {
    return normalizePseudo(a.attacker) === normalizePseudo(b.attacker) &&
      normalizePseudo(a.target || a.targetPseudo) === normalizePseudo(b.target || b.targetPseudo) &&
      Math.abs(Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0)) <= 180000;
  }

  // Une attaque lue sur le forum disparaît dès que la même attaque arrive depuis le script de l'attaquant
  function dedupeForumAttacks(list) {
    const real = list.filter((a) => a && a.source !== "forum");
    return list.filter((a) => a && (a.source !== "forum" || !real.some((r) => sameAttackKey(r, a))));
  }

  // Chasses : texte du jeu (« Vos chasseuses vont conquérir 125 000 cm² dans 3h 20m ») ou formulaire
  // (« Chasse : 125 000 cm² » + « Arrivée : 22h59 »). Seuls le TDC et l'heure d'arrivée comptent.
  function parseForumHuntsFromBody(body, postAt, now = Date.now()) {
    const lines = String(body || "").split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const isStart = (l) => /^-*\s*(?:vos\s+chasseuses?\s+vont\s+conqu[eé]rir\b|chasse\s*:?\s*\d|chasses?\s+pr[eê]tes?\s+[àa]\s+lancer\b|vous\s+allez\s+attaquer\b)/i.test(l);
    const pad = (n) => String(n).padStart(2, "0");
    const out = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i].replace(/^-+\s*/, "");

      // « Chasses prêtes à lancer : 13 x 5 438 cm² = 70 694 cm² » / « Durée des chasses : 6h » / « Arrivée : 02/12/2026 »
      // Pas d'heure d'arrivée exacte : on l'estime = heure du post + durée des chasses (approximative).
      const rd = line.match(/^chasses?\s+pr[eê]tes?\s+[àa]\s+lancer\s*:?\s*(.*)$/i);
      if (rd) {
        let area = 0;
        const tot = rd[1].match(/=\s*(\d[\d\s\u00a0\u202f.]*\d|\d)\s*(?:cm(?:²|2)|tdc)?/i);
        if (tot) area = parseFrInt(tot[1]) || 0;
        if (!area) {
          const mul = rd[1].match(/(\d+)\s*[x×]\s*(\d[\d\s\u00a0\u202f.]*\d|\d)/i);
          if (mul) area = (Number(mul[1]) || 0) * (parseFrInt(mul[2]) || 0);
        }
        if (area <= 0) continue;
        let ctx2 = "";
        for (let j = i + 1; j < lines.length && j <= i + 4 && !isStart(lines[j]); j++) ctx2 += "\n" + lines[j];
        const dm = ctx2.match(/dur[ée]e(?:\s+des\s+chasses?)?\s*:?\s*([^\n]+)/i);
        const sec = dm ? parseRemainingSeconds("dans " + dm[1].trim().replace(/(\d+\s*(?:heures?|h))\s*(\d+)\s*$/i, "$1 $2m")) : null;
        if (!sec || sec <= 0) continue;
        let arrivalAt = postAt + sec * 1000;
        const dt = ctx2.match(/arriv[ée]e?\s*:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})/i);
        if (dt) {
          const cur = parisParts(arrivalAt);
          if (cur.y !== +dt[3] || cur.mo !== +dt[2] - 1 || cur.d !== +dt[1]) {
            const ts = parisWallToTs(+dt[3], +dt[2] - 1, +dt[1], cur.h, cur.mi); // jour indiqué, heure estimée
            if (ts !== null && Math.abs(ts - arrivalAt) <= 36 * 3600 * 1000) arrivalAt = ts;
          }
        }
        if (arrivalAt <= now) continue;
        const ap2 = parisParts(arrivalAt);
        out.push({ area, arrivalAt, arrivalLabel: `≈ à ${pad(ap2.h)}h${pad(ap2.mi)}`, startAt: postAt });
        continue;
      }

      let m = line.match(/^vos\s+chasseuses?\s+vont\s+conqu[eé]rir\s+(\d[\d\s\u00a0\u202f.]*\d|\d)\s*cm(?:²|2)(.*)$/i);
      if (!m) m = line.match(/^chasse\s*:?\s*(\d[\d\s\u00a0\u202f.]*\d|\d)\s*(?:cm(?:²|2)|tdc)?(.*)$/i);
      if (!m) continue;
      const area = parseFrInt(m[1]) || 0;
      if (area <= 0) continue;

      let ctx = m[2] || "";
      for (let j = i + 1; j < lines.length && j <= i + 3 && !isStart(lines[j]); j++) ctx += " " + lines[j];

      let arrivalAt = 0;
      const rel = ctx.match(/\bdans\s+(.+?)(?=\s*-\s*(?:annuler|retour)\b|\s+arriv|$)/i);
      if (rel) {
        const durTxt = rel[1].trim().replace(/(\d+\s*(?:heures?|h))\s*(\d+)\s*$/i, "$1 $2m");
        const sec = parseRemainingSeconds("dans " + durTxt);
        if (sec !== null && sec > 0) arrivalAt = postAt + sec * 1000;
      }
      const lm = ctx.match(/arriv[ée]e?\s*:?\s*(demain\s+)?(?:à\s*)?(\d{1,2})\s*h\s*(\d{2})/i);
      if (lm) {
        const p = parisParts(postAt);
        const tomorrow = !!lm[1];
        let ts = parisWallToTs(p.y, p.mo, p.d + (tomorrow ? 1 : 0), +lm[2], +lm[3]);
        if (!tomorrow && ts <= postAt) ts = parisWallToTs(p.y, p.mo, p.d + 1, +lm[2], +lm[3]);
        if (!arrivalAt || Math.abs(ts - arrivalAt) > 90000) arrivalAt = ts; // l'heure d'arrivée affichée par le jeu fait foi
      }
      if (!arrivalAt || arrivalAt <= now) continue;
      const ap = parisParts(arrivalAt);
      out.push({ area, arrivalAt, arrivalLabel: `à ${pad(ap.h)}h${pad(ap.mi)}`, startAt: postAt });
    }
    return out;
  }

  function sameHuntKey(a, b) {
    return normalizePseudo(a.player) === normalizePseudo(b.player) &&
      Math.abs(Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0)) <= 180000;
  }

  // Heure affichée dans le libellé d'arrivée (« demain à 02h33 », « ≈ à 02h33 ») → minutes dans la journée, ou null
  function huntLabelClock(h) {
    const m = String((h && h.arrivalLabel) || "").match(/(\d{1,2})\s*h\s*(\d{2})/i);
    return m ? Number(m[1]) * 60 + Number(m[2]) : null;
  }

  // Le libellé d'arrivée (« demain à 02h33 ») est-il cohérent avec l'heure d'arrivée calculée (heure de Paris) ?
  function huntLabelConsistent(h) {
    const c = huntLabelClock(h);
    if (c === null) return true;
    try {
      const p = parisParts(Number(h.arrivalAt || 0));
      const d = Math.abs((p.h * 60 + p.mi) - c);
      return Math.min(d, 1440 - d) <= 2;
    } catch (e) { return true; }
  }

  // Même chasse vue plusieurs fois (forum, joueur, copies renvoyées par le Worker qui n'indique plus la source) :
  // même joueur et même TDC, et soit la même heure d'arrivée (à 3 min près), soit le même horaire affiché dans
  // le libellé (le décompte calculé peut dériver de plusieurs heures).
  function isSameHuntAcrossSources(a, b) {
    if (normalizePseudo(a.player) !== normalizePseudo(b.player)) return false;
    const dt = Math.abs(Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0));
    const areaA = Number(a.area || 0), areaB = Number(b.area || 0);
    const areaOk = !areaA || !areaB || areaA === areaB;
    if (dt <= 180000) return areaOk || a.source === "forum" || b.source === "forum";
    if (!areaA || areaA !== areaB) return false;
    const ca = huntLabelClock(a), cb = huntLabelClock(b);
    return ca !== null && ca === cb && dt < 12 * 3600 * 1000;
  }

  // Une seule carte par chasse. On garde en priorité la copie dont le libellé colle à l'heure d'arrivée,
  // puis celle qui ne vient pas du forum.
  function dedupeForumHunts(list) {
    const rank = (h) => (huntLabelConsistent(h) ? 0 : 2) + (h.source === "forum" ? 1 : 0);
    const sorted = list.filter(Boolean).map((h, i) => ({ h, i })).sort((x, y) => rank(x.h) - rank(y.h) || x.i - y.i);
    const out = [];
    for (const { h } of sorted) {
      if (!out.some((o) => isSameHuntAcrossSources(o, h))) out.push(h);
    }
    return out;
  }

  function resolveForumAuthor(raw) {
    const known = findPlayerByPseudo(raw);
    let name = canonName(known && known.name ? known.name : raw);
    if (!known) {
      // innerText applique les majuscules du CSS : on récupère la vraie casse du pseudo
      const el = Array.from(document.querySelectorAll("a, b, strong, span, td"))
        .find((e) => e.children.length === 0 && String(e.textContent || "").trim().toLowerCase() === String(raw).toLowerCase());
      if (el) name = String(el.textContent).trim();
    }
    return name;
  }

  // Importe les attaques/floods et les chasses postés dans les sujets du forum. Le joueur = l'auteur du message.
  let forumMovBusy = false;
  let forumMovLastSig = "";
  function scanForumMovements() {
    if (!IS_FORUM || forumMovBusy) return;
    const pageText = readPageTextWithoutOwnUi();
    if (!/vous\s+allez\s+attaquer|chasseuses?\s+vont\s+conqu[eé]rir|(?:^|\n)\s*-?\s*chasse\s*:?\s*\d|chasses?\s+pr[eê]tes?\s+[àa]\s+lancer/i.test(pageText)) return;
    const sig = forumHash(pageText);
    if (sig === forumMovLastSig) return;

    forumMovBusy = true;
    try {
      const now = Date.now();
      const jt = forumTopicId();
      const foundAtk = [];
      const foundHunt = [];
      for (const m of extractForumMessages(pageText)) {
        try {
          if (!isCleanPlayerName(m.author)) continue;
          if (/formulaire|exemple|ci-dessous|mod[eè]le/i.test(m.body)) continue; // consignes, pas un vrai mouvement
          const postAt = parseForumPostDate(m.date, now);
          if (!postAt) continue;
          const atks = parseForumAttacksFromBody(m.body, postAt, now);
          const hunts = parseForumHuntsFromBody(m.body, postAt, now);
          if (!atks.length && !hunts.length) continue;
          const who = resolveForumAuthor(m.author);

          for (const a of atks) {
            const item = {
              id: "forum_atk_" + forumHash([jt, normalizePseudo(who), a.targetPseudo, Math.round(a.arrivalAt / 60000)].join("|")),
              type: "attack",
              attacker: who,
              target: a.target,
              targetPseudo: a.targetPseudo,
              targetKind: a.targetKind,
              troops: a.troops,
              ants: a.ants,
              arrivalLabel: a.arrivalLabel,
              arrivalAt: a.arrivalAt,
              detectedAt: a.startAt,
              source: "forum",
              active: true
            };
            item.sig = item.id;
            const prev = foundAtk.findIndex((f) => sameAttackKey(f, item));
            if (prev < 0) foundAtk.push(item);
            else if (!foundAtk[prev].ants && item.ants) foundAtk[prev] = item; // postée deux fois : on garde la plus complète
          }

          for (const h of hunts) {
            const item = {
              id: "forum_hunt_" + forumHash([jt, normalizePseudo(who), Math.round(h.arrivalAt / 60000), h.area].join("|")),
              type: "hunt",
              player: who,
              area: h.area,
              troops: [],
              arrivalLabel: h.arrivalLabel,
              firstSeenAt: h.startAt,
              detectedAt: h.startAt,
              arrivalAt: h.arrivalAt,
              source: "forum",
              active: true
            };
            item.sig = item.id;
            if (!foundHunt.some((f) => sameHuntKey(f, item))) foundHunt.push(item);
          }
        } catch (e) {
          // un message illisible ne doit pas bloquer les autres
        }
      }

      const retry = () => { forumMovLastSig = ""; };
      const send = (movement) =>
        Promise.resolve(syncWithWorker({ kind: "movements", action: "create", movement }, false))
          .then((res) => { if (!res || !res.ok) retry(); })
          .catch(retry);

      const storedAtk = readCleanTimedArray(STORAGE_KEYS.attacks, now);
      const addedAtk = foundAtk.filter((a) => !storedAtk.some((x) => x && sameAttackKey(x, a)));
      if (addedAtk.length) {
        writeJsonArray(STORAGE_KEYS.attacks, storedAtk.concat(addedAtk));
        addedAtk.forEach((a) => send({
          id: a.id, type: "attack", from: { name: a.attacker }, to: { name: a.target },
          arrivalAt: a.arrivalAt, startAt: a.detectedAt,
          duration: Math.max(1, Math.round((a.arrivalAt - a.detectedAt) / 1000)),
          ants: a.ants, troops: a.troops, arrivalLabel: a.arrivalLabel, targetKind: a.targetKind, source: "forum"
        }));
      }

      const storedHunt = readCleanTimedArray(STORAGE_KEYS.hunts, now);
      const addedHunt = foundHunt.filter((h) => !storedHunt.some((x) => x && (sameHuntKey(x, h) || isSameHuntAcrossSources(x, h))));
      if (addedHunt.length) {
        writeJsonArray(STORAGE_KEYS.hunts, storedHunt.concat(addedHunt));
        addedHunt.forEach((h) => send({
          id: h.id, type: "hunt", from: { name: h.player },
          arrivalAt: h.arrivalAt, startAt: h.detectedAt,
          duration: Math.max(1, Math.round((h.arrivalAt - h.detectedAt) / 1000)),
          area: h.area, arrivalLabel: h.arrivalLabel, source: "forum"
        }));
      }

      if (addedAtk.length || addedHunt.length) {
        const parts = [];
        if (addedAtk.length) parts.push(`${addedAtk.length} attaque${addedAtk.length > 1 ? "s" : ""}`);
        if (addedHunt.length) parts.push(`${addedHunt.length} chasse${addedHunt.length > 1 ? "s" : ""}`);
        showImportedToast(`Forum : ${parts.join(" + ")} importée${addedAtk.length + addedHunt.length > 1 ? "s" : ""}`);
        try { renderGlobalBubble(true); } catch (e) {}
      }
      forumMovLastSig = sig;
    } finally {
      forumMovBusy = false;
    }
  }

  // ---------- Administration ----------
  const CONVOY_ADMINS = ["deadkat"];
  function isConvoyAdmin() {
    return hasStoredDevUser() && !!getStoredToken() && CONVOY_ADMINS.includes(normalizePseudo(getDevUser()));
  }

  // ---------- File d'attente des livraisons d'ordres ----------
  // Une livraison envoyée pendant une coupure ne doit pas être perdue : on la garde dans le navigateur
  // et on la renvoie à chaque synchro jusqu'à ce que le Worker la confirme.
  const ORDER_OP_MAX_AGE_MS = 24 * 3600 * 1000;
  const ORDER_OP_MAX_TRIES = 30;

  function readPendingOrderOps() {
    try {
      const a = JSON.parse(localStorage.getItem(STORAGE_KEYS.pendingOrderOps) || "[]");
      return Array.isArray(a) ? a.filter((o) => o && o.key && o.payload) : [];
    } catch (e) {
      return [];
    }
  }

  function writePendingOrderOps(list) {
    try {
      localStorage.setItem(STORAGE_KEYS.pendingOrderOps, JSON.stringify(list.slice(-200)));
    } catch (e) {}
  }

  function orderOpKey(payload) {
    const id = String(payload && payload.id);
    const d = payload && payload.delivery;
    return "deliver:" + id + ":" + (d ? (d.movementId || [d.by, d.wood, d.apples, d.arrivalAt].join("|")) : "");
  }

  function queueOrderOp(payload) {
    const key = orderOpKey(payload);
    const list = readPendingOrderOps().filter((o) => o.key !== key);
    list.push({ key, payload, at: Date.now(), tries: 0 });
    writePendingOrderOps(list);
    flushPendingOrderOps();
  }

  let flushingOrderOps = false;
  async function flushPendingOrderOps() {
    if (flushingOrderOps) return;
    if (!readPendingOrderOps().length) return;
    flushingOrderOps = true;
    try {
      const snapshot = readPendingOrderOps();
      for (const op of snapshot) {
        const dropOp = () => writePendingOrderOps(readPendingOrderOps().filter((o) => o.key !== op.key));
        if (Date.now() - Number(op.at || 0) > ORDER_OP_MAX_AGE_MS || Number(op.tries || 0) >= ORDER_OP_MAX_TRIES) {
          dropOp();
          continue;
        }
        let res = null;
        try {
          res = await syncWithWorker(op.payload, false);
        } catch (e) {}
        const notSentModes = ["backoff", "throttled", "unchanged", "auth-failed", "missing-endpoint", "network-error"];
        if (res && res.ok && !notSentModes.includes(res.mode)) {
          dropOp(); // confirmé par le Worker
          continue;
        }
        const status = res && Number(res.status);
        if (status === 400 || status === 403) {
          dropOp(); // refus définitif (ex. livraison par un joueur non concerné) : inutile de réessayer
          continue;
        }
        if (status === 404) {
          // ordre pas (ou plus) connu du Worker : on réessaie un peu, puis on abandonne
          writePendingOrderOps(
            readPendingOrderOps().map((o) => (o.key === op.key ? { ...o, tries: Number(o.tries || 0) + 1 } : o))
          );
          continue;
        }
        break; // coupure réseau, pause ou erreur serveur : on réessaiera à la prochaine synchro
      }
    } finally {
      flushingOrderOps = false;
    }
  }

  // Tant qu'une livraison n'est pas confirmée, on la réapplique sur la copie venue du Worker,
  // pour qu'elle ne disparaisse pas de l'écran du joueur.
  function applyPendingOrderOps(orders) {
    const ops = readPendingOrderOps();
    if (!ops.length) return orders;
    ops.forEach((op) => {
      const p = op.payload || {};
      const o = orders.find((x) => x && String(x.id) === String(p.id));
      if (!o || p.action !== "deliver" || !p.delivery) return;
      if (!Array.isArray(o.deliveries)) o.deliveries = [];
      const d = p.delivery;
      const dup = o.deliveries.some(
        (x) =>
          x &&
          ((String(d.movementId || "") && String(x.movementId || "") === String(d.movementId || "")) ||
            (normalizePseudo(x.by) === normalizePseudo(d.by) &&
              Number(x.wood || 0) === Number(d.wood || 0) &&
              Number(x.apples || 0) === Number(d.apples || 0) &&
              Math.abs(Number(x.arrivalAt || 0) - Number(d.arrivalAt || 0)) <= 180000))
      );
      if (!dup) {
        o.deliveries.push({ ...d });
        if (orderRemaining(o) <= 0 && o.status !== "done") {
          o.status = "done";
          o.doneAt = orderLastArrivalAt(o) || Date.now();
        }
      }
    });
    return orders;
  }

  // ---------- Génération / annulation des ordres (panneau Production et partage) ----------
  let orderBusy = false;

  async function publishConvoyOrders() {
    if (orderBusy) return { ok: false, message: "⏳ Une opération est déjà en cours." };
    const d = collectProductionData();
    const orders = computeConvoyOrders(d);
    if (!orders.length) return { ok: false, message: "ℹ️ Aucun ordre à générer : tout le monde est à l'équilibre." };
    orderBusy = true;
    try {
      const res = await syncWithWorker({
        kind: "orders",
        action: "generate",
        orders: orders.map((o) => ({ from: o.from, to: o.to, amount: o.amount, travelSec: o.travelSec, distance: o.distance }))
      }, false);
      if (!res || !res.ok) {
        const msg = (res && (res.error || (res.data && res.data.error))) || "Échec de l'envoi";
        return { ok: false, message: "⚠️ " + msg };
      }
      await pullFromWorker(true);
      return { ok: true, message: `✓ ${orders.length} ordre(s) de convoi publié(s).` };
    } finally {
      orderBusy = false;
    }
  }

  // Repartage d'un ordre entre les membres (DEADKAT uniquement, vérifié aussi par le Worker)
  function canReshareOrders(user) {
    return normalizePseudo(user) === "deadkat";
  }

  async function reshareOrder(o) {
    if (orderBusy) return { ok: false, message: "⏳ Une opération est déjà en cours." };
    orderBusy = true;
    try {
      const base = { kind: "orders", action: "reshare", id: o.id };
      const fail = (res) => ({ ok: false, message: "⚠️ " + ((res && (res.error || (res.data && res.data.error))) || "Échec du repartage") });
      const pre = await syncWithWorker({ ...base, dryRun: true }, false);
      const data = pre && (pre.data || pre);
      if (!pre || !pre.ok || !Array.isArray(data.shares)) return fail(pre);
      const amounts = data.shares.map((s) => s.amount);
      const min = Math.min(...amounts);
      const max = Math.max(...amounts);
      const part = min === max ? formatNumber(min) : `${formatNumber(min)} à ${formatNumber(max)}`;
      if (!window.confirm(`Repartager ${formatNumber(data.remaining)} de ${playerDisplayName(o.from)} en ${amounts.length} ordres de ${part} ?\n\n${data.shares.map((s) => playerDisplayName(s.to)).join(", ")}`)) {
        return { ok: false, message: "Repartage annulé." };
      }
      const travel = data.shares.map((s) => {
        const tr = estimateConvoyTravel(o.from, s.to);
        return { to: s.to, travelSec: tr ? tr.seconds : null, distance: tr ? tr.distance : null };
      });
      const res = await syncWithWorker({ ...base, expected: data.remaining, travel }, false);
      if (!res || !res.ok) return fail(res);
      await pullFromWorker(true);
      return { ok: true, message: `🔁 ${amounts.length} ordres créés.` };
    } finally {
      orderBusy = false;
    }
  }

  async function adminOrderAction(action, id) {
    if (!isConvoyAdmin() || orderBusy) return { ok: false, message: "🔒 Action réservée à l'administrateur." };
    orderBusy = true;
    try {
      const res = await syncWithWorker({ kind: "orders", action, id: id || "" }, false);
      if (!res || !res.ok) return { ok: false, message: "⚠️ " + ((res && res.error) || "Échec de l'opération") };
      await pullFromWorker(true);
      return { ok: true, message: action === "clear" ? "🗑️ Ordres en cours annulés." : "🗑️ Ordre annulé." };
    } finally {
      orderBusy = false;
    }
  }

  // Demande de pommes du receveur (0 = tout en bois) : enregistrée sur le Worker, vue par le donneur à sa prochaine synchro
  async function requestApplesPct(o, pct) {
    if (orderBusy) return { ok: false, message: "⏳ Une opération est déjà en cours." };
    orderBusy = true;
    try {
      const res = await syncWithWorker({ kind: "orders", action: "request", id: o.id, applesPct: pct }, false);
      if (!res || !res.ok) return { ok: false, message: "⚠️ " + ((res && (res.error || (res.data && res.data.error))) || "Échec de l'envoi") };
      if (pct > 0) o.applesPct = pct;
      else delete o.applesPct;
      await pullFromWorker(true);
      return { ok: true, message: pct > 0 ? `✓ Demande envoyée : ${pct} % en pommes.` : "✓ Demande retirée : tout en bois." };
    } finally {
      orderBusy = false;
    }
  }

  // Rafraîchit les deux endroits où les ordres sont affichés (bulle Convois + panneau de la page Ressources)
  function refreshOrdersUi() {
    try { renderGlobalBubble(true); } catch (e) {}
    try { prodLastSig = ""; setupProductionShareBox(); } catch (e) {}
  }

  // ---------- Livraison d'un ordre ----------
  // Seul le donneur de l'ordre (ou DEADKAT, legrotteuh, peps) peut le livrer.
  function prepareOrderDelivery({ orderId, rawWood, rawApples, redirectToCommerce = false, force = false }) {
    const o = convoyOrders.find((item) => item && String(item.id) === String(orderId));
    if (!o) return { ok: false, message: "⚠️ Ordre introuvable." };

    const devUser = getDevUser();
    if (!canDeliverOrder(o, devUser)) {
      return { ok: false, message: `🔒 Seul ${playerDisplayName(o.from)} peut livrer cet ordre.` };
    }

    const rem = orderRemaining(o);
    const wVal = clampNonNegativeInt(rawWood);
    const aVal = clampNonNegativeInt(rawApples);

    if (wVal + aVal > rem) {
      return { ok: false, message: `⚠️ Max restant : ${formatNumber(rem)} (bois + pommes).` };
    }
    if (wVal + aVal <= 0) {
      return { ok: false, message: "⚠️ Indique une quantité supérieure à 0." };
    }

    // Place disponible chez le destinataire : on suspend l'envoi s'il n'y a pas assez de place (sauf « Envoyer quand même »)
    if (!force) {
      const room = roomForWood(o.to, Date.now());
      if (room.known && wVal > room.room) {
        const who = playerDisplayName(o.to);
        const approx = room.est && room.est.estimated ? " (estimation)" : "";
        return {
          ok: false,
          blocked: true,
          wood: wVal,
          message: room.room <= 0
            ? `🚫 Entrepôt de Matériaux de ${who} plein${approx} : plus aucune place pour du bois.`
            : `🚫 Entrepôt de Matériaux de ${who} presque plein${approx} : place pour ${formatNumber(room.room)} bois seulement.`
        };
      }
    }

    const destName = o.to;
    queuePendingConvoyMatch({ orderId: o.id, recipient: destName, wood: wVal, apples: aVal });

    if (IS_COMMERCE) {
      fillCommerceWithRetries({ recipient: destName, apples: aVal, wood: wVal });
      // Le panneau reste sinon ouvert par-dessus le formulaire qu'on vient de remplir
      setConvoyBubbleOpen(false);
      showImportedToast(`Champs remplis pour ${destName}`);
      return {
        ok: true,
        message: `✓ Champs pré-remplis pour ${destName}. Valide l'envoi sur Fourmizzz pour valider l'ordre.`
      };
    }

    if (redirectToCommerce) {
      queuePendingCommerceFill({ recipient: destName, apples: aVal, wood: wVal });
      // L'état « ouvert » est mémorisé dans le localStorage : sans cela, le panneau se rouvre sur la page Commerce
      setConvoyBubbleOpen(false);
      window.location.href = "/commerce.php";
      return { ok: true, redirected: true, message: "🚚 Redirection vers Commerce…" };
    }

    return { ok: true, message: `✓ Convoi préparé vers ${destName}.` };
  }

  function formatTdcChangeBadge(label, beforeVal, afterVal, deltaVal) {
    if (beforeVal == null || beforeVal <= 0) {
      return `<span class="fmz-gb-tdc-delta fmz-gb-tdc-flat">${pnLinkHtml(label)} : ?</span>`;
    }
    const cleanAfter = afterVal != null ? afterVal : beforeVal;
    const rawDelta = deltaVal !== undefined && deltaVal !== null ? deltaVal : (cleanAfter - beforeVal);
    if (rawDelta === 0 || beforeVal === cleanAfter) {
      return `<span class="fmz-gb-tdc-delta fmz-gb-tdc-flat">${pnLinkHtml(label)} : ${formatNumber(beforeVal)} (0)</span>`;
    }
    const isGain = rawDelta > 0;
    const cls = isGain ? "fmz-gb-tdc-up" : "fmz-gb-tdc-down";
    const sign = isGain ? "+" : "-";
    const diffAbs = Math.abs(rawDelta);
    return `<span class="fmz-gb-tdc-delta ${cls}">${pnLinkHtml(label)} : ${formatNumber(beforeVal)} → ${formatNumber(cleanAfter)} (${sign}${formatNumber(diffAbs)})</span>`;
  }

  function injectGlobalBubbleStyles() {
    if (!document.body && !document.head) return;
    if (document.getElementById("fmz-global-bubble-style")) return;
    const style = document.createElement("style");
    style.id = "fmz-global-bubble-style";
    style.textContent = `
      @keyframes fmzUpdateBlink {
        0%, 100% {
          background:rgba(153,27,27,.95);
          border-color:#f87171;
          color:#ffffff;
        }
        50% {
          background:rgba(220,38,38,.98);
          border-color:#fecaca;
          color:#ffffff;
        }
      }
      @keyframes fmzHudEnter {
        from { opacity:0; }
        to { opacity:1; }
      }
      @keyframes fmzSyncBreathe {
        0%, 100% { opacity:1; }
        50% { opacity:.45; }
      }
      @keyframes fmzToastIn {
        0% { opacity:0; }
        100% { opacity:1; }
      }
      @keyframes fmzBurstFloat {
        0% { opacity:0; transform:translate3d(0, 6px, 0); }
        18% { opacity:1; transform:translate3d(calc(var(--dx) * .25), -10px, 0); }
        100% { opacity:0; transform:translate3d(var(--dx), var(--dy), 0); }
      }
      @keyframes fmzBurstBanner {
        0% { opacity:0; transform:translate3d(0, 6px, 0); }
        18% { opacity:1; transform:translate3d(0, 0, 0); }
        82% { opacity:1; transform:translate3d(0, -6px, 0); }
        100% { opacity:0; transform:translate3d(0, -12px, 0); }
      }
      #fmz-celebration-layer{
        position:fixed;inset:0;pointer-events:none;z-index:10030;overflow:hidden;
      }
      .fmz-burst-particle{
        position:fixed;font-size:16px;line-height:1;
        will-change:transform,opacity;
        animation:fmzBurstFloat 1.35s ease-out forwards;
      }
      .fmz-burst-label{
        position:fixed;padding:5px 11px;border-radius:999px;font-size:11px;font-weight:800;
        white-space:nowrap;will-change:transform,opacity;
        box-shadow:0 6px 16px rgba(0,0,0,.55);
        animation:fmzBurstBanner 1.8s ease forwards;
      }
      .fmz-burst-label.hunt{
        background:rgba(120,53,15,.94);border:1px solid rgba(251,191,36,.75);color:#fef3c7;
      }
      .fmz-burst-label.convoy{
        background:rgba(6,78,59,.94);border:1px solid rgba(52,211,153,.75);color:#d1fae5;
      }
      #fmz-armee-badge-wrap{
        position:fixed;right:12px;bottom:58px;z-index:10001;
        display:flex;align-items:center;gap:8px;
        font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;pointer-events:none;
      }
      #fmz-armee-bubble{
        display:inline-flex;align-items:center;gap:6px;
        background:rgba(6,78,59,.94);border:1px solid rgba(52,211,153,.7);color:#ecfdf5;
        padding:6px 12px;border-radius:999px;font-size:12px;font-weight:700;
        box-shadow:0 6px 16px rgba(0,0,0,.5);
        opacity:0;
        transition:opacity .2s ease;
        white-space:nowrap;
      }
      #fmz-armee-bubble.show{
        opacity:1;
        animation:fmzToastIn .2s ease;
      }
      .fmz-toast-check{
        display:inline-flex;align-items:center;justify-content:center;
        width:16px;height:16px;border-radius:999px;
        background:rgba(52,211,153,.24);color:#6ee7b7;font-size:11px;font-weight:900;
      }
      #fmz-gb-left-dock{
        position:fixed;left:12px;bottom:14px;z-index:10000;
        display:flex;flex-direction:column;align-items:flex-start;gap:6px;
        font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
        font-size:12px;color:#e2e8f0;font-variant-numeric:tabular-nums;
      }
      #fmz-gb-root{
        position:fixed;right:12px;bottom:14px;z-index:10000;
        display:flex;flex-direction:column;align-items:flex-end;gap:8px;
        font-family:system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
        font-size:12px;color:#e2e8f0;font-variant-numeric:tabular-nums;
      }
      #fmz-gb-root.has-armee-badge #fmz-gb-card{margin-bottom:44px}
      #fmz-gb-root, #fmz-gb-left-dock{
        -webkit-text-size-adjust:100% !important;text-size-adjust:100% !important;
      }
      #fmz-gb-root #fmz-gb-card *, #fmz-gb-left-dock #fmz-gb-card *{
        -webkit-text-size-adjust:100% !important;text-size-adjust:100% !important;
      }
      @media (max-width:430px){
        #fmz-gb-left-dock{left:8px}
        #fmz-gb-root{right:8px}
        .fmz-gb-dock{gap:4px;flex-wrap:nowrap}
        .fmz-gb-fab{padding:6px 8px;font-size:11px;gap:4px}
        .fmz-gb-pill{padding:1px 6px;font-size:10px}
      }
      #fmz-gb-root *, #fmz-gb-left-dock *{box-sizing:border-box}
      .fmz-gb-dock{display:flex;align-items:center;gap:6px;flex-wrap:wrap;justify-content:flex-end}
      .fmz-gb-fab{
        display:inline-flex;align-items:center;gap:6px;text-decoration:none;
        background:rgba(15,23,42,.95);
        color:#e2e8f0;border:1px solid rgba(56,189,248,.35);
        box-shadow:0 4px 12px rgba(0,0,0,.45);
        border-radius:999px;padding:7px 11px;cursor:pointer;
        font-weight:700;font-size:12px;user-select:none;
        transition:background-color .14s ease,border-color .14s ease,color .14s ease;
      }
      .fmz-gb-fab:hover{
        background:rgba(30,41,59,.98);
        border-color:rgba(34,211,238,.7);
        color:#ffffff;
      }
      .fmz-gb-fab.alert{
        background:rgba(127,29,29,.95);
        border-color:rgba(248,113,113,.75);color:#fff;
      }
      .fmz-gb-fab.convoy.active, .fmz-gb-fab.alliance.active, .fmz-gb-fab.stats.active, .fmz-gb-fab.players.active{
        background:rgba(14,116,144,.85);
        border-color:#22d3ee;color:#ecfeff;
      }
      .fmz-gb-fab.enemies{border-color:rgba(248,113,113,.45)}
      .fmz-gb-fab.enemies.active{background:rgba(127,29,29,.9);border-color:#f87171;color:#fff}
      .fmz-gb-fab.enemies.hot .fmz-gb-pill{background:rgba(69,10,10,.9);border-color:rgba(252,165,165,.6);color:#fecaca}
      .fmz-en-add{border:1px solid rgba(248,113,113,.3);border-radius:10px;padding:7px;margin:6px 0;background:rgba(127,29,29,.12)}
      .fmz-en-add-row{display:flex;gap:5px;align-items:center;margin-top:5px}
      .fmz-en-add-row #fmz-en-name{flex:1 1 auto;min-width:0}
      .fmz-en-add-row .fmz-en-c{flex:0 0 58px;width:58px}
      .fmz-en-msg{color:#fde68a}
      .fmz-en-h{margin:7px 0 3px;font-weight:700;color:#fca5a5}
      .fmz-en-travel{display:flex;flex-direction:column;gap:2px}
      .fmz-en-tr{display:flex;align-items:center;gap:6px;padding:3px 5px;border-radius:7px;background:rgba(30,41,59,.55)}
      .fmz-en-tr.me{background:rgba(202,138,4,.22);outline:1px solid rgba(250,204,21,.5)}
      .fmz-en-tr-n{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
      .fmz-en-tr-btn{width:100%;border:0 !important;color:#f1f5f9 !important;font:inherit;font-size:12px;text-align:left;cursor:pointer;min-height:34px}
      .fmz-en-tr-btn:hover .fmz-en-tr-n{color:#67e8f9}
      .fmz-en-tr-va{flex:0 0 auto;font-size:11px;color:#67e8f9}
      .fmz-en-tr-t{flex:0 0 auto;text-align:right;white-space:nowrap}
      .fmz-en-eta{font-size:11px;color:#94a3b8}
      .fmz-en-del-row{margin-top:7px;text-align:right}
      .fmz-gb-fab.update{
        background:rgba(6,95,70,.92);
        border-color:rgba(52,211,153,.55);color:#d1fae5;
      }
      .fmz-gb-fab.update:hover{border-color:#34d399;color:#fff}
      .fmz-gb-fab.update.needs-update{
        animation:fmzUpdateBlink 1.2s infinite ease-in-out;
      }
      .fmz-gb-pill{
        display:inline-block;
        background:rgba(2,6,23,.85);border:1px solid rgba(56,189,248,.35);border-radius:999px;
        padding:1px 7px;font-size:11px;color:#67e8f9;font-weight:700;
      }
      .fmz-gb-fab.alert .fmz-gb-pill{
        background:rgba(69,10,10,.9);border-color:rgba(252,165,165,.6);color:#fecaca;
      }
      /* Icônes en trait + pastilles rondes rouges (style barre d'onglets) */
      .fmz-ico{width:17px;height:17px;flex:0 0 auto;fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
      .fmz-gb-fab > span:first-child{display:inline-flex;align-items:center;gap:5px}
      .fmz-gb-fab.convoy:not(.active) .fmz-ico{color:#fbbf24}
      .fmz-gb-fab.enemies:not(.active) .fmz-ico{color:#f87171}
      .fmz-gb-dock .fmz-gb-fab .fmz-gb-pill{
        min-width:19px;height:19px;padding:0 5px;display:inline-flex;align-items:center;justify-content:center;
        border-radius:999px;background:#dc2626;border:0;color:#fff;font-size:11px;line-height:1;
      }
      .fmz-gb-dock .fmz-gb-fab .fmz-gb-pill.zero{background:rgba(71,85,105,.85);color:#cbd5e1}

      /* ===== Barre d'onglets du bas (6 ou 7 onglets : icône au-dessus du libellé, pastille rouge, une couleur par onglet) ===== */
      :root{--fmz-lw:28.571%}
      :root:has(#fmz-gb-sv-fab){--fmz-lw:37.5%}
      body{padding-bottom:64px !important}
      #fmz-gb-left-dock{left:0 !important;bottom:0 !important;width:var(--fmz-lw);gap:0 !important}
      #fmz-gb-root{right:0 !important;bottom:0 !important;width:calc(100% - var(--fmz-lw));gap:0 !important}
      #fmz-armee-badge-wrap{bottom:76px !important}
      #fmz-gb-left-dock > #fmz-gb-card{margin:0 0 8px 8px}
      #fmz-gb-root > #fmz-gb-card{margin:0 8px 8px 0}
      #fmz-gb-left-dock > .fmz-gb-top-row{margin:0 0 6px 8px}
      #fmz-gb-root > .fmz-gb-dock:not(:last-child){margin:0 8px 6px 0;justify-content:flex-end;width:auto}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child, #fmz-gb-root > .fmz-gb-dock:last-child{
        width:100%;gap:0;flex-wrap:nowrap;justify-content:stretch;align-items:stretch;
        background:rgba(8,14,28,.98);border-top:1px solid #1b2c4b;
        padding:0 0 env(safe-area-inset-bottom,0px);
      }
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab{
        flex:1 1 0;min-width:0;min-height:58px;position:relative;
        flex-direction:column;justify-content:center;align-items:center;gap:3px;
        background:transparent !important;border:0 !important;border-radius:0 !important;box-shadow:none !important;
        padding:7px 2px 5px;color:#94a3b8;font-size:11px;font-weight:600;
      }
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab::before, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab::before{content:none}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab > span:first-child, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab > span:first-child{
        flex-direction:column;gap:3px;font-size:11px;
      }
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-ico, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-ico{width:23px;height:23px}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab.active, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.active{
        color:#22d3ee !important;background:rgba(34,211,238,.09) !important;
      }
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab.active::before, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.active::before{
        content:"";position:absolute;top:0;left:20%;right:20%;height:2px;border-radius:0 0 3px 3px;background:#22d3ee;transform:none;font-size:0;
      }
      #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.convoy:not(.active){color:#fbbf24}
      #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.alert{color:#fca5a5;background:rgba(127,29,29,.35) !important}
      #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.enemies:not(.active){color:#f87171}
      #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.enemies.hot .fmz-gb-pill{background:#dc2626;border:0;color:#fff}
      @media (max-width:430px){
        #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab,
        #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab > span:first-child, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab > span:first-child{font-size:10px}
        #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-ico, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-ico{width:22px;height:22px}
      }
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-pill, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-pill{
        position:absolute;top:3px;left:calc(50% + 6px);
      }

      /* Couleur par onglet de la barre du bas */
      #fmz-gb-st-fab{--c:#60a5fa;--rgb:96,165,250}
      #fmz-gb-pl-fab{--c:#4ade80;--rgb:74,222,128}
      #fmz-gb-sv-fab{--c:#a78bfa;--rgb:167,139,250}
      #fmz-gb-al-fab{--c:#22d3ee;--rgb:34,211,238}
      #fmz-gb-en-fab{--c:#f87171;--rgb:248,113,113}
      #fmz-gb-cv-fab{--c:#fbbf24;--rgb:251,191,36}
      #fmz-gb-fab{--c:#f472b6;--rgb:244,114,182}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab:not(.active), #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab:not(.active){color:rgba(var(--rgb,148,163,184),.78)}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab:not(.active) .fmz-ico, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab:not(.active) .fmz-ico{color:inherit}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab{min-height:54px;padding:6px 2px 4px;transition:background .18s,color .18s}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab .fmz-ico, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab .fmz-ico{transition:transform .18s}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab.active, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.active{color:var(--c,#22d3ee) !important;background:linear-gradient(180deg,rgba(var(--rgb,34,211,238),.20),rgba(var(--rgb,34,211,238),.05)) !important}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab.active .fmz-ico, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.active .fmz-ico{transform:scale(1.14);filter:drop-shadow(0 0 5px rgba(var(--rgb,34,211,238),.55))}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab.active::before, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.active::before{background:var(--c,#22d3ee);box-shadow:0 0 8px rgba(var(--rgb,34,211,238),.7)}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-fab.alert:not(.active), #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-fab.alert:not(.active){color:#fca5a5}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child .fmz-gb-pill, #fmz-gb-root > .fmz-gb-dock:last-child .fmz-gb-pill{border:1.5px solid rgba(8,14,28,.98) !important;box-sizing:content-box;top:1px !important}
      #fmz-gb-left-dock > .fmz-gb-dock:last-child, #fmz-gb-root > .fmz-gb-dock:last-child{padding-bottom:min(env(safe-area-inset-bottom,0px),10px) !important}
      #fmz-gb-card, .fmz-gb-card{
        width:min(372px, calc(100vw - 24px));
        max-height:calc(100vh - 125px);
        max-height:calc(100dvh - 125px);
        overflow-y:auto;
        background:rgba(13,20,36,.97) !important;
        color:#e2e8f0 !important;
        opacity:1 !important;
        border:1px solid rgba(56,189,248,.35);
        border-radius:14px;
        padding:11px;
        box-shadow:0 12px 28px rgba(0,0,0,.68);
      }
      #fmz-gb-auth{
        position:fixed;inset:0;z-index:2147483000;display:flex;align-items:center;justify-content:center;
        background:rgba(2,6,23,.62);padding:14px;box-sizing:border-box;
        -webkit-text-size-adjust:100%;text-size-adjust:100%;
      }
      #fmz-gb-auth .fmz-au-box{
        width:100%;max-width:360px;max-height:calc(100vh - 28px);max-height:calc(100dvh - 28px);overflow-y:auto;
        background:#0b1220;color:#e2e8f0;border:1px solid #1e3a5f;border-radius:14px;padding:14px;
        box-sizing:border-box;box-shadow:0 12px 40px rgba(0,0,0,.55);font:13px/1.35 system-ui,-apple-system,Segoe UI,Roboto,sans-serif;
      }
      #fmz-gb-auth .fmz-au-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;font-size:15px}
      #fmz-gb-auth .fmz-au-x{background:transparent;border:1px solid #334155;color:#cbd5e1;border-radius:8px;width:32px;height:32px;font-size:14px;cursor:pointer}
      #fmz-gb-auth .fmz-au-label{display:block;margin:8px 0 3px;color:#94a3b8;font-size:12px}
      #fmz-gb-auth .fmz-au-input{
        width:100%;box-sizing:border-box;height:40px;padding:0 10px;border-radius:9px;border:1px solid #334155;
        background:#020617;color:#f8fafc;font-size:16px;margin:0;
      }
      #fmz-gb-auth .fmz-au-input:focus{outline:none;border-color:#22d3ee}
      #fmz-gb-auth .fmz-au-pw{position:relative}
      #fmz-gb-auth .fmz-au-pw .fmz-au-input{padding-right:44px}
      #fmz-gb-auth .fmz-au-eye{
        position:absolute;right:0;top:0;width:42px;height:40px;margin:0;padding:0;border:0;background:none;
        color:#94a3b8;font-size:18px;line-height:40px;cursor:pointer;
      }
      #fmz-gb-auth select.fmz-au-input{appearance:auto;-webkit-appearance:menulist;cursor:pointer}
      #fmz-gb-auth select.fmz-au-input option{background:#020617;color:#f8fafc}
      #fmz-gb-auth .fmz-au-btn{
        width:100%;height:42px;margin-top:12px;border-radius:10px;border:1px solid #334155;background:#0f172a;color:#e2e8f0;
        font:700 14px system-ui,sans-serif;cursor:pointer;
      }
      #fmz-gb-auth .fmz-au-btn.primary{background:#0e7490;border-color:#22d3ee;color:#ecfeff}
      #fmz-gb-auth .fmz-au-btn.danger{background:#7f1d1d;border-color:#f87171;color:#fee2e2}
      #fmz-gb-auth .fmz-au-btn[disabled]{opacity:.6}
      #fmz-gb-auth .fmz-au-msg{margin-top:10px;padding:8px 10px;border-radius:9px;font-size:12.5px}
      #fmz-gb-auth .fmz-au-msg.err{background:rgba(127,29,29,.45);border:1px solid #f87171;color:#fecaca}
      #fmz-gb-auth .fmz-au-msg.ok{background:rgba(6,95,70,.45);border:1px solid #34d399;color:#a7f3d0}
      #fmz-gb-auth .fmz-au-hint{margin-top:10px;color:#64748b;font-size:11.5px}
      #fmz-gb-auth .fmz-au-line{margin:6px 0}
      .fmz-gb-top-row{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
      .fmz-gb-fab.auth{background:rgba(180,83,9,.92) !important;border-color:#f59e0b !important;color:#fff7ed !important}
      #fmz-gb-left-dock #fmz-gb-card:not(.fmz-player-page){
        max-height:calc(100vh - 150px);
        max-height:calc(100dvh - 150px);
      }
      #fmz-gb-card.fmz-cv-wide{width:min(420px, calc(100vw - 16px))}
      #fmz-gb-left-dock #fmz-gb-card.fmz-cv-wide{width:min(500px, calc(100vw - 16px))}
      .fmz-gb-actions.wrap{flex-wrap:wrap}
      .fmz-gb-actions.wrap button{flex:1 1 62px}
      #fmz-gb-card.fmz-hud-enter{
        animation:fmzHudEnter .16s ease-out;
      }
      #fmz-gb-card.fmz-player-page{
        position:fixed;
        top:64px;left:12px;right:12px;bottom:auto;
        width:auto;
        max-width:none;
        height:auto;
        max-height:calc(100vh - 126px);
        max-height:calc(100dvh - 126px);
        overflow-y:auto;
        overscroll-behavior:contain;
        -webkit-overflow-scrolling:touch;
        margin:0 !important;
        z-index:10020;
        border-radius:16px;
        padding:14px;
      }
      .fmz-gb-head{
        position:sticky;top:-11px;z-index:5;background:rgba(13,20,36,.99);margin-top:-11px;padding-top:11px;
        display:flex;justify-content:space-between;align-items:center;
        gap:6px;padding-bottom:8px;margin-bottom:8px;
        border-bottom:1px solid rgba(56,189,248,.22);
      }
      .fmz-gb-head b{font-size:13px;color:#f8fafc;letter-spacing:.02em}
      .fmz-gb-head-actions{display:flex;gap:5px;align-items:center}
      .fmz-gb-btn{
        background:rgba(30,41,59,.95) !important;color:#f1f5f9 !important;
        border:1px solid rgba(148,163,184,.35);
        border-radius:7px;padding:4px 8px;min-height:26px;cursor:pointer;
        font-size:11px;font-weight:700;
        transition:background-color .12s ease,border-color .12s ease,color .12s ease;
      }
      .fmz-gb-btn:hover{background:rgba(51,65,85,.98) !important;border-color:#38bdf8}
      .fmz-gb-disc-btn{display:inline-flex;align-items:center;justify-content:center;color:#8891f5 !important;border-color:rgba(88,101,242,.45)}
      .fmz-gb-disc-btn:hover{border-color:#5865f2 !important;color:#aab0ff !important}
      .fmz-gb-disc-btn .fmz-ico{width:15px;height:15px}
      .fmz-gb-btn.primary{
        background:#047857 !important;
        border-color:#34d399;color:#ecfdf5 !important;
      }
      .fmz-gb-btn.accent{
        background:#0369a1 !important;
        border-color:#38bdf8;color:#f0f9ff !important;
      }
      .fmz-gb-filters{
        display:flex;gap:5px;margin-bottom:6px;
      }
      .fmz-gb-filter-btn{
        flex:1;background:rgba(9,15,28,.9) !important;color:#94a3b8 !important;
        border:1px solid rgba(56,189,248,.18);border-radius:7px;padding:5px 6px;min-height:26px;
        cursor:pointer;font-size:11px;font-weight:700;text-align:center;
        transition:background-color .14s ease,border-color .14s ease,color .14s ease;
      }
      .fmz-gb-filter-btn.active{
        background:rgba(8,145,178,.32) !important;color:#67e8f9 !important;
        border-color:#22d3ee;
      }
      .fmz-gb-status-bar{
        display:flex;justify-content:space-between;align-items:center;gap:6px;
        font-size:11px;color:#94a3b8;margin-bottom:8px;padding:0 2px;
      }
      .fmz-gb-sync-badge{
        display:inline-flex;align-items:center;gap:6px;color:#cbd5e1;font-weight:600;
      }
      .fmz-gb-sync-badge::before{
        content:"";width:7px;height:7px;border-radius:999px;
        background:#64748b;
      }
      .fmz-gb-sync-badge.ok::before{background:#34d399}
      .fmz-gb-sync-badge.syncing::before{
        background:#22d3ee;
        animation:fmzSyncBreathe 1.1s infinite ease-in-out;
      }
      .fmz-gb-sync-badge.backoff::before{background:#fbbf24}
      .fmz-gb-sync-badge.error::before{background:#f87171}
      .fmz-gb-link{color:#38bdf8;text-decoration:none;font-weight:700}
      .fmz-gb-link:hover{color:#7dd3fc;text-decoration:underline}
      .fmz-gb-account-input{
        flex:1;background:#0f172a;color:#f8fafc;border:1px solid rgba(56,189,248,.4);
        border-radius:7px;padding:5px 8px;font-size:12px;
      }
      .fmz-gb-sec{
        background:rgba(9,15,28,.88);border:1px solid rgba(56,189,248,.18);border-radius:10px;
        padding:8px 9px;margin-bottom:7px;
      }
      .fmz-gb-sec:last-child{margin-bottom:0}
      .fmz-gb-sec.danger{border-left:3px solid #f87171}
      .fmz-gb-sec.urgent{border-color:rgba(248,113,113,.65);background:rgba(69,10,10,.36)}
      .fmz-gb-sec.in{border-left:3px solid #34d399}
      .fmz-gb-sec.hunt{border-left:3px solid #fbbf24}
      .fmz-gb-sec.out{border-left:3px solid #38bdf8}
      .fmz-gb-sec-title{
        display:flex;justify-content:space-between;align-items:center;
        font-weight:700;font-size:11px;letter-spacing:.04em;text-transform:uppercase;
        color:#e2e8f0;cursor:pointer;user-select:none;
      }
      .fmz-gb-sec-arrow{
        display:inline-block;margin-right:4px;
      }
      .fmz-gb-sec-body{
        display:block;
        margin-top:6px;
      }
      .fmz-gb-sec.collapsed .fmz-gb-sec-body{
        display:none;
        margin-top:0;
      }
      .fmz-gb-row{
        padding:6px 4px;border-top:1px solid rgba(148,163,184,.12);line-height:1.35;
      }
      .fmz-gb-row.soon{background:rgba(239,68,68,.14);padding:6px 7px;border-radius:8px}
      .fmz-gb-row.late{border-left:2px solid #f87171;padding-left:7px;background:rgba(248,113,113,.08)}
      .fmz-gb-row.hunt{border-left:2px solid #34d399;padding-left:7px;background:rgba(52,211,153,.07)}
      .fmz-gb-row.processing{border-left:2px solid #60a5fa;padding-left:7px}
      .fmz-gb-row.treated{opacity:.6;border-left:2px solid #4ade80;padding-left:7px}
      .fmz-gb-row.targeted-me{border-left:2px solid #f87171;padding-left:7px}
      .fmz-gb-row.will-fail{background:rgba(245,158,11,.14);border-left:2px solid #fbbf24;padding:6px 7px;border-radius:8px}
      .fmz-gb-row:first-of-type{border-top:none;padding-top:2px}
      /* Cartes d'ordres de convois (onglet Convois) : mieux séparées entre elles, et plus compactes à l'intérieur */
      .fmz-gb-row[data-od-card]{
        background:rgba(15,23,42,.55);border:1px solid rgba(148,163,184,.16);
        border-radius:10px;padding:7px 9px;margin:0 0 7px 0;
      }
      .fmz-gb-row[data-od-card]:last-child{margin-bottom:0}
      .fmz-gb-row[data-od-card].late{border-left:3px solid #f87171;background:rgba(248,113,113,.1);padding-left:8px}
      .fmz-gb-row[data-od-card] .fmz-gb-tdc{margin-top:1px}
      .fmz-gb-row[data-od-card] .fmz-gb-prog{margin-top:4px}
      .fmz-gb-row[data-od-card] .fmz-gb-sub{margin-top:1px;white-space:normal}
      .fmz-gb-row[data-od-card] .fmz-gb-lbl{margin-top:4px;margin-bottom:0}
      .fmz-gb-row[data-od-card] .fmz-gb-inp{padding:4px 7px;margin-top:1px}
      .fmz-gb-row[data-od-card] .fmz-gb-actions{margin-top:5px;gap:5px}
      .fmz-gb-row-top{display:flex;justify-content:space-between;align-items:center;gap:6px}
      .fmz-gb-cd{white-space:nowrap;font-weight:700;font-size:11px;color:#67e8f9}
      .fmz-gb-cd.critical{
        color:#fecaca;background:rgba(153,27,27,.88);padding:1px 6px;border-radius:5px;
        border:1px solid rgba(248,113,113,.5);
      }
      .fmz-gb-cd.warn{color:#fde68a}
      .fmz-gb-sub{color:#94a3b8;font-size:11px;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
      .fmz-gb-tdc{color:#cbd5e1;font-size:11px;margin-top:2px}
      .fmz-gb-tdc-line{display:flex;flex-wrap:wrap;align-items:center;gap:5px;margin-top:4px;font-size:11px}
      .fmz-gb-tdc-delta{display:inline-flex;align-items:center;gap:3px;font-weight:700;padding:1px 6px;border-radius:6px}
      .fmz-gb-tdc-down{color:#fca5a5;background:rgba(127,29,29,.45);border:1px solid rgba(248,113,113,.45)}
      .fmz-gb-tdc-up{color:#6ee7b7;background:rgba(6,78,59,.45);border:1px solid rgba(52,211,153,.45)}
      .fmz-gb-tdc-flat{color:#cbd5e1;background:rgba(30,41,59,.75);border:1px solid rgba(148,163,184,.25)}
      .fmz-gb-fail{color:#fbbf24;font-size:11px;font-weight:700;margin-top:2px}
      .fmz-gb-prog{
        height:5px;background:rgba(30,41,59,.9);border-radius:999px;
        overflow:hidden;margin-top:5px;border:1px solid rgba(56,189,248,.15);
      }
      .fmz-gb-prog > span{
        display:block;height:100%;
        background:linear-gradient(90deg,#22d3ee,#34d399);
        border-radius:999px;
      }
      .fmz-gb-empty{color:#94a3b8;font-size:11px}
      .fmz-gb-lbl{display:block;color:#94a3b8;font-size:11px;margin-top:5px}
      .fmz-gb-inp{
        width:100%;background:#0f172a;color:#f8fafc;border:1px solid rgba(56,189,248,.32);
        border-radius:7px;padding:5px 8px;font-size:12px;margin-top:2px;
        font-variant-numeric:tabular-nums;
      }
      .fmz-gb-inp:focus{outline:none;border-color:#22d3ee}
      .fmz-gb-actions{display:flex;gap:6px;margin-top:7px}
      .fmz-gb-actions button{flex:1}
      .fmz-gb-msg{
        margin-top:6px;font-size:11px;color:#6ee7b7;
      }
      .fmz-gb-msg.warn{color:#fca5a5}
      .fmz-gb-safe-dot{
        display:inline-block;flex:0 0 11px;width:11px;height:11px;border-radius:50%;
        border:1px solid rgba(148,163,184,.45);background:#64748b;
      }
      .fmz-gb-safe-dot.ok{background:#22c55e;border-color:#86efac}
      .fmz-gb-safe-dot.no{background:#ef4444;border-color:#fca5a5}
      .fmz-gb-safe-dot.na{background:#64748b;border-color:#cbd5e1}
      .fmz-gb-presence{flex:none;font-size:11px;font-weight:500;color:#94a3b8;white-space:nowrap}
      .fmz-gb-presence.on{color:#34d399}
      .fmz-al{margin:0 0 10px 0;padding:8px 10px;border-radius:12px;border:1px solid rgba(34,197,94,.45);background:rgba(34,197,94,.07)}
      .fmz-al.bad{border-color:rgba(239,68,68,.7);background:rgba(239,68,68,.11)}
      .fmz-al-title{display:flex;justify-content:space-between;align-items:center;font-size:12px;font-weight:700;color:#e2e8f0;margin-bottom:3px}
      .fmz-al-count{font-size:11px;font-weight:700;color:#86efac}
      .fmz-al.bad .fmz-al-count{color:#fca5a5}
      .fmz-al-row{display:flex;gap:6px;font-size:11.5px;line-height:1.4;padding:2px 0;color:#cbd5e1}
      .fmz-al-row.bad{color:#fecaca}
      .fmz-al-row.ok{color:#a7f3d0}
      .fmz-al-row.na{color:#94a3b8}
      .fmz-ch{margin:0 0 8px 0;padding:8px 10px;border-radius:12px;border:1px solid rgba(148,163,184,.25);background:rgba(9,15,28,.55)}
      .fmz-ch-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;font-size:12px;font-weight:700;color:#e2e8f0}
      .fmz-ch-sum{font-size:11px;font-weight:500;color:#94a3b8;text-align:right}
      .fmz-ch svg{display:block;width:100%;height:auto;margin-top:4px}
      .fmz-ch-range{margin-bottom:8px !important}
      .fmz-ch-note{font-size:10.5px;color:#94a3b8;margin:4px 0 2px}
      .fmz-mv-list{margin-top:6px;display:flex;flex-direction:column;gap:4px}
      .fmz-mv{padding:5px 7px;border-radius:9px;background:rgba(15,23,42,.75);border-left:3px solid #94a3b8}
      .fmz-mv.up{border-left-color:#34d399}
      .fmz-mv.down{border-left-color:#f87171}
      .fmz-mv-top{display:flex;align-items:center;gap:6px;font-size:12px}
      .fmz-mv-n{flex:0 0 auto;min-width:18px;height:18px;border-radius:999px;text-align:center;line-height:18px;font-size:10px;font-weight:800;color:#06121f}
      .fmz-mv.up .fmz-mv-n{background:#34d399}
      .fmz-mv.down .fmz-mv-n{background:#f87171}
      .fmz-mv-d{flex:1 1 auto;min-width:0}
      .fmz-mv.up .fmz-mv-d{color:#6ee7b7}
      .fmz-mv.down .fmz-mv-d{color:#fca5a5}
      .fmz-mv-t{flex:0 0 auto;font-size:10.5px;color:#94a3b8;white-space:nowrap}
      .fmz-mv-parts{margin-top:3px;display:flex;flex-direction:column;gap:1px;font-size:11.5px;color:#cbd5e1}
      .fmz-mv-parts .pos{color:#6ee7b7;font-weight:700}
      .fmz-mv-parts .neg{color:#fca5a5;font-weight:700}
      .fmz-mv-tdc{margin-top:2px;font-size:10.5px;color:#94a3b8}
      .fmz-rk{font-weight:400}
      .fmz-rk-G{color:#1de98b}
      .fmz-rk-P{color:#ffa726}
      .fmz-rk-C{color:#ff4d3a}
      .fmz-rk-R{color:#9ca3af;font-weight:400}
      .fmz-pl-link{cursor:pointer;text-decoration:underline dotted rgba(148,163,184,.65);text-underline-offset:2px}
      .fmz-pl-link:active{opacity:.7}
      .fmz-ap-tabs{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0}
      .fmz-ap-row{margin:8px 0}
      .fmz-ap-label{display:flex;justify-content:space-between;gap:8px;font-size:12px;color:#e2e8f0;margin-bottom:3px}
      .fmz-ap-track{height:10px;border-radius:5px;background:rgba(148,163,184,.18);overflow:hidden}
      .fmz-ap-bar{height:100%;border-radius:5px}
      .fmz-ap-period{display:flex;gap:6px;margin:0 0 8px}
      .fmz-ap-per{
        flex:1;background:rgba(9,15,28,.9) !important;color:#94a3b8 !important;
        border:1px solid rgba(56,189,248,.2);border-radius:8px;padding:6px 8px;
        cursor:pointer;font-size:11px;font-weight:700;text-align:center;
      }
      .fmz-ap-per.active{background:rgba(8,145,178,.32) !important;color:#ecfeff !important;border-color:#22d3ee}
      .fmz-tdc-chart{margin:6px 0 2px;border:1px solid rgba(56,189,248,.24);border-radius:10px;background:rgba(9,15,28,.9);padding:4px 2px 0}
      .fmz-tdc-tip{font-size:11px;color:#cbd5e1;text-align:center;min-height:16px;margin:3px 0 8px}
      .fmz-ap-open{display:block;width:100%;margin:8px 0;padding:8px 10px;border:1px solid rgba(56,189,248,.45);border-radius:10px;background:rgba(14,116,144,.35);color:#e0f2fe;font-size:13px;font-weight:700;cursor:pointer}
      .fmz-gb-summary{
        background:rgba(9,15,28,.9);border:1px solid rgba(56,189,248,.24);border-radius:10px;
        padding:8px 9px;margin-bottom:7px;font-size:11px;line-height:1.55;color:#cbd5e1;
      }
      .fmz-gb-tabs{
        display:flex;gap:6px;margin-bottom:10px;
      }
      .fmz-gb-tab{
        flex:1;background:rgba(9,15,28,.9) !important;color:#94a3b8 !important;
        border:1px solid rgba(56,189,248,.2);border-radius:8px;padding:7px 8px;
        cursor:pointer;font-size:11px;font-weight:700;text-align:center;
        transition:background-color .14s ease,border-color .14s ease,color .14s ease;
      }
      .fmz-gb-tab.active{
        background:rgba(8,145,178,.32) !important;color:#ecfeff !important;
        border-color:#22d3ee;
      }
      /* Onglets et filtres : même hauteur, largeur égale, centrés, insensibles au CSS du jeu */
      .fmz-gb-tabs, .fmz-gb-filters{
        display:flex !important;flex-direction:row !important;align-items:stretch !important;
        gap:6px !important;width:100% !important;margin:0 0 10px 0 !important;padding:0 !important;
      }
      .fmz-gb-tab, .fmz-gb-filter-btn{
        flex:1 1 0 !important;min-width:0 !important;width:auto !important;
        height:34px !important;min-height:34px !important;max-height:34px !important;
        margin:0 !important;padding:0 8px !important;box-sizing:border-box !important;
        display:flex !important;align-items:center !important;justify-content:center !important;
        font:inherit;font-size:12px !important;font-weight:700 !important;line-height:1 !important;
        text-align:center !important;white-space:nowrap !important;overflow:hidden;text-overflow:ellipsis;
        border-radius:8px !important;vertical-align:top;
        -webkit-appearance:none;appearance:none;
      }

      /* ---- Ergonomie : ce qui se touche a l'air touchable ---- */
      #fmz-gb-root, #fmz-gb-left-dock{-webkit-tap-highlight-color:transparent}
      .fmz-gb-fab, .fmz-gb-btn, .fmz-gb-tab, .fmz-gb-filter-btn{
        transition:transform .08s ease,background-color .14s ease,border-color .14s ease,color .14s ease;
      }
      .fmz-gb-fab:active, .fmz-gb-btn:active, .fmz-gb-tab:active, .fmz-gb-filter-btn:active{transform:scale(.96)}
      .fmz-gb-dock .fmz-gb-fab{
        position:relative;min-height:36px;
        box-shadow:0 4px 12px rgba(0,0,0,.45), inset 0 -2px 0 rgba(255,255,255,.08);
      }
      .fmz-gb-dock .fmz-gb-fab::before{
        content:"▴";position:absolute;top:-10px;left:50%;transform:translateX(-50%);
        font-size:10px;line-height:1;color:#67e8f9;opacity:.9;pointer-events:none;
      }
      .fmz-gb-dock .fmz-gb-fab.active::before{content:"▾"}
      .fmz-gb-btn{min-height:30px;padding:5px 10px}
      .fmz-gb-head{flex-wrap:wrap}
      .fmz-gb-head-actions{margin-left:auto}
      .fmz-gb-hint{font-size:11px;color:#94a3b8;margin:0 0 6px 2px}
      .fmz-gb-sec-title{cursor:pointer}
      /* Onglets des stats : défilables, avec un dégradé qui montre qu'il y a une suite */
      .fmz-ap-tabs{
        overflow-x:auto !important;overflow-y:hidden !important;scrollbar-width:none;-webkit-overflow-scrolling:touch;
        -webkit-mask-image:linear-gradient(to right,#000 calc(100% - 30px),transparent);
        mask-image:linear-gradient(to right,#000 calc(100% - 30px),transparent);
      }
      .fmz-ap-tabs::-webkit-scrollbar{display:none}
      .fmz-ap-tabs.fmz-at-end{-webkit-mask-image:none;mask-image:none}
      .fmz-ap-tabs .fmz-gb-tab{
        flex:0 0 auto !important;min-width:92px !important;padding:0 12px !important;
        overflow:visible !important;text-overflow:clip !important;
      }
      /* Mini-guide de premier lancement */
      @keyframes fmzGuidePulse{
        0%,100%{box-shadow:0 0 0 2px rgba(34,211,238,.9),0 0 10px rgba(34,211,238,.5)}
        50%{box-shadow:0 0 0 4px rgba(34,211,238,.55),0 0 18px rgba(34,211,238,.8)}
      }
      #fmz-gb-guide-ring{position:fixed;z-index:10001;pointer-events:none;border-radius:999px;animation:fmzGuidePulse 1.3s infinite ease-in-out}
      #fmz-gb-guide{
        position:fixed;left:10px;right:10px;bottom:74px;z-index:10002;max-width:380px;margin:0 auto;box-sizing:border-box;
        background:rgba(13,20,36,.98);color:#e2e8f0;border:1px solid rgba(56,189,248,.5);border-radius:14px;
        padding:12px 14px;font:12px/1.5 system-ui,-apple-system,"Segoe UI",Roboto,Arial,sans-serif;
        box-shadow:0 10px 30px rgba(0,0,0,.55);
      }
    `;
    (document.head || document.body).appendChild(style);
  }

  function renderSyncStatusHtml() {
    const st = String(syncStatus.state || "idle");
    return `<span class="fmz-gb-sync-badge ${esc(st)}">${esc(syncStatus.label)}</span>`;
  }

  function ensureContainersAttached() {
    if (!document.body) return false;

    let leftDock = document.getElementById("fmz-gb-left-dock");
    if (!leftDock) {
      leftDock = document.createElement("div");
      leftDock.id = "fmz-gb-left-dock";
      document.body.appendChild(leftDock);
    } else if (!document.body.contains(leftDock)) {
      document.body.appendChild(leftDock);
    }

    let root = document.getElementById("fmz-gb-root");
    if (!root) {
      root = document.createElement("div");
      root.id = "fmz-gb-root";
      document.body.appendChild(root);
    } else if (!document.body.contains(root)) {
      document.body.appendChild(root);
    }

    ensureImportToastContainer();

    return true;
  }

  // ---- Panneaux : ils ne doivent jamais dépasser de l'écran, ni passer sous l'en-tête fixe du jeu ----
  // 100vh vaut la hauteur « barre d'adresse masquée » sur Android : trop grand, le haut du panneau sortait de l'écran.
  // On mesure donc l'espace réellement libre : du bas du panneau (ancré au-dessus des boutons) jusqu'à l'en-tête du jeu.
  function getTopObstructionPx() {
    try {
      const vv = window.visualViewport;
      const vw = (vv && vv.width) || window.innerWidth;
      const vh = (vv && vv.height) || window.innerHeight;
      let bottom = 0;
      const seen = new Set();
      [0.15, 0.5, 0.85].forEach((fx) => {
        const els = document.elementsFromPoint(Math.round(vw * fx), 3) || [];
        els.forEach((el) => {
          if (!el || seen.has(el) || !el.closest) return;
          seen.add(el);
          if (el.closest("#fmz-gb-root, #fmz-gb-left-dock, #fmz-gb-auth, #fmz-gb-guide, #fmz-armee-badge-wrap")) return;
          for (let n = el; n && n !== document.body && n !== document.documentElement; n = n.parentElement) {
            const pos = getComputedStyle(n).position;
            if (pos === "fixed" || pos === "sticky") {
              const r = n.getBoundingClientRect();
              if (r.top <= 6 && r.bottom > 0 && r.width >= vw * 0.5 && r.bottom <= vh * 0.3) bottom = Math.max(bottom, r.bottom);
              break;
            }
          }
        });
      });
      return Math.ceil(bottom);
    } catch (e) {
      return 0;
    }
  }

  let lastTopObstruction = 0;
  function fitGlobalCards() {
    try {
      const vv = window.visualViewport;
      const vh = (vv && vv.height) || window.innerHeight;
      // Barre du jeu : si la détection échoue ponctuellement (0), on garde la dernière valeur connue
      const ob = getTopObstructionPx();
      if (ob > 0) lastTopObstruction = ob;
      const topEdge = (vv ? vv.offsetTop : 0) + Math.max(ob, lastTopObstruction) + 8;
      document.querySelectorAll("#fmz-gb-root > #fmz-gb-card, #fmz-gb-left-dock > #fmz-gb-card").forEach((card) => {
        let top = null;
        let maxH;
        if (card.classList.contains("fmz-player-page")) {
          // Fiche joueur : ancrée en haut, on la descend sous l'en-tête et on garde son bas au même endroit
          top = Math.max(64, topEdge);
          // Le bas de la fiche s'arrête au-dessus de la barre d'onglets, mesurée en vrai (hauteur variable selon l'écran)
          let barTop = vh - 62;
          document.querySelectorAll("#fmz-gb-root > .fmz-gb-dock:last-child, #fmz-gb-left-dock > .fmz-gb-dock:last-child").forEach((b) => {
            const bt = b.getBoundingClientRect().top;
            if (bt > 0 && bt < barTop) barTop = bt;
          });
          maxH = Math.max(160, Math.floor(barTop - top - 8));
        } else {
          // Autres panneaux : ancrés en bas (leur bas ne dépend pas de leur hauteur), on limite la hauteur jusqu'à l'en-tête
          const r = card.getBoundingClientRect();
          if (!r.height) return;
          maxH = Math.max(140, Math.floor(r.bottom - topEdge));
        }
        if (top !== null && card.style.top !== top + "px") card.style.top = top + "px";
        if (card.style.maxHeight !== maxH + "px") card.style.maxHeight = maxH + "px";
        // Contrôle final : si le haut du panneau dépasse encore sous la barre (marges, badge…), on réduit d'autant
        if (!card.classList.contains("fmz-player-page")) {
          const over = Math.ceil(topEdge - card.getBoundingClientRect().top);
          if (over > 0) card.style.maxHeight = Math.max(140, maxH - over) + "px";
        }
      });
    } catch (e) {}
  }

  let fitCardsTimer = 0;
  function scheduleFitCards() {
    fitGlobalCards();
    if (fitCardsTimer) return;
    fitCardsTimer = setTimeout(() => {
      fitCardsTimer = 0;
      fitGlobalCards();
    }, 250);
  }
  try {
    window.addEventListener("resize", scheduleFitCards, { passive: true });
    window.addEventListener("scroll", scheduleFitCards, { passive: true });
    setInterval(() => { if (!document.hidden) fitGlobalCards(); }, 1500);
    window.addEventListener("orientationchange", scheduleFitCards);
    if (window.visualViewport) window.visualViewport.addEventListener("resize", scheduleFitCards);
  } catch (e) {}

  function buildUpdateLinkHtml() {
    const updateClass = updateAvailableInfo.available ? "fmz-gb-fab update needs-update" : "fmz-gb-fab update";
    const updateTitle = updateAvailableInfo.available
      ? `Mise à jour disponible : v${updateAvailableInfo.remoteVersion} (cliquer pour installer)`
      : `Script à jour (v${SCRIPT_VERSION}) · cliquer pour vérifier`;
    const updateLabel = updateAvailableInfo.available
      ? `⬆️ MAJ v${esc(updateAvailableInfo.remoteVersion)}`
      : `⬆️ v${esc(SCRIPT_VERSION)}`;
    return `<a class="${updateClass}" href="${esc(SHORTCUT_LINKS.scriptUpdateUrl)}" target="_blank" rel="noopener noreferrer" title="${esc(updateTitle)}"><span>${updateLabel}</span></a>`;
  }

  function renderSectionBlock(key, title, count, bodyHtml, extraClass = "", collapsed = false) {
    return `
      <div class="fmz-gb-sec ${extraClass} ${collapsed ? "collapsed" : ""}" data-sec="${esc(key)}">
        <div class="fmz-gb-sec-title" data-toggle-sec="${esc(key)}">
          <span><span class="fmz-gb-sec-arrow">${collapsed ? "▸" : "▾"}</span>${title}</span>
          <span>${count}</span>
        </div>
        <div class="fmz-gb-sec-body"><div class="fmz-gb-sec-inner">${bodyHtml}</div></div>
      </div>
    `;
  }

  function sanitizeRankingItems(rawList, fallbackPlayers) {
    const cleaned = [];
    const seen = new Set();

    if (Array.isArray(rawList)) {
      for (const item of rawList) {
        if (!item || typeof item !== "object") continue;
        const pName = canonName(String(item.name || item.pseudo || item.player || "").trim());
        if (!isCleanPlayerName(pName)) continue;
        if (!isKnownAllianceMemberName(pName)) continue;
        const pVal = item.tdc ?? item.terrain ?? item.value ?? item.score ?? 0;
        const numVal = parseLeadingFrNumber(pVal);
        if (numVal !== null && numVal > 0) {
          const key = normalizePseudo(pName);
          if (!seen.has(key)) {
            seen.add(key);
            cleaned.push({ key, name: pName, tdc: Math.floor(numVal) });
          }
        }
      }
    }

    if (cleaned.length > 0) {
      return cleaned.sort((a, b) => b.tdc - a.tdc);
    }

    return (fallbackPlayers || []).map((p) => ({
      key: normalizePseudo(p.name),
      name: playerDisplayName(p.name),
      tdc: Math.floor(Number(p.tdc) || 0)
    }));
  }

  function buildStatsBubbleHtml(devUser, now, collapsedMap) {
    const stats = readAllianceStats();
    const meKey = normalizePseudo(devUser);
    const tdcMap = readAllianceTdcMap();
    const knownKeys = getKnownAllianceKeys();
    const playersFromMap = Object.entries(tdcMap)
      .filter(
        ([k, v]) =>
          k &&
          !k.startsWith("_") &&
          knownKeys.has(normalizePseudo((v && v.pseudo) || k)) &&
          v &&
          typeof v.tdc === "number" &&
          v.tdc > 0 &&
          isCleanPlayerName(v.pseudo)
      )
      .map(([, v]) => ({
        key: normalizePseudo(playerDisplayName(v.pseudo)),
        name: canonName(v.pseudo),
        tdc: Math.floor(v.tdc)
      }))
      .sort((a, b) => b.tdc - a.tdc);

    const rawRanking =
      (stats && Array.isArray(stats.topPlayers) && stats.topPlayers) ||
      (stats && Array.isArray(stats.ranking) && stats.ranking) ||
      (stats && Array.isArray(stats.items) && stats.items) ||
      [];

    // Scan de la page Membres récent : ses chiffres priment sur les stats partagées (potentiellement plus anciennes)
    const freshLocalScan = Object.values(tdcMap).some(
      (v) => v && v.source === "alliance_page" && now - Number(v.updatedAt || 0) < 10 * 60 * 1000
    );
    // Le classement = TOUS les membres connus : joueurs lus sur la page Membres / reçus du Worker (playersFromMap),
    // complétés par les stats partagées. Avant, des stats distantes incomplètes (un seul joueur) masquaient les autres.
    const baseRanking = sanitizeRankingItems(freshLocalScan ? [] : rawRanking, playersFromMap);
    const rankingByKey = new Map();
    baseRanking.forEach((it) => rankingByKey.set(it.key || normalizePseudo(it.name), it));
    playersFromMap.forEach((p) => {
      const k = p.key || normalizePseudo(p.name);
      const cur = rankingByKey.get(k);
      if (!cur || freshLocalScan) rankingByKey.set(k, { key: k, name: p.name, tdc: p.tdc });
    });
    const rankingList = Array.from(rankingByKey.values()).sort((a, b) => b.tdc - a.tdc);

    const rankingHintHtml = rankingList.length
      ? `<div class="fmz-gb-hint">👆 Touche un joueur pour ouvrir sa fiche</div>`
      : "";
    const rankingHtml = !rankingList.length
      ? `<div class="fmz-gb-empty">Aucun classement ${OWN_ALLIANCE_TAG} disponible (ouvre la page Membres).</div>`
      : `<div class="fmz-en-travel">` + rankingList
          .map((item, idx) => {
            const pKey = item.key || normalizePseudo(item.name);
            const isMe = pKey === meKey;
            const ev = evaluateTargetAttackability(item.name, devUser, now);
            const dotClass = isMe ? "na" : (ev.safeToAttack === true ? "ok" : (ev.safeToAttack === false ? "no" : "na"));
            const dotTitle = isMe ? "Ton compte" : (ev.safeReason || "Vérification impossible");
            const pres = presenceHtml(item.name);
            return `
              <button class="fmz-en-tr fmz-en-tr-btn${isMe ? " me" : ""}" data-dashboard-player="${esc(pKey)}" type="button" title="Ouvrir la fiche de ${esc(item.name)}">
                <span class="fmz-gb-safe-dot ${dotClass}" style="flex:none" aria-label="${esc(dotTitle)}" title="${esc(dotTitle)}"></span>
                <span class="fmz-en-tr-n"><b>${idx + 1}.</b> ${pnHtml(item.name)}${pres ? `<span style="display:block">${pres}</span>` : ""}</span>
                <span class="fmz-en-tr-t"><b>${formatNumber(item.tdc)}</b> <span class="fmz-en-eta">cm²</span> <span class="fmz-en-eta">›</span></span>
              </button>`;
          })
          .join("") + `</div>`;

    const legendRow = (cls, text) =>
      `<div class="fmz-gb-row" style="display:flex;gap:10px;align-items:center"><span class="fmz-gb-safe-dot ${cls}" style="flex:none"></span><span>${text}</span></div>`;

    return `
      <div class="fmz-gb-head">
        <b>📊 Tableau de bord ${OWN_ALLIANCE_TAG} · ${esc(devUser)}</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-refresh" class="fmz-gb-btn" type="button" title="Rafraîchir maintenant">🔄</button>
          <button id="fmz-gb-st-close" class="fmz-gb-btn" type="button" title="Réduire">Réduire ▾</button>
        </div>
      </div>

      <div class="fmz-gb-summary" style="display:flex;flex-direction:column;gap:6px">
        ${legendRow("ok", "<b>Bulle verte</b> = attaque possible")}
        ${legendRow("no", "<b>Bulle rouge</b> = attaque échouée <span style=\"color:#94a3b8\">(hors 50–300 % maintenant ou à l'arrivée)</span>")}
      </div>


      <div class="fmz-gb-status-bar">
        ${renderSyncStatusHtml()}
        <a class="fmz-gb-link" href="${esc(SHORTCUT_LINKS.membersUrl)}">📋 Membres ${OWN_ALLIANCE_TAG}</a>
      </div>

      <button id="fmz-gb-ap-open" class="fmz-ap-open" type="button">📈 Stats alliance ›</button>

      ${renderSectionBlock(
        "st_ranking",
        "🏆",
        rankingList.length,
        rankingHintHtml + rankingHtml,
        "out",
        !!collapsedMap.st_ranking
      )}
    `;
  }

  // Carte de chasse unique (Dôme + fiche joueur) : TDC actuel, à l'arrivée, vols d'ici là.
  function renderHuntCardHtml(h, now, compact = false) {
    const leftSec = Math.max(0, Math.ceil((Number(h.arrivalAt || 0) - now) / 1000));
    const player = playerDisplayName(h.player || getDevUser());
    const playerKey = normalizePseudo(player);
    const gain = Math.max(0, Number(h.area) || 0);
    const arrivalAt = Number(h.arrivalAt || 0);

    const sim = getTdcChains();
    const entry = sim.hunts.get(String(h.sig || h.id));
    const baseNow = getPlayerTdc(player);
    const beforeHunt = entry && entry.before > 0 ? entry.before : (baseNow > 0 ? baseNow : null);
    const afterHunt = beforeHunt != null ? beforeHunt + gain : null;

    let stolen = 0, stolenCount = 0, won = 0, wonCount = 0;
    sim.attacks.forEach((ev) => {
      if (!ev || ev.willFail || !(ev.taken > 0)) return;
      if (Number(ev.item.arrivalAt || 0) > arrivalAt) return;
      if (normalizePseudo(ev.item.target) === playerKey) { stolen += ev.taken; stolenCount++; }
      else if (normalizePseudo(ev.item.attacker) === playerKey) { won += ev.taken; wonCount++; }
    });

    const arrivalTxt = h.arrivalLabel
      ? esc(h.arrivalLabel)
      : new Date(arrivalAt || now).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

    const badges = [];
    if (baseNow > 0 && beforeHunt != null && beforeHunt !== baseNow) {
      badges.push(formatTdcChangeBadge("D'ici l'arrivée", baseNow, beforeHunt, beforeHunt - baseNow));
    }
    if (beforeHunt != null) {
      badges.push(formatTdcChangeBadge("Chasse", beforeHunt, afterHunt, gain));
    }
    const tdcBlock = badges.length
      ? `<div class="fmz-gb-tdc-line">${badges.join("")}</div>`
      : `<div class="fmz-gb-sub">TDC non chargé · <a class="fmz-gb-link" href="${esc(SHORTCUT_LINKS.membersUrl)}">ouvrir Membres</a></div>`;

    const notes = [];
    if (!compact && baseNow > 0) notes.push(`TDC actuel : ${formatNumber(baseNow)} cm²`);
    if (stolen > 0) notes.push(`<span style="color:#fca5a5">Volé d'ici l'arrivée : -${formatNumber(stolen)} cm² (${stolenCount} attaque${stolenCount > 1 ? "s" : ""})</span>`);
    else if (!compact && baseNow > 0) notes.push("Aucun vol prévu d'ici l'arrivée");
    if (won > 0) notes.push(`<span style="color:#6ee7b7">Gagné en attaquant : +${formatNumber(won)} cm² (${wonCount})</span>`);
    if (!compact && afterHunt != null) notes.push(`<b>TDC à l'arrivée : ${formatNumber(afterHunt)} cm²</b>`);

    return `
      <div class="fmz-gb-row${compact ? " hunt" : ""}">
        <div class="fmz-gb-row-top">
          <span>🏹 <b>${pnLinkHtml(player)}</b> · +${formatNumber(gain)} cm²</span>
          <span class="fmz-gb-cd" data-cd="${arrivalAt}">${formatDuration(leftSec)}</span>
        </div>
        <div class="fmz-gb-sub">🕒 ${arrivalTxt}</div>
        ${tdcBlock}
        ${notes.map((n) => `<div class="fmz-gb-sub">${n}</div>`).join("")}
      </div>
    `;
  }

  // Carte d'attaque unique, utilisée dans tous les menus (Attaques, Dôme, fiche joueur).
  function renderAttackCardHtml(a, now, devUser) {
    const leftSec = Math.max(0, Math.ceil((Number(a.arrivalAt || 0) - now) / 1000));
    const isCritical = leftSec <= 15 * 60;
    const isWarn = leftSec <= 30 * 60;
    const urgencyClass = isCritical ? "critical" : isWarn ? "warn" : "";
    const isMeTarget = samePseudo(a.target, devUser);

    const atkClean = playerDisplayName(a.attacker || "Inconnu");
    const defClean = playerDisplayName(a.target || "?");
    const atkLabel = pnLinkHtml(atkClean);
    const defLabel = isMeTarget
      ? `<span style="color:#fca5a5;font-weight:700">${pnLinkHtml(defClean)}</span>`
      : `<b>${pnLinkHtml(defClean)}</b>`;

    const sentAnts = getAttackSentAnts(a);
    const atkTdc = getAttackerTdcSummary(a);
    const defTdc = getAttackTdcSummary(a);
    const willFail = defTdc.willFail;

    const arrivalTxt = a.arrivalLabel
      ? esc(a.arrivalLabel)
      : new Date(Number(a.arrivalAt || now)).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });

    const badges = [];
    if (atkTdc.hasTdc) {
      const atkAfter = !willFail && atkTdc.taken > 0 ? atkTdc.afterTdc : atkTdc.beforeTdc;
      const atkDelta = !willFail && atkTdc.taken > 0 ? atkTdc.taken : 0;
      badges.push(formatTdcChangeBadge(atkClean, atkTdc.beforeTdc, atkAfter, atkDelta));
    }
    if (defTdc.hasTdc) {
      const defAfter = !willFail && defTdc.taken > 0 ? defTdc.afterTdc : defTdc.beforeTdc;
      const defDelta = !willFail && defTdc.taken > 0 ? -defTdc.taken : 0;
      badges.push(formatTdcChangeBadge(defClean, defTdc.beforeTdc, defAfter, defDelta));
    }

    const tdcBlock = badges.length
      ? `<div class="fmz-gb-tdc-line">${badges.join("")}</div>`
      : `<div class="fmz-gb-sub">TDC non chargé · <a class="fmz-gb-link" href="${esc(SHORTCUT_LINKS.membersUrl)}">ouvrir Membres</a></div>`;

    let detailNote = "";
    if (willFail) {
      detailNote = `<div class="fmz-gb-fail">⚠️ Hors 50%–300% (0 cm²) : ${esc(defTdc.failReason)}</div>`;
    } else if (defTdc.hasTdc && defTdc.taken > 0) {
      const ratioTxt = defTdc.ratioPct != null ? ` · ${defTdc.ratioPct}%` : "";
      detailNote = `<div class="fmz-gb-sub">Prise max : ${formatNumber(defTdc.taken)} cm²${ratioTxt}</div>`;
    }

    const antsTxt = sentAnts > 0 ? `🐜 ${formatNumber(sentAnts)}` : "🐜 effectif ?";

    return `
      <div class="fmz-gb-row ${isWarn ? "soon" : ""} ${isMeTarget ? "targeted-me" : ""} ${willFail ? "will-fail" : ""}">
        <div class="fmz-gb-row-top">
          <span>${willFail ? "⚠️" : isCritical ? "🚨" : "⚔️"} <b>${atkLabel}</b> → ${defLabel}</span>
          <span class="fmz-gb-cd ${urgencyClass}" data-cd="${a.arrivalAt}">${formatDuration(leftSec)}</span>
        </div>
        <div class="fmz-gb-sub">🕒 ${arrivalTxt} · ${antsTxt}${a.targetKind ? ` · ${esc(a.targetKind)}` : ""}</div>
        ${tdcBlock}
        ${detailNote}
      </div>
    `;
  }

  // ---------- Menu « Ennemis » ----------
  let enemyUiMsg = "";
  let enemyUiBusy = false;
  let enemyDraft = { name: "", x: "", y: "" };

  function enemiesSig(now) {
    return getEnemies().map((e) => {
      const atk = getAttacksOnEnemy(e, now).map((a) => String(a.sig || a.id) + "@" + a.arrivalAt).join(",");
      const ev = evaluateTargetAttackability(e.name, getDevUser(), now);
      return `${normalizePseudo(e.name)}:${e.x}:${e.y}:${e.tdc || 0}:${e.tdcAt || 0}:${ev.safeToAttack}:${ev.arrivalRatioPct}:${atk}:${now - Number(e.tdcAt || 0) > ENEMY_TDC_STALE_MS}:${getEnemyAttackerRows(e, now).map((r) => normalizePseudo(r.name) + r.ok + r.pct).join(",")}`;
    }).join(";") + "|" + Object.keys(allianceCfg.coords || {}).length + "|" + enemyUiMsg + "|" + (enemyUiBusy ? 1 : 0);
  }

  function countAttacksOnEnemies(now) {
    return getEnemies().reduce((t, e) => t + getAttacksOnEnemy(e, now).length, 0);
  }

  function renderEnemyAttackCardHtml(a, now) {
    const leftSec = Math.max(0, Math.ceil((Number(a.arrivalAt || 0) - now) / 1000));
    const urgency = leftSec <= 15 * 60 ? "critical" : leftSec <= 30 * 60 ? "warn" : "";
    const arrivalTxt = a.arrivalLabel
      ? esc(a.arrivalLabel)
      : new Date(Number(a.arrivalAt || now)).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" });
    const ants = getAttackSentAnts(a);
    return `
      <div class="fmz-gb-row ${leftSec <= 30 * 60 ? "soon" : ""}">
        <div class="fmz-gb-row-top">
          <span>⚔️ <b>${pnLinkHtml(playerDisplayName(a.attacker || "Inconnu"))}</b> → <b style="color:#fca5a5">${pnLinkHtml(playerDisplayName(a.target || "?"))}</b></span>
          <span class="fmz-gb-cd ${urgency}" data-cd="${a.arrivalAt}">${formatDuration(leftSec)}</span>
        </div>
        <div class="fmz-gb-sub">🕒 ${arrivalTxt} · ${ants > 0 ? "🐜 " + formatNumber(ants) : "🐜 effectif ?"}${a.targetKind ? ` · ${esc(a.targetKind)}` : ""}</div>
      </div>`;
  }

  const ENEMY_TDC_STALE_MS = 3 * 60 * 60 * 1000;
  const enemyRowsCache = new Map();

  // Membres avec leur statut 50–300 % : ceux qui peuvent attaquer en premier, puis par temps de trajet
  function getEnemyAttackerRows(enemy, now) {
    const key = [enemy.name, enemy.x, enemy.y, enemy.tdc || 0].join("|");
    const hit = enemyRowsCache.get(key);
    if (hit && now - hit.at < 15000) return hit.rows;
    const rank = (v) => (v === true ? 0 : v === false ? 2 : 1);
    const rows = getEnemyTravelRows(enemy).map((r) => {
      const ev = evaluateTargetAttackability(enemy.name, r.name, now);
      return { ...r, ok: ev.safeToAttack, pct: ev.arrivalRatioPct, why: ev.safeReason };
    }).sort((a, b) => rank(a.ok) - rank(b.ok));
    enemyRowsCache.set(key, { at: now, rows });
    return rows;
  }

  function renderEnemyTravelHtml(enemy, now) {
    const rows = getEnemyAttackerRows(enemy, now);
    if (!rows.length) return `<div class="fmz-gb-empty">Aucun membre connu (ouvre la page Membres).</div>`;
    const me = normalizePseudo(getDevUser());
    return `<div class="fmz-en-travel">` + rows.map((r) => {
      const isMe = normalizePseudo(r.name) === me;
      const vaTxt = r.va != null ? `VA ${r.va}` : `<span title="Vitesse d'attaque inconnue : temps calculé avec VA 0 (maximum)">VA ?</span>`;
      const timeTxt = r.seconds != null
        ? `<b>${formatDuration(r.seconds)}</b> <span class="fmz-en-eta">→ ${new Date(now + r.seconds * 1000).toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}</span>`
        : `<span class="fmz-en-eta">coordonnées inconnues</span>`;
      return `<div class="fmz-en-tr ${isMe ? "me" : ""}"><span class="fmz-gb-safe-dot ${r.ok === true ? "ok" : r.ok === false ? "no" : "na"}" style="flex:none" title="${esc(r.why || "")}"></span><span class="fmz-en-tr-n">${pnLinkHtml(r.name)}${r.pct != null ? ` <span class="fmz-en-eta">${r.pct}%</span>` : ""}</span><span class="fmz-en-tr-va">${vaTxt}</span><span class="fmz-en-tr-t">${timeTxt}</span></div>`;
    }).join("") + `</div><div class="fmz-gb-sub">Temps d'attaque si lancée maintenant (→ heure d'arrivée), calculé avec la vitesse d'attaque de chaque membre.</div>`;
  }

  function buildEnemiesBubbleHtml(devUser, now, collapsedMap) {
    const enemies = getEnemies().slice().sort((a, b) => getAttacksOnEnemy(b, now).length - getAttacksOnEnemy(a, now).length || a.name.localeCompare(b.name, "fr"));
    const admin = isEnemyAdmin();
    let h = `
      <div class="fmz-gb-head">
        <b>🎯 Ennemis</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-en-close" class="fmz-gb-btn" type="button" title="Réduire">Réduire ▾</button>
        </div>
      </div>`;
    if (admin) {
      h += `
        <div class="fmz-en-add">
          <div class="fmz-gb-sub" style="margin-top:0">➕ Ajouter un ennemi <span style="opacity:.7">(réservé à ${esc(DEFAULT_DEV_USER)})</span></div>
          <div class="fmz-en-add-row">
            <input id="fmz-en-name" class="fmz-gb-account-input" type="text" maxlength="40" placeholder="Pseudo" autocomplete="off" value="${esc(enemyDraft.name)}">
            <input id="fmz-en-x" class="fmz-gb-account-input fmz-en-c" type="number" min="0" max="1000" step="1" placeholder="x (auto)" value="${esc(enemyDraft.x)}">
            <input id="fmz-en-y" class="fmz-gb-account-input fmz-en-c" type="number" min="0" max="1000" step="1" placeholder="y (auto)" value="${esc(enemyDraft.y)}">
            <button id="fmz-en-add-btn" class="fmz-gb-btn primary" type="button" ${enemyUiBusy ? "disabled" : ""}>Ajouter</button>
          </div>
        </div>`;
    }
    if (enemyUiMsg) h += `<div class="fmz-gb-sub fmz-en-msg">${esc(enemyUiMsg)}</div>`;
    if (!enemies.length) {
      h += `<div class="fmz-gb-empty">Aucun ennemi enregistré${admin ? "" : ` (seul ${esc(DEFAULT_DEV_USER)} peut en ajouter)`}.</div>`;
      return h;
    }
    enemies.forEach((en) => {
      const k = normalizePseudo(en.name);
      const atks = getAttacksOnEnemy(en, now);
      const atkHtml = atks.length
        ? atks.map((a) => renderEnemyAttackCardHtml(a, now)).join("")
        : `<div class="fmz-gb-empty">Aucune attaque en cours sur ${esc(en.name)}.</div>`;
      const ev = evaluateTargetAttackability(en.name, devUser, now);
      const dotClass = ev.safeToAttack === true ? "ok" : (ev.safeToAttack === false ? "no" : "na");
      const dotTitle = !en.tdc ? "TDC inconnu : consulte sa page profil" : (ev.safeReason || "Vérification impossible");
      const dotHtml = `<span class="fmz-gb-safe-dot ${dotClass}" style="display:inline-block;vertical-align:middle;margin-right:5px" aria-label="${esc(dotTitle)}" title="${esc(dotTitle)}"></span>`;
      const tdcHtml = en.tdc
        ? `<b>${formatNumber(en.tdc)}</b> cm²${en.tdcAt ? ` <span style="opacity:.7">(relevé ${esc(stockAgoLabel(en.tdcAt, now))})</span>` : ""}`
        : `<span style="opacity:.7">inconnu (consulte sa page profil)</span>`;
      const stale = !!en.tdc && now - Number(en.tdcAt || 0) > ENEMY_TDC_STALE_MS;
      const profileLink = `<a class="fmz-gb-link" href="/Membre.php?Pseudo=${encodeURIComponent(en.name)}">Actualiser sur son profil ›</a>`;
      const staleHtml = stale
        ? `<div class="fmz-gb-sub" style="color:#fb923c">⚠️ TDC relevé il y a plus de 3 h, bulles peu fiables. ${profileLink}</div>`
        : (!en.tdc ? `<div class="fmz-gb-sub">${profileLink}</div>` : "");
      const rangeHtml = ev.arrivalAttackable === true && ev.safeToAttack === true
        ? `<b style="color:#6ee7b7">✓ Attaquable</b> (${ev.arrivalRatioPct}% à l'arrivée)`
        : ev.safeToAttack === false
          ? `<b style="color:#fca5a5">✕ Non attaquable</b> (${ev.ratioPct}% maintenant, ${ev.arrivalRatioPct != null ? ev.arrivalRatioPct + "%" : "?"} à l'arrivée)`
          : `<span style="opacity:.7">${esc(!en.tdc ? "TDC inconnu" : ev.arrivalReason)}</span>`;
      const body = `
        <div class="fmz-gb-sub" style="margin-top:0">🌿 TDC : ${tdcHtml}</div>
        <div class="fmz-gb-sub">${dotHtml}${rangeHtml}</div>
        ${staleHtml}
        <div class="fmz-gb-sub">📍 Coordonnées : <b>${en.x} : ${en.y}</b>${en.addedBy ? ` · ajouté par ${esc(en.addedBy)}` : ""}</div>
        <div class="fmz-en-h">⚔️ Attaques en cours (${atks.length})</div>
        ${atkHtml}
        ${renderSectionBlock("en_tr_" + k, "⚔️ Qui peut attaquer", `${getEnemyAttackerRows(en, now).filter((r) => r.ok === true).length} 🟢`, renderEnemyTravelHtml(en, now), "in", !!collapsedMap["en_tr_" + k])}
        ${admin ? `<div class="fmz-en-del-row"><button class="fmz-gb-btn" type="button" data-en-del="${esc(en.name)}">🗑️ Retirer ${esc(en.name)}</button></div>` : ""}`;
      h += renderSectionBlock("en_" + k, `${dotHtml}${stale ? "⚠️ " : ""}${pnLinkHtml(en.name)} <span style="opacity:.7;font-weight:400">(${en.x}:${en.y})</span>`, atks.length ? `⚔️ ${atks.length}` : "0", body, atks.length ? "danger" : "", !!collapsedMap["en_" + k]);
    });
    h += `<div class="fmz-gb-sub">Les ennemis apparaissent aussi sur la carte de l'alliance (forum), avec les attaques en temps réel.</div>`;
    return h;
  }

  async function sendEnemyOp(body, okMsg) {
    if (!isEnemyAdmin() || enemyUiBusy) return;
    enemyUiBusy = true;
    enemyUiMsg = "Enregistrement…";
    renderGlobalBubble(true);
    try {
      const res = await postAllianceConfig(body);
      if (res && res.ok && res.data && "enemies" in res.data) {
        enemyUiMsg = okMsg;
        if (body.op === "addEnemy") enemyDraft = { name: "", x: "", y: "" };
      }
      else if (res && res.ok) enemyUiMsg = "⚠️ Le Worker n'est pas à jour : déploie le nouveau worker.js.";
      else enemyUiMsg = "⚠️ " + ((res && (res.error || (res.data && res.data.error))) || "Échec de l'enregistrement.");
    } catch (e) {
      enemyUiMsg = "⚠️ Échec de l'enregistrement.";
    }
    enemyUiBusy = false;
    renderGlobalBubble(true);
  }

  function handleEnemyAdd() {
    if (!isEnemyAdmin()) return;
    const nameEl = document.getElementById("fmz-en-name");
    const xEl = document.getElementById("fmz-en-x");
    const yEl = document.getElementById("fmz-en-y");
    const name = playerDisplayName(nameEl ? nameEl.value : "").replace(/[<>"]/g, "").slice(0, 40);
    const x = xEl && xEl.value !== "" ? Number(xEl.value) : NaN;
    const y = yEl && yEl.value !== "" ? Number(yEl.value) : NaN;
    enemyDraft = { name: nameEl ? nameEl.value : "", x: xEl ? xEl.value : "", y: yEl ? yEl.value : "" };
    const fail = (m) => { enemyUiMsg = "⚠️ " + m; renderGlobalBubble(true); };
    if (!name || name.length < 2) return fail("Indique le pseudo de l'ennemi.");
    if (getKnownAllianceKeys().has(normalizePseudo(name))) return fail("Ce joueur fait partie de l'alliance.");
    if (enemyUiBusy) return;
    if (xEl && yEl && xEl.value === "" && yEl.value === "") { addEnemyFromProfile(name); return; }
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x > 1000 || y > 1000) return fail("Coordonnées invalides (nombres entiers x et y).");
    const existed = !!getEnemyByName(name);
    sendEnemyOp({ op: "addEnemy", name, x, y }, existed ? `✅ Coordonnées de ${name} mises à jour.` : `✅ ${name} ajouté aux ennemis.`);
  }

  function buildAllianceBubbleHtml(devUser, now, collapsedMap) {
    const rawAttacks = getAllAllianceAttacks(now);
    const filteredAttacks = rawAttacks
      .filter((a) => {
        if (allianceAttackFilter === "incoming") return samePseudo(a.target, devUser);
        return true;
      })
      .sort((a, b) => Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0));

    // Chasses de l'alliance : mêlées aux attaques, triées par heure d'arrivée (masquées si le filtre ne garde que les attaques reçues)
    const allHunts = getAllActiveHunts(now);
    const shownHunts = allianceAttackFilter === "incoming" ? [] : allHunts;
    const timeline = filteredAttacks.map((a) => ({ at: Number(a.arrivalAt || 0), kind: "attack", item: a }))
      .concat(shownHunts.map((h) => ({ at: Number(h.arrivalAt || 0), kind: "hunt", item: h })))
      .sort((x, y) => x.at - y.at);

    const hasUrgent = filteredAttacks.some((a) => (Number(a.arrivalAt || 0) - now) <= 30 * 60 * 1000);
    const outOfRangeCount = filteredAttacks.filter((a) => getAttackTdcSummary(a).willFail).length;

    const summaryLine = timeline.length
      ? `<div class="fmz-gb-summary">⚔️ <b>${filteredAttacks.length}</b> attaque(s)${shownHunts.length ? ` · 🏹 <b>${shownHunts.length}</b> chasse(s)` : ""} affichée(s)${outOfRangeCount > 0 ? ` · <span style="color:#fbbf24;font-weight:700">${outOfRangeCount} hors plage</span>` : ""}</div>`
      : "";

    const attacksListHtml = !timeline.length
      ? `<div class="fmz-gb-empty">Aucune attaque ni chasse correspondant à ce filtre.</div>`
      : timeline
          .map((e) => (e.kind === "hunt" ? renderHuntCardHtml(e.item, now, true) : renderAttackCardHtml(e.item, now, devUser)))
          .join("");

    return `
      <div class="fmz-gb-head">
        <b>🛡️ Alliance · Attaques</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-refresh" class="fmz-gb-btn" type="button" title="Rafraîchir maintenant">🔄</button>
          <button id="fmz-gb-al-close" class="fmz-gb-btn" type="button" title="Réduire">Réduire ▾</button>
        </div>
      </div>

      <div class="fmz-gb-status-bar">
        ${renderSyncStatusHtml()}
        <a class="fmz-gb-link" href="${esc(SHORTCUT_LINKS.membersUrl)}">📋 Membres (TDC)</a>
      </div>

      ${summaryLine}

      <div class="fmz-gb-filters">
        <button class="fmz-gb-filter-btn ${allianceAttackFilter !== "incoming" ? "active" : ""}" data-al-filter="all" type="button">Tout (${rawAttacks.length + allHunts.length})</button>
      </div>

      ${renderSectionBlock(
        "al_attacks",
        "⚔️🏹 Attaques et chasses en cours",
        timeline.length,
        attacksListHtml,
        `danger ${hasUrgent ? "urgent" : ""}`,
        !!collapsedMap.al_attacks
      )}
    `;
  }

  function renderOrderCardHtml(o, devUser, now) {
    const rem = orderRemaining(o);
    const del = orderDelivered(o);
    const amount = Number(o.amount) || 0;
    const pct = amount > 0 ? Math.min(100, Math.round((del.total / amount) * 100)) : 0;
    const giver = canDeliverOrder(o, devUser);
    const receiver = isOrderReceiver(o, devUser);
    const travel = Number(o.travelSec) > 0 ? `⏱️ ${formatDuration(Number(o.travelSec))}` : "⏱️ trajet inconnu";
    const lateInfo = getOrderState(o, now);
    const isLate = lateInfo.state === "late";
    const lateTxt = isLate ? `⚠️ En retard de ${formatDuration(Math.floor(lateInfo.lateMs / 1000))} · ` : "";
    const statusText = lateTxt + (del.total > 0
      ? `Livré ${formatNumber(del.total)} (${pct}%) · Reste ${formatNumber(rem)}`
      : `À livrer : ${formatNumber(rem)} bois`);
    const progHtml = del.total > 0 ? `<div class="fmz-gb-prog"><span style="width:${pct}%"></span></div>` : "";

    const split = orderRemainingSplit(o);
    const dr = convoyDrafts[o.id] || {};
    // Par défaut : le reste à livrer, réparti selon la demande de pommes du receveur
    const wVal = dr.wood !== undefined ? Math.min(dr.wood, rem) : split.wood;
    const aVal = dr.apples !== undefined ? Math.min(dr.apples, rem) : split.apples;
    const reqLine = split.pct > 0 && rem > 0
      ? `<div class="fmz-gb-sub" style="color:#fbbf24;font-weight:700">🍎 ${receiver ? "Vous demandez" : `${pnLinkHtml(playerDisplayName(o.to))} demande`} ${split.pct} % en pommes · reste ${formatNumber(split.apples)} 🍎 + ${formatNumber(split.wood)} 🪵</div>`
      : "";
    let reqBlock = "";
    if (receiver && rem > 0 && o.status !== "done") {
      const pv = applesPctDrafts[o.id] !== undefined ? applesPctDrafts[o.id] : orderApplesPct(o);
      reqBlock = `
        <div>
          <label class="fmz-gb-lbl">🍎 Pommes demandées (% de l'envoi, 0 = tout en bois)</label>
          <input class="fmz-gb-inp" data-od-f="applespct" data-od-id="${esc(o.id)}" type="number" min="0" max="100" value="${esc(pv)}">
        </div>
        <div class="fmz-gb-actions"><button class="fmz-gb-btn primary" data-od-act="reqapples" data-od-id="${esc(o.id)}" type="button">🍎 Demander</button></div>`;
    }

    let actionBlock = "";
    if (giver && rem > 0) {
      actionBlock = `
        <div>
          <label class="fmz-gb-lbl">🪵 Bois</label>
          <input class="fmz-gb-inp" data-od-f="wood" data-od-id="${esc(o.id)}" type="number" min="0" max="${rem}" value="${esc(wVal)}">
        </div>
        <div>
          <label class="fmz-gb-lbl">🍎 Pommes</label>
          <input class="fmz-gb-inp" data-od-f="apples" data-od-id="${esc(o.id)}" type="number" min="0" max="${rem}" value="${esc(aVal)}">
        </div>
        <div class="fmz-gb-actions wrap">
          <button class="fmz-gb-btn" data-od-act="allwood" data-od-id="${esc(o.id)}" type="button">${split.pct > 0 ? "Tout (selon demande)" : "Tout 🪵"}</button>
          <button class="fmz-gb-btn accent" data-od-act="pct15" data-od-id="${esc(o.id)}" type="button">15 %</button>
          <button class="fmz-gb-btn accent" data-od-act="pct30" data-od-id="${esc(o.id)}" type="button">30 %</button>
          <button class="fmz-gb-btn accent" data-od-act="pct49" data-od-id="${esc(o.id)}" type="button">49 %</button>
          <button class="fmz-gb-btn primary" data-od-act="send" data-od-id="${esc(o.id)}" type="button">🚚 Livrer</button>
        </div>`;
    } else if (receiver) {
      actionBlock = `<div class="fmz-gb-sub">📥 Vous recevez cet envoi de ${pnLinkHtml(playerDisplayName(o.from))}.</div>`;
    } else {
      actionBlock = `<div class="fmz-gb-sub">🔒 Seul ${pnLinkHtml(playerDisplayName(o.from))} peut livrer cet ordre.</div>`;
    }

    const adminBlock = isConvoyAdmin()
      ? `<div class="fmz-gb-actions"><button class="fmz-gb-btn" data-od-act="cancel" data-od-id="${esc(o.id)}" type="button">🗑️ Annuler l'ordre</button></div>`
      : "";

    const reshareBlock = canReshareOrders(devUser) && rem > 0 && o.status !== "done"
      ? `<div class="fmz-gb-actions"><button class="fmz-gb-btn" data-od-act="reshare" data-od-id="${esc(o.id)}" type="button">🔁 Repartager</button></div>`
      : "";

    const blk = giver && rem > 0 ? convoyBlocked[o.id] : null;
    const blockHtml = blk
      ? `<div class="fmz-gb-sub" style="color:#fca5a5;font-weight:700">${esc(blk.message)}</div>
         <div class="fmz-gb-actions"><button class="fmz-gb-btn" data-od-act="sendforce" data-od-id="${esc(o.id)}" type="button">⚠️ Envoyer quand même</button></div>`
      : "";
    return `
      <div class="fmz-gb-row${isLate ? " late" : ""}" data-od-card="${esc(o.id)}">
        <div class="fmz-gb-row-top">
          <span><b>${pnLinkHtml(playerDisplayName(o.from))}</b> → <b>${pnLinkHtml(playerDisplayName(o.to))}</b></span>
          <span>${esc(travel)}</span>
        </div>
        <div class="fmz-gb-tdc">${esc(statusText)}</div>
        ${progHtml}
        ${reqLine}
        ${rem > 0 ? orderRoomHtml(o, giver ? wVal : split.wood, now) : ""}
        ${rem > 0 ? orderAppleRoomHtml(o, now) : ""}
        ${actionBlock}
        ${reqBlock}
        ${blockHtml}
        ${reshareBlock}
        ${adminBlock}
      </div>`;
  }

  function buildConvoyBubbleHtml(devUser, now, collapsedMap) {
    const withState = convoyOrders.map((o) => ({ o, st: getOrderState(o, now) }));
    const todo = sortOrdersByTravel(withState.filter((x) => x.st.state === "todo" || x.st.state === "late").map((x) => x.o));
    const myDeliveries = todo.filter((o) => canDeliverOrder(o, devUser));
    const myReceptions = todo.filter((o) => isOrderReceiver(o, devUser));
    const others = todo.filter((o) => !canDeliverOrder(o, devUser) && !isOrderReceiver(o, devUser));
    const ongoingDirectConvoys = getOngoingDirectConvoys(now);

    const listHtml = (list, emptyText) =>
      list.length ? list.map((o) => renderOrderCardHtml(o, devUser, now)).join("") : `<div class="fmz-gb-empty">${esc(emptyText)}</div>`;

    const myDeliveriesHtml = listHtml(myDeliveries, "Aucune livraison à effectuer.");
    const myReceptionsHtml = listHtml(myReceptions, "Aucun envoi à recevoir.");
    const othersHtml = listHtml(others, "Aucun autre ordre en cours.");

    const processing = withState
      .filter((x) => x.st.state === "processing")
      .sort((a, b) => a.st.arrivalAt - b.st.arrivalAt);
    const treated = withState
      .filter((x) => x.st.state === "treated")
      .sort((a, b) => b.st.treatedAt - a.st.treatedAt);

    const processingHtml = processing
      .map(({ o, st }) => {
        const leftSec = Math.max(0, Math.ceil((st.arrivalAt - now) / 1000));
        return `
          <div class="fmz-gb-row processing">
            <div class="fmz-gb-row-top">
              <span><b>${pnLinkHtml(playerDisplayName(o.from))}</b> → <b>${pnLinkHtml(playerDisplayName(o.to))}</b> · ${formatNumber(o.amount)}</span>
              <span class="fmz-gb-cd" data-cd="${st.arrivalAt}">${formatDuration(leftSec)}</span>
            </div>
            <div class="fmz-gb-tdc">⏳ Livré, en route</div>
            ${orderAntsText(orderAnts(o, true, now)) ? `<div class="fmz-gb-sub">${orderAntsText(orderAnts(o, true, now))}</div>` : ""}
          </div>`;
      })
      .join("");

    const treatedHtml = treated
      .map(({ o, st }) => {
        const leftSec = Math.max(0, Math.ceil((st.expiresAt - now) / 1000));
        const d = new Date(st.treatedAt);
        const hh = String(d.getHours()).padStart(2, "0");
        const mm = String(d.getMinutes()).padStart(2, "0");
        return `
          <div class="fmz-gb-row treated">
            <div class="fmz-gb-row-top">
              <span><b>${pnLinkHtml(playerDisplayName(o.from))}</b> → <b>${pnLinkHtml(playerDisplayName(o.to))}</b> · ${formatNumber(o.amount)}</span>
              <span>✅</span>
            </div>
            <div class="fmz-gb-tdc">Soldé · arrivée à ${hh}h${mm}</div>
            ${orderAntsText(orderAnts(o, false, now)) ? `<div class="fmz-gb-sub">${orderAntsText(orderAnts(o, false, now))}</div>` : ""}
            <div class="fmz-gb-sub">🗄️ Archivé dans <span class="fmz-gb-cd" data-cd="${st.expiresAt}">${formatDuration(leftSec)}</span></div>
          </div>`;
      })
      .join("");

    const directRows = ongoingDirectConvoys
      .sort((a, b) => Number(a.arrivalAt || 0) - Number(b.arrivalAt || 0))
      .map((m) => {
        const leftSec = Math.max(0, Math.ceil((Number(m.arrivalAt || 0) - now) / 1000));
        const fromN = playerDisplayName((m.from && m.from.name) || m.createdBy || "Joueur");
        const toN = playerDisplayName((m.to && m.to.name) || "Destinataire");
        return `
          <div class="fmz-gb-row">
            <div class="fmz-gb-row-top">
              <span><b>${pnLinkHtml(fromN)}</b> → <b>${pnLinkHtml(toN)}</b></span>
              <span class="fmz-gb-cd" data-cd="${m.arrivalAt}">${formatDuration(leftSec)}</span>
            </div>
            <div class="fmz-gb-tdc">🪵 ${formatNumber(m.wood)} · 🍎 ${formatNumber(m.apples)}${convoyAntsHtml({ id: m.id, fromName: fromN, wood: m.wood, apples: m.apples, ants: m.ants })}</div>
          </div>`;
      });
    const ongoingHtml = !directRows.length ? `<div class="fmz-gb-empty">Aucun convoi en cours.</div>` : directRows.join("");

    const adminClearHtml = isConvoyAdmin() && todo.length
      ? `<div class="fmz-gb-actions"><button class="fmz-gb-btn" data-od-act="clear" type="button">🗑️ Annuler tous les ordres en cours</button></div>`
      : "";

    const msgHtml = lastCommerceMessage
      ? `<div class="fmz-gb-msg ${lastCommerceMessage.startsWith("⚠️") || lastCommerceMessage.startsWith("🔒") ? "warn" : ""}">${esc(lastCommerceMessage)}</div>`
      : "";

    return `
      <div class="fmz-gb-head">
        <b>🚚 Convois · ${esc(devUser)}</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-refresh" class="fmz-gb-btn" type="button" title="Rafraîchir maintenant">🔄</button>
          <button id="fmz-gb-cv-close" class="fmz-gb-btn" type="button" title="Réduire">Réduire ▾</button>
        </div>
      </div>

      <div class="fmz-gb-status-bar">
        ${renderSyncStatusHtml()}
        <a class="fmz-gb-link" href="/ressources.php">📊 Production et partage</a>
        <a class="fmz-gb-link" href="/commerce.php">🛒 Commerce</a>
      </div>

      ${msgHtml}
      ${renderSectionBlock("cv_give", "📤 Mes livraisons à effectuer", myDeliveries.length, myDeliveriesHtml, "out", !!collapsedMap.cv_give)}
      ${renderSectionBlock("cv_recv", "📥 Mes ressources à recevoir", myReceptions.length, myReceptionsHtml, "in", !!collapsedMap.cv_recv)}
      ${renderSectionBlock("cv_others", "📋 Autres ordres de l'alliance", others.length, othersHtml + adminClearHtml, "hunt", !!collapsedMap.cv_others)}
      ${processing.length ? renderSectionBlock("cv_processing", "⏳ Ordres livrés (en route)", processing.length, processingHtml, "out", !!collapsedMap.cv_processing) : ""}
      ${treated.length ? renderSectionBlock("cv_treated", "✅ Ordres soldés (24 h)", treated.length, treatedHtml, "in", !!collapsedMap.cv_treated) : ""}
      ${renderSectionBlock("cv_ongoing", "🚚 Convois en cours", directRows.length, ongoingHtml, "out", !!collapsedMap.cv_ongoing)}
    `;
  }

  function renderPlayersPageHtml(devUser, now) {
    const key = normalizePseudo(selectedPlayerKey || devUser);
    const tdcMap = readAllianceTdcMap();
    const knownKeys = getKnownAllianceKeys();
    const tdcEntry = key && tdcMap[key] ? tdcMap[key] : null;
    const rawName = (tdcEntry && tdcEntry.pseudo) || selectedPlayerKey || devUser;
    const displayName = playerDisplayName(rawName);
    const tdc = getPlayerTdc(displayName);
    const va = getPlayerAttackSpeed(displayName);
    const coords = getPlayerCoordinates(displayName);

    const isMe = normalizePseudo(displayName) === normalizePseudo(devUser);
    const atkEval = isMe ? null : evaluateTargetAttackability(displayName, devUser, now);

    const activeHunts = getAllActiveHunts(now).filter((h) => normalizePseudo(h.player) === key);
    const incomingAttacks = getAllAllianceAttacks(now).filter(
      (a) => normalizePseudo(a.target) === key
    );
    const outgoingAttacks = getAllAllianceAttacks(now).filter(
      (a) => normalizePseudo(a.attacker) === key
    );
    const convoySum = getConvoySummaryForUser(displayName, now);
    const incomingConvoys = convoySum.incoming || [];
    const outgoingConvoys = convoySum.outgoing || [];

    const tdcBadge =
      tdc && tdc > 0
        ? `<b>${formatNumber(tdc)} cm²</b>`
        : `<span style="color:#94a3b8">Inconnu</span>`;

    const vaBadge =
      va != null
        ? `<b>${va}</b>`
        : `<span style="color:#94a3b8">Non renseignée</span>`;

    const workersCount = (() => { const w = knownWorkersOf(displayName); return w != null ? w : getPlayerProfile(displayName).workers; })();
    const workersAwayNow = (() => { try { const m = workersModel(displayName); return m && m.at > 0 ? workersAwayAt(m, now) : 0; } catch (e) { return 0; } })();
    const workersBadge =
      workersCount != null
        ? `<b>${formatNumber(workersCount)}</b>${workersAwayNow > 0 ? ` <span style="color:#94a3b8">(+${formatNumber(workersAwayNow)} en convoi)</span>` : ""}`
        : `<span style="color:#94a3b8">Non renseigné (ouvre la page Reine)</span>`;

    // Stocks exacts : cadran en direct pour soi, dernier relevé partagé pour les autres joueurs
    const liveRes = isMe ? readOwnResources() : null;
    const liveFresh =
      !!liveRes && Number.isFinite(Number(liveRes.food)) && Number.isFinite(Number(liveRes.wood)) && now - Number(liveRes.at || 0) < 5 * 60 * 1000;
    const estView = liveFresh ? null : estimatePlayerStock(displayName, now);
    const resView = liveFresh
      ? { food: Number(liveRes.food), wood: Number(liveRes.wood), at: Number(liveRes.at) || 0, live: true, estimated: false }
      : estView && estView.known
        ? { food: estView.food, wood: estView.wood, at: estView.at, live: false, estimated: !!estView.estimated }
        : null;
    const agoLabel = (ts) => stockAgoLabel(ts, now);
    const resBadge = (key) => {
      if (!resView) return `<span style="color:#94a3b8">Non relevé</span>`;
      let capTxt = "";
      try {
        const bName = key === "food" ? "Entrepôt de Nourriture" : "Entrepôt de Matériaux";
        const b = ((getPlayerProfile(displayName) || {}).buildings || {})[bName];
        const cap = b ? warehouseCapacity(Number(b.level)) : null;
        if (cap) capTxt = ` <span style="color:#94a3b8">/ <b>${formatNumber(cap)}</b> max</span>`;
      } catch (e) {}
      return `${resView.estimated ? "≈ " : ""}<b>${formatNumber(resView[key])}</b>${capTxt}${resView.estimated ? ` <span style="color:#94a3b8">(estimé)</span>` : ""}`;
    };

    const coordsBadge =
      coords
        ? `<b>(${coords.x} ; ${coords.y})</b>`
        : `<span style="color:#94a3b8">Non renseignées</span>`;

    const atkBadge = isMe
      ? `<span style="color:#94a3b8">Ton compte</span>`
      : atkEval && atkEval.attackable === true
        ? `<span style="color:#6ee7b7;font-weight:700">✓ Attaquable (${atkEval.ratioPct}%)</span>`
        : atkEval && atkEval.attackable === false
          ? `<span style="color:#fca5a5;font-weight:700">✕ Non attaquable (${atkEval.ratioPct}%)</span>`
          : `<span style="color:#94a3b8">${esc((atkEval && atkEval.reason) || "TDC manquant")}</span>`;

    const arrivalBadge = isMe
      ? `<span style="color:#94a3b8">—</span>`
      : atkEval && atkEval.arrivalAttackable === true
        ? `<span style="color:#6ee7b7;font-weight:700">✓ À portée (${atkEval.arrivalRatioPct}%)</span>`
        : atkEval && atkEval.arrivalAttackable === false
          ? `<span style="color:#fca5a5;font-weight:700">✕ Hors portée (${atkEval.arrivalRatioPct}%)</span>`
          : `<span style="color:#94a3b8">${esc((atkEval && atkEval.arrivalReason) || "—")}</span>`;

    const renderAttackRows = (list, emptyText) =>
      !list.length
        ? `<div class="fmz-gb-empty">${esc(emptyText)}</div>`
        : list
            .slice()
            .sort((x, y) => Number(x.arrivalAt || 0) - Number(y.arrivalAt || 0))
            .map((a) => renderAttackCardHtml(a, now, devUser))
            .join("");

    const huntsHtml = !activeHunts.length
      ? `<div class="fmz-gb-empty">Aucune chasse en cours pour ${esc(displayName)}.</div>`
      : activeHunts
          .slice()
          .sort((x, y) => Number(x.arrivalAt || 0) - Number(y.arrivalAt || 0))
          .map((h) => renderHuntCardHtml(h, now))
          .join("");

    const renderConvoyRows = (list, emptyText) =>
      !list.length
        ? `<div class="fmz-gb-empty">${esc(emptyText)}</div>`
        : list
            .map((c) => {
              const leftSec = Math.max(0, Math.ceil((Number(c.arrivalAt || 0) - now) / 1000));
              return `
                <div class="fmz-gb-row">
                  <div class="fmz-gb-row-top">
                    <span>🚚 <b>${pnLinkHtml(c.fromName)}</b> → <b>${pnLinkHtml(c.toName)}</b></span>
                    <span class="fmz-gb-cd" data-cd="${c.arrivalAt}">${formatDuration(leftSec)}</span>
                  </div>
                  <div class="fmz-gb-sub">🪵 ${formatNumber(c.wood)} · 🍎 ${formatNumber(c.apples)}${convoyAntsHtml(c)}</div>
                </div>
              `;
            })
            .join("");

    const combatsTabHtml = `
      <div class="fmz-gb-summary">
        <div>📐 TDC : ${tdcBadge}</div>
        <div>⚡ Vitesse d'attaque (VA) : ${vaBadge}</div>
        <div>👷 Ouvrières : ${workersBadge}</div>
        <div>🍎 Pommes : ${resBadge("food")}</div>
        <div>🪵 Bois : ${resBadge("wood")}</div>
        <div>📍 Coordonnées : ${coordsBadge}</div>
        <div>🎯 Portée actuelle (50%–300%) : ${atkBadge}</div>
        <div>🕒 Portée à l'arrivée : ${arrivalBadge}</div>
      </div>

      <div class="fmz-gb-sec danger">
        <div class="fmz-gb-sec-title"><span>⚔️ Attaques en cours sur ce joueur</span><span>${incomingAttacks.length}</span></div>
        <div class="fmz-gb-sec-body">${renderAttackRows(incomingAttacks, `Aucune attaque en cours sur ${displayName}.`)}</div>
      </div>

      <div class="fmz-gb-sec danger">
        <div class="fmz-gb-sec-title"><span>🗡️ Attaque en cours par ce joueur</span><span>${outgoingAttacks.length}</span></div>
        <div class="fmz-gb-sec-body">${renderAttackRows(outgoingAttacks, `Aucune attaque en cours par ${displayName}.`)}</div>
      </div>

      <div class="fmz-gb-sec hunt">
        <div class="fmz-gb-sec-title"><span>🏹 Chasse en cours de ce joueur</span><span>${activeHunts.length}</span></div>
        <div class="fmz-gb-sec-body">${huntsHtml}</div>
      </div>
    `;

    const livraisonsTabHtml = `
      <div class="fmz-gb-sec in">
        <div class="fmz-gb-sec-title"><span>📥 Convois entrants</span><span>${incomingConvoys.length}</span></div>
        <div class="fmz-gb-sec-body">${renderConvoyRows(incomingConvoys, "Aucun convoi entrant.")}</div>
      </div>

      <div class="fmz-gb-sec out">
        <div class="fmz-gb-sec-title"><span>📤 Convois sortants</span><span>${outgoingConvoys.length}</span></div>
        <div class="fmz-gb-sec-body">${renderConvoyRows(outgoingConvoys, "Aucun convoi sortant.")}</div>
      </div>
    `;

    const selectorOptions = Array.from(
      new Set(
        DEFAULT_PLAYERS.filter((p) => knownKeys.has(normalizePseudo(p.name))).map((p) => canonName(p.name))
          .concat(
            Object.entries(tdcMap)
              .filter(([k, v]) => k && !k.startsWith("_") && knownKeys.has(normalizePseudo((v && v.pseudo) || k)) && v && v.pseudo)
              .map(([, v]) => playerDisplayName(v.pseudo))
          )
          .concat([displayName])
      )
    ).sort((a, b) => a.localeCompare(b, "fr"));

    const prof = getPlayerProfile(displayName);
    const bldgsShown = filterBuildingsForViewer(prof.buildings, displayName);
    const levelRow = (name, v) => {
      const lvl = Number(v.level);
      const tgt = v.targetLevel != null ? Number(v.targetLevel) : null;
      const left = v.finishAt && Number(v.finishAt) > now ? formatDuration(Math.ceil((Number(v.finishAt) - now) / 1000)) : (v.remainingText || "");
      return `
        <div class="fmz-gb-row">
          <div class="fmz-gb-row-top">
            <span><b>${esc(name)}</b></span>
            <span>niv. <b>${lvl}</b>${tgt ? ` → <b>${tgt}</b>` : ""}</span>
          </div>
          ${tgt && left ? `<div class="fmz-gb-sub">⏳ ${esc(left)}</div>` : ""}
          ${buildingLevelInfoHtml(name, v)}
        </div>`;
    };
    const listHtml = (names, data, emptyText) => {
      const rows = names.filter((n) => data[n]).map((n) => levelRow(n, data[n]));
      return rows.length ? rows.join("") : `<div class="fmz-gb-empty">${esc(emptyText)}</div>`;
    };
    const stockLine = (icon, label, amount, bName) => {
      const b = (prof.buildings || {})[bName];
      const cap = b ? warehouseCapacity(Number(b.level)) : null;
      const capTxt = cap ? ` / <b>${formatNumber(cap)}</b>` : "";
      const pct = cap ? ` · ${Math.round((amount / cap) * 1000) / 10} %` : "";
      return `<div class="fmz-gb-row"><div class="fmz-gb-row-top"><span>${icon} <b>${label}</b></span><span>${resView && resView.estimated ? "≈ " : ""}<b>${formatNumber(amount)}</b>${capTxt}${pct}</span></div></div>`;
    };
    const stocksHtml = `<div class="fmz-gb-sec">
          <div class="fmz-gb-sec-title"><span>📦 Stocks actuels</span><span>${isMe ? `<button type="button" class="fmz-gb-btn" data-res-diag-open="1" title="Diagnostic du cadran">🔎</button>` : ""}</span></div>
          <div class="fmz-gb-sec-body">
            ${resView
              ? stockLine("🍎", "Pommes", resView.food, "Entrepôt de Nourriture") +
                foodFillHtml(prof, resView.food, now) +
                stockLine("🪵", "Bois", resView.wood, "Entrepôt de Matériaux") +
                (isMe && liveRes && Number.isFinite(Number(liveRes.workers))
                  ? `<div class="fmz-gb-sub">👷 Ouvrières : <b>${formatNumber(liveRes.workers)}</b>${Number.isFinite(Number(liveRes.tdc)) ? ` · 🌿 Terrain de chasse : <b>${formatNumber(liveRes.tdc)}</b> cm²` : ""}</div>`
                  : "") +
                `<div class="fmz-gb-sub">${resView.live
                  ? `Relevé : ${esc(new Date(resView.at).toLocaleTimeString("fr-FR"))} (cadran en direct)`
                  : resView.estimated
                    ? `Estimation depuis le dernier relevé réel : ${esc(new Date(resView.at).toLocaleString("fr-FR"))} · ${esc(agoLabel(resView.at))} (production, convois et plafond de l'entrepôt pris en compte ; corrigée dès que ${esc(displayName)} ouvre le jeu)`
                    : `Relevé : ${esc(new Date(resView.at).toLocaleString("fr-FR"))} · ${esc(agoLabel(resView.at))}`}</div>`
              : isMe
                ? `<div class="fmz-gb-empty">Cadran de la pomme non lu pour l'instant (appuie sur 🔎 pour le diagnostic).</div>`
                : `<div class="fmz-gb-empty">Pas encore de relevé pour ${esc(displayName)} : il apparaît dès que ce joueur ouvre le jeu avec le script à jour (v1.2.0).</div>`}
          </div>
        </div>`;
    const infraTabHtml = `
      ${stocksHtml}
      <div class="fmz-gb-sec">
        <div class="fmz-gb-sec-title"><span>🏛️ Bâtiments</span><span>${Object.keys(bldgsShown).length}</span></div>
        <div class="fmz-gb-sec-body">
          ${listHtml(BUILDING_NAMES, bldgsShown, `Aucun bâtiment lu pour ${displayName} (le script doit lire sa page Construction).`)}
        </div>
      </div>
      ${canSeeTechnologies(displayName) ? `<div class="fmz-gb-sec">
        <div class="fmz-gb-sec-title"><span>🧪 Technologies</span><span>${Object.keys(prof.lab || {}).length}</span></div>
        <div class="fmz-gb-sec-body">
          ${listHtml(LAB_NAMES, prof.lab || {}, `Aucune technologie lue pour ${displayName} (le script doit lire sa page Laboratoire).`)}
        </div>
      </div>` : ""}
      ${prof.updatedAt ? `<div class="fmz-gb-sub">Dernière mise à jour : ${esc(new Date(prof.updatedAt).toLocaleString("fr-FR"))}</div>` : ""}
    `;

    requestPlayerInsight(displayName, key);
    const alertsHtml = renderPlayerAlertsHtml(key, resView, prof, now);

    const activeTab = selectedPlayerTab === "deliveries" ? "deliveries" : selectedPlayerTab === "infra" ? "infra" : selectedPlayerTab === "charts" ? "charts" : "combats";
    const tabBodyHtml = activeTab === "deliveries" ? livraisonsTabHtml : activeTab === "infra" ? infraTabHtml : activeTab === "charts" ? renderPlayerChartsHtml(key) : combatsTabHtml;

    return `
      <div class="fmz-gb-head">
        <b>👤 Page joueur · ${pnHtml(displayName)}</b>
        <div class="fmz-gb-head-actions">
          ${discordHeadBtnHtml()}
          <button id="fmz-gb-refresh" class="fmz-gb-btn" type="button" title="Rafraîchir maintenant">🔄</button>
          <button id="fmz-gb-pl-close" class="fmz-gb-btn" type="button" title="Fermer la fiche joueur">✕ Fermer</button>
        </div>
      </div>

      <div class="fmz-gb-status-bar">
        ${renderSyncStatusHtml()}
        <select id="fmz-gb-player-select" class="fmz-gb-inp" style="width:auto;margin-top:0;padding:3px 7px;font-size:11px">
          ${selectorOptions
            .map(
              (pName) =>
                `<option value="${esc(normalizePseudo(pName))}" ${normalizePseudo(pName) === key ? "selected" : ""}>${esc(pName)}</option>`
            )
            .join("")}
        </select>
      </div>

      ${alertsHtml}

      <div class="fmz-gb-tabs">
        <button class="fmz-gb-tab ${activeTab === "combats" ? "active" : ""}" data-player-tab="combats" type="button">Combats</button>
        <button class="fmz-gb-tab ${activeTab === "deliveries" ? "active" : ""}" data-player-tab="deliveries" type="button">Livraisons</button>
        <button class="fmz-gb-tab ${activeTab === "infra" ? "active" : ""}" data-player-tab="infra" type="button">Bâtiments</button>
        <button class="fmz-gb-tab ${activeTab === "charts" ? "active" : ""}" data-player-tab="charts" type="button">📈 Graph.</button>
      </div>

      ${tabBodyHtml}
    `;
  }

  // ---- Page joueur : alertes + graphiques ---------------------------------------------------
  const INSIGHT_STALE_MS = 2 * 60 * 1000;
  const WAREHOUSE_FULL_RATIO = 0.99;

  function requestPlayerInsight(displayName, key, force = false) {
    try {
      if (!WORKER_CONFIG.enabled) return;
      const baseUrl = String(WORKER_CONFIG.endpoint || "").replace(/\/+$/, "");
      const token = baseUrl ? getStoredToken() : "";
      if (!token) return;
      const c = playerInsightCache[key] || (playerInsightCache[key] = { at: 0, loading: false, data: null, error: "" });
      if (c.loading) return;
      if (!force && c.at && Date.now() - c.at < INSIGHT_STALE_MS) return;
      c.loading = true;
      c.at = Date.now(); // même en cas d'erreur : pas de boucle de requêtes
      httpJsonRequest("GET", `${baseUrl}/api/player-insight?pseudo=${encodeURIComponent(displayName)}`, undefined, token)
        .then((res) => {
          if (res && res.ok && res.data && res.data.ok === true) {
            c.data = res.data;
            c.error = "";
          } else {
            c.error = (res && res.data && res.data.error) || "indisponible (mettre le Worker à jour ?)";
          }
        })
        .catch(() => {
          c.error = "indisponible";
        })
        .finally(() => {
          c.loading = false;
          c.at = Date.now();
          playerInsightRev++;
          try {
            renderGlobalBubble(false);
          } catch (e) {}
        });
    } catch (e) {}
  }

  const insightHourFmt = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", hour: "2-digit", hour12: false });
  const insightDayFmt = new Intl.DateTimeFormat("fr-FR", { timeZone: "Europe/Paris", day: "2-digit", month: "2-digit" });
  function insightDateTime(ts) {
    return new Date(ts).toLocaleString("fr-FR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", timeZone: "Europe/Paris" });
  }
  function insightMinutesText(m) {
    m = Math.round(Number(m) || 0);
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    const r = m % 60;
    return r ? `${h} h ${String(r).padStart(2, "0")}` : `${h} h`;
  }

  function renderPlayerAlertsHtml(key, resView, prof, now) {
    const rows = [];
    const c = playerInsightCache[key];
    const d = c && c.data;
    const add = (lvl, icon, text) => rows.push({ lvl, html: `<span>${icon}</span><span>${text}</span>` });

    // 1) Perte de TDC inexpliquée (non récupérée chez un autre membre de l'alliance)
    if (d) {
      const losses = (d.alerts && d.alerts.tdcLoss) || [];
      if (losses.length) {
        losses.slice(0, 4).forEach((l) =>
          add("bad", "📉", `Perte de TDC inexpliquée : <b>−${formatNumber(l.loss)} cm²</b> (−${esc(String(l.pct).replace(".", ","))} %) vers ${esc(insightDateTime(l.at))}, de ${formatNumber(l.from)} à ${formatNumber(l.to)} cm², non récupérée par un membre de l'alliance.`)
        );
        if (losses.length > 4) add("bad", "📉", `… et ${losses.length - 4} autre(s) perte(s) inexpliquée(s).`);
      } else {
        add("ok", "📉", "Aucune perte de TDC inexpliquée (24 h).");
      }
    } else {
      add("na", "📉", c && c.error ? `Perte de TDC : ${esc(c.error)}` : "Perte de TDC : chargement…");
    }

    // 2) 0 connexion depuis 24 h : statut « en ligne » (script) ou, sans le script, aucun gain de TDC
    if (d) {
      const inact = d.alerts && d.alerts.inactive;
      if (inact && inact.mode === "script") {
        add("bad", "💤", `<b>0 connexion depuis 24 h</b> (dernière vue : ${esc(insightDateTime(inact.lastSeenAt))} · ${esc(stockAgoLabel(inact.lastSeenAt, now))}).`);
      } else if (inact && inact.mode === "tdc") {
        add(
          "bad",
          "💤",
          `<b>0 connexion depuis 24 h</b> (joueur sans le script) : aucun gain de TDC ni mouvement lancé${inact.lastGainAt ? ` · dernier gain ${esc(insightDateTime(inact.lastGainAt))}` : ""}.`
        );
      } else if (d.check === "script") {
        const recent = d.lastSeenAt && now - Number(d.lastSeenAt) < PRESENCE_ONLINE_MS;
        add("ok", "🟢", recent ? "En ligne maintenant (script)." : `Connecté dans les 24 h (vu ${esc(stockAgoLabel(d.lastSeenAt, now))}).`);
      } else if (d.check === "tdc") {
        add("ok", "🟢", "Actif dans les 24 h (gain de TDC ou mouvement lancé).");
      } else {
        add("na", "💤", "Connexion : pas assez de recul pour conclure (joueur sans le script, TDC suivi depuis moins de 24 h).");
      }
    } else {
      add("na", "💤", c && c.error ? `Connexion : ${esc(c.error)}` : "Connexion : chargement…");
    }

    // 3) Entrepôts pleins (calculé ici : stocks relevés ou estimés + capacité)
    if (!resView) {
      add("na", "📦", "Entrepôts : stocks non relevés pour ce joueur.");
    } else {
      let full = 0;
      let known = 0;
      [
        ["food", "🍎", "Nourriture", "Entrepôt de Nourriture"],
        ["wood", "🪵", "Matériaux", "Entrepôt de Matériaux"]
      ].forEach(([k, icon, label, bName]) => {
        const b = ((prof && prof.buildings) || {})[bName];
        const cap = b ? warehouseCapacity(Number(b.level)) : null;
        if (!cap) return;
        known++;
        const amount = Number(resView[k]);
        if (Number.isFinite(amount) && amount >= cap * WAREHOUSE_FULL_RATIO) {
          full++;
          add("bad", icon, `<b>Entrepôt de ${label} plein</b> : ${resView.estimated ? "≈ " : ""}${formatNumber(amount)} / ${formatNumber(cap)}${resView.estimated ? " (estimé)" : ""}.`);
        }
      });
      if (!full) add(known ? "ok" : "na", "📦", known ? "Entrepôts non pleins." : "Entrepôts : capacité inconnue (bâtiments non lus).");
    }

    const bad = rows.filter((r) => r.lvl === "bad").length;
    return `
      <div class="fmz-al ${bad ? "bad" : ""}">
        <div class="fmz-al-title"><span>🚨 Alertes</span><span class="fmz-al-count">${bad ? `${bad} alerte${bad > 1 ? "s" : ""}` : "RAS"}</span></div>
        ${rows.map((r) => `<div class="fmz-al-row ${r.lvl}">${r.html}</div>`).join("")}
      </div>`;
  }

  function insightBarSvg(values, labels, color, fmt) {
    const W = 300, H = 84, padT = 6, padB = 14, padX = 4;
    const n = values.length;
    const max = Math.max(1, ...values);
    const bw = (W - padX * 2) / n;
    const innerH = H - padT - padB;
    let g = "";
    values.forEach((v, i) => {
      const h = v > 0 ? Math.max(2, (v / max) * innerH) : 0;
      const x = padX + i * bw;
      if (h > 0) g += `<rect x="${(x + 1).toFixed(1)}" y="${(H - padB - h).toFixed(1)}" width="${Math.max(1, bw - 2).toFixed(1)}" height="${h.toFixed(1)}" rx="1.5" fill="${color}"></rect>`;
      g += `<rect x="${x.toFixed(1)}" y="${padT}" width="${bw.toFixed(1)}" height="${innerH}" fill="transparent"><title>${esc(labels[i])} : ${esc(fmt(v))}</title></rect>`;
      const showTick = n <= 8 || i % 6 === 0 || i === n - 1;
      if (showTick) g += `<text x="${(x + bw / 2).toFixed(1)}" y="${H - 3}" text-anchor="middle" font-size="8" fill="#94a3b8">${esc(labels[i])}</text>`;
    });
    return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"><line x1="${padX}" x2="${W - padX}" y1="${H - padB}" y2="${H - padB}" stroke="rgba(148,163,184,.35)" stroke-width="1"></line>${g}</svg>`;
  }

  // Courbe simple. Avec refValue (ex. le TDC actuel), une barre jaune est tracée à cette valeur et la courbe est
  // verte quand elle est au-dessus de la barre, rouge quand elle passe en dessous.
  function insightLineSvg(values, labels, color, refValue) {
    const W = 300, H = 84, padT = 8, padB = 14, padX = 6;
    const n = values.length;
    const known = values.filter((v) => v != null);
    if (!known.length) return "";
    const ref = Number(refValue) > 0 ? Number(refValue) : null;
    const lo = Math.min(...known, ...(ref != null ? [ref] : []));
    const hi = Math.max(...known, ...(ref != null ? [ref] : []));
    const span = hi - lo || 1;
    const innerH = H - padT - padB;
    const stepX = n > 1 ? (W - padX * 2) / (n - 1) : 0;
    const px = (i) => padX + i * stepX;
    const py = (v) => (hi === lo ? padT + innerH / 2 : padT + innerH - ((v - lo) / span) * innerH);
    const UP = "#34d399", DOWN = "#f87171", REF = "#facc15";
    const colorOf = (v) => (ref == null ? color : v >= ref ? UP : DOWN);
    const f = (num) => num.toFixed(1);

    let lines = "";
    if (ref == null) {
      let path = "";
      let pen = false;
      values.forEach((v, i) => {
        if (v == null) { pen = false; return; }
        path += `${pen ? "L" : "M"}${f(px(i))} ${f(py(v))} `;
        pen = true;
      });
      lines = `<path d="${path}" fill="none" stroke="${color}" stroke-width="1.8" stroke-linejoin="round"></path>`;
    } else {
      // Un segment par paire de points consécutifs ; coupé à la barre quand la courbe la traverse
      const seg = (x1, y1, x2, y2, col) =>
        `<line x1="${f(x1)}" y1="${f(y1)}" x2="${f(x2)}" y2="${f(y2)}" stroke="${col}" stroke-width="1.8" stroke-linecap="round"></line>`;
      for (let i = 1; i < n; i++) {
        const a = values[i - 1], b = values[i];
        if (a == null || b == null) continue;
        const x1 = px(i - 1), y1 = py(a), x2 = px(i), y2 = py(b);
        if ((a - ref) * (b - ref) < 0) {
          const t = (ref - a) / (b - a);
          const xc = x1 + (x2 - x1) * t, yc = py(ref);
          lines += seg(x1, y1, xc, yc, colorOf(a)) + seg(xc, yc, x2, y2, colorOf(b));
        } else {
          lines += seg(x1, y1, x2, y2, colorOf(a === ref ? b : a));
        }
      }
    }

    let dots = "";
    values.forEach((v, i) => {
      if (v == null) return;
      dots += `<circle cx="${f(px(i))}" cy="${f(py(v))}" r="${n <= 8 ? 2.6 : 1.8}" fill="${colorOf(v)}"><title>${esc(labels[i])} : ${esc(formatNumber(v))}</title></circle>`;
    });
    let ticks = "";
    values.forEach((v, i) => {
      if (n <= 8 || i % 6 === 0 || i === n - 1) ticks += `<text x="${f(px(i))}" y="${H - 3}" text-anchor="middle" font-size="8" fill="#94a3b8">${esc(labels[i])}</text>`;
    });
    const refBar = ref != null
      ? `<line x1="${padX}" x2="${W - padX}" y1="${f(py(ref))}" y2="${f(py(ref))}" stroke="${REF}" stroke-width="1.6" stroke-opacity=".9"><title>TDC actuel : ${esc(formatNumber(ref))} cm²</title></line>`
      : "";
    return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg"><line x1="${padX}" x2="${W - padX}" y1="${H - padB}" y2="${H - padB}" stroke="rgba(148,163,184,.35)" stroke-width="1"></line>${refBar}${lines}${dots}${ticks}</svg>`;
  }

  // ---- Graphique « Mouvements de TDC » : courbe du TDC (48 h) + chaque gain / perte avec sa source ----
  // Données du Worker (/api/player-insight → tdcMoves) : chaque variation du TDC du joueur, rapprochée des chasses,
  // des attaques connues et des variations de TDC des autres membres pour dire d'où vient le TDC ou qui l'a pris.
  function tdcMovePartHtml(p, noScript) {
    const amt = Number(p.amount) || 0;
    const val = `<span class="${amt >= 0 ? "pos" : "neg"}">${p.est ? "≈ " : ""}${fmtSignedNum(amt)}</span>`;
    const times = Number(p.n) > 1 ? ` ×${Number(p.n)}` : "";
    if (p.k === "hunt") return `<div>🏹 Chasse${times} · ${val}</div>`;
    if (p.k === "taken") return `<div>🗡️ Pris à ${pnLinkHtml(p.who)}${times} · ${val}</div>`;
    if (p.k === "lost") return `<div>⚔️ Pris par ${pnLinkHtml(p.who)}${times} · ${val}</div>`;
    if (noScript && amt > 0) return `<div>🔎 Chasse probable (joueur sans script) · ${val}</div>`;
    return `<div>❓ ${amt >= 0 ? "Gain" : "Perte"} de source inconnue · ${val}</div>`;
  }

  function renderTdcMovesHtml(d, now) {
    const head = (sum) => `<div class="fmz-ch-head"><span>📐 Mouvements de TDC</span><span class="fmz-ch-sum">${sum}</span></div>`;
    const tm = d && d.tdcMoves;
    if (!tm || !Array.isArray(tm.series)) {
      return `<div class="fmz-ch">${head("")}<div class="fmz-gb-empty">Détail indisponible : le Worker n'est pas à jour (déploie le nouveau worker.js).</div></div>`;
    }
    const series = tm.series.filter((h) => Array.isArray(h) && Number(h[1]) > 0).map((h) => [Number(h[0]), Number(h[1])]);
    if (!series.length) {
      return `<div class="fmz-ch">${head("")}<div class="fmz-gb-empty">Pas encore d'historique de TDC pour ce joueur (il se remplit au fil des relevés).</div></div>`;
    }
    // Période suivie par la bascule « 1 j / 7 j » du haut de l'onglet
    const range = insightRange === "d7" ? "d7" : "d1";
    const t1 = Number(d.now) || now;
    const ws = t1 - (range === "d7" ? 7 * 86400000 : 86400000);
    const moves = (Array.isArray(tm.moves) ? tm.moves : [])
      .filter((m) => m && Number.isFinite(Number(m.delta)) && Array.isArray(m.parts) && Number(m.at) >= ws); // plus récent d'abord
    const asc = moves.slice().reverse(); // plus ancien d'abord (pour la courbe)
    const tStart = asc.length
      ? Math.max(ws, Math.min(Number(asc[0].prevAt) || Number(asc[0].at), Number(asc[0].at)))
      : Math.max(ws, series[0][0]);
    const span = Math.max(3600000, t1 - tStart);
    const first = asc.length ? Number(asc[0].before) : series[series.length - 1][1];
    const last = series[series.length - 1][1];
    const net = last - first;

    const W = 300, H = 130, L = 6, R = 6, T = 14, B = 18;
    const x = (t) => L + ((Math.min(Math.max(t, tStart), tStart + span) - tStart) / span) * (W - L - R);
    const vals = asc.length ? asc.flatMap((m) => [Number(m.before), Number(m.after)]) : [last];
    let lo = Math.min(...vals);
    let hi = Math.max(...vals);
    if (hi === lo) {
      const pad = Math.max(1, hi * 0.01);
      lo -= pad; hi += pad;
    } else {
      const pad = (hi - lo) * 0.14;
      lo -= pad; hi += pad;
    }
    const y = (v) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
    let path = `M${x(tStart).toFixed(1)} ${y(first).toFixed(1)}`;
    asc.forEach((m) => {
      path += ` H${x(Number(m.at)).toFixed(1)} V${y(Number(m.after)).toFixed(1)}`;
    });
    path += ` H${(W - R).toFixed(1)}`;
    const dots = moves
      .map((m, i) => {
        const cx = x(Number(m.at)).toFixed(1);
        const cy = y(Number(m.after)).toFixed(1);
        const col = m.delta > 0 ? "#34d399" : "#f87171";
        if (moves.length > 25) return `<circle cx="${cx}" cy="${cy}" r="2.8" fill="${col}"></circle>`;
        return `<circle cx="${cx}" cy="${cy}" r="6" fill="${col}" stroke="#0b1220" stroke-width="1"></circle><text x="${cx}" y="${(Number(cy) + 2.7).toFixed(1)}" text-anchor="middle" font-size="7.5" font-weight="700" fill="#06121f">${i + 1}</text>`;
      })
      .join("");
    const grid = [0.25, 0.5, 0.75]
      .map((f) => {
        const gy = (T + f * (H - T - B)).toFixed(1);
        return `<line x1="${L}" x2="${W - R}" y1="${gy}" y2="${gy}" stroke="rgba(148,163,184,.14)" stroke-width="1"></line>`;
      })
      .join("");
    const svg = `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="TDC du joueur et mouvements">
      ${grid}
      <path d="${path}" fill="none" stroke="#2dd4bf" stroke-width="1.8" stroke-linejoin="round"></path>
      ${dots}
      <text x="${L}" y="10" fill="#94a3b8" font-size="9">${esc(fmtCompactNum(Math.max(...vals)))}</text>
      <text x="${L}" y="${H - B - 4}" fill="#94a3b8" font-size="9">${esc(fmtCompactNum(Math.min(...vals)))}</text>
      <text x="${L}" y="${H - 5}" fill="#94a3b8" font-size="9">${esc(fmtStatsDateTime(tStart))}</text>
      <text x="${W - R}" y="${H - 5}" fill="#94a3b8" font-size="9" text-anchor="end">maintenant</text>
    </svg>`;

    const fmtWhen = (m) => `${m.exact ? "" : "relevé "}${fmtStatsDateTime(Number(m.at))}`;
    const LIST_MAX = 12;
    const shown = tdcMovesShowAll ? moves : moves.slice(0, LIST_MAX);
    // Une carte par prise ou par chasse ; le numéro reste celui du point sur la courbe
    const rows = shown
      .map((m, i) => {
        let tdc = Number(m.before);
        return m.parts.map((p) => {
          const before = tdc;
          tdc += Number(p.amount) || 0;
          return `
        <div class="fmz-mv ${p.amount > 0 ? "up" : "down"}">
          <div class="fmz-mv-top"><span class="fmz-mv-n">${i + 1}</span><b class="fmz-mv-d">${p.est ? "≈ " : ""}${fmtSignedNum(p.amount)} cm²</b><span class="fmz-mv-t">${esc(fmtWhen(m))}</span></div>
          <div class="fmz-mv-parts">${tdcMovePartHtml(p, d.hasScript === false)}</div>
          <div class="fmz-mv-tdc">${formatNumber(before)} → ${formatNumber(tdc)} cm²</div>
        </div>`;
        }).reverse().join("");
      })
      .join("");

    const moreBtn = moves.length > LIST_MAX
      ? `<div style="text-align:center;margin-top:6px"><button class="fmz-gb-btn" type="button" data-tdc-more="1">${tdcMovesShowAll ? "Réduire la liste" : `Voir les ${moves.length - LIST_MAX} autres mouvements`}</button></div>`
      : "";
    const sumHtml = `${formatNumber(last)} cm² · <b style="color:${net > 0 ? "#34d399" : net < 0 ? "#f87171" : "#94a3b8"}">${fmtSignedNum(net)}</b> sur ${range === "d7" ? "7 j" : "24 h"}`;
    return `
      <div class="fmz-ch">
        ${head(sumHtml)}
        ${svg}
        ${moves.length ? `<div class="fmz-mv-list">${rows}</div>${moreBtn}` : `<div class="fmz-gb-empty">Aucun mouvement de TDC relevé sur la période.</div>`}
        <div class="fmz-ch-note">Historique du TDC conservé 30 jours (il se remplit au fil des relevés). Sources déduites des chasses et attaques connues (script ou forum) et des variations de TDC des autres membres ; « ≈ » = estimation, « inconnue » = ni chasse, ni attaque connue (ex. joueur hors alliance non relevé).</div>
      </div>`;
  }

  function renderPlayerChartsHtml(key) {
    const c = playerInsightCache[key];
    const d = c && c.data;
    const rangeBtns = `
      <div class="fmz-gb-tabs fmz-ch-range">
        <button class="fmz-gb-tab ${insightRange === "d1" ? "active" : ""}" data-insight-range="d1" type="button">1 j</button>
        <button class="fmz-gb-tab ${insightRange === "d7" ? "active" : ""}" data-insight-range="d7" type="button">7 j</button>
      </div>`;
    if (!d) {
      return `${rangeBtns}<div class="fmz-gb-empty">${c && c.error ? `Graphiques indisponibles : ${esc(c.error)}` : "Chargement des graphiques…"}</div>`;
    }
    const range = insightRange === "d7" ? "d7" : "d1";
    const bs = (d.buckets && d.buckets[range]) || [];
    const ser = (d.series && d.series[range]) || {};
    const labels = bs.map((b) => (range === "d1" ? insightHourFmt.format(new Date(b[0])).replace(/\s*h$/i, "") + " h" : insightDayFmt.format(new Date(b[0]))));
    const sum = (arr) => (arr || []).reduce((n, v) => n + (Number(v) || 0), 0);
    const per = range === "d1" ? "24 h" : "7 j";

    const countChart = (k, icon, title, color) => {
      const vals = ser[k] || [];
      const total = sum(vals);
      return `
        <div class="fmz-ch">
          <div class="fmz-ch-head"><span>${icon} ${title}</span><span class="fmz-ch-sum">${total} sur ${per}</span></div>
          ${insightBarSvg(vals, labels, color, (v) => String(v))}
        </div>`;
    };

    const connVals = ser.conn || [];
    const connHtml = !d.hasScript
      ? `<div class="fmz-ch"><div class="fmz-ch-head"><span>🟢 Connexions</span></div><div class="fmz-gb-empty">Aucune connexion enregistrée : ce joueur n'a pas encore été vu avec le script.</div></div>`
      : `<div class="fmz-ch">
          <div class="fmz-ch-head"><span>🟢 Connexions</span><span class="fmz-ch-sum">${esc(insightMinutesText(sum(connVals)))} actif sur ${per}</span></div>
          ${insightBarSvg(connVals, labels, "#34d399", insightMinutesText)}
        </div>`;

    const wVals = (ser.workers || []).map((v) => (v == null ? null : Number(v)));
    const wKnown = wVals.filter((v) => v != null);
    const wDelta = wKnown.length > 1 ? wKnown[wKnown.length - 1] - wKnown[0] : 0;
    // TDC actuel du joueur : relevé local, sinon dernier point de l'historique du Worker
    let curTdc = Number(getPlayerTdc(key)) || 0;
    if (!(curTdc > 0) && d.tdcMoves && Array.isArray(d.tdcMoves.series) && d.tdcMoves.series.length) {
      const lastPt = d.tdcMoves.series[d.tdcMoves.series.length - 1];
      curTdc = Number(lastPt && lastPt[1]) || 0;
    }
    const wHtml = `
      <div class="fmz-ch">
        <div class="fmz-ch-head"><span>👷 Ouvrières</span><span class="fmz-ch-sum">${wKnown.length ? `${formatNumber(wKnown[wKnown.length - 1])}${wDelta ? ` (${wDelta > 0 ? "+" : "−"}${formatNumber(Math.abs(wDelta))} sur ${per})` : ""}` : "—"}</span></div>
        ${wKnown.length ? insightLineSvg(wVals, labels, "#2dd4bf", curTdc) : `<div class="fmz-gb-empty">Pas encore d'historique d'ouvrières (se remplit au fil des relevés).</div>`}
        ${wKnown.length && curTdc > 0 ? `<div class="fmz-ch-note"><span style="color:#facc15">▬</span> TDC actuel : ${esc(formatNumber(curTdc))} cm² · <span style="color:#34d399">au-dessus</span> / <span style="color:#f87171">en dessous</span> de la barre</div>` : ""}
      </div>`;

    return `
      ${rangeBtns}
      ${connHtml}
      ${countChart("atkOut", "🗡️", "Attaques envoyées", "#f87171")}
      ${countChart("atkIn", "⚔️", "Attaques reçues", "#fb923c")}
      ${countChart("convOut", "📤", "Convois envoyés", "#60a5fa")}
      ${countChart("convIn", "📥", "Convois reçus", "#a78bfa")}
      ${countChart("huntOut", "🏹", "Chasses envoyées", "#fbbf24")}
      ${wHtml}
      ${renderTdcMovesHtml(d, Date.now())}
      <div class="fmz-ch-note">Historique conservé 30 jours, rempli à partir de la mise à jour du Worker. Attaques et convois : ceux vus par les membres équipés du script ou lus sur le forum.</div>
    `;
  }

  // Remplace le contenu d'un conteneur de panneaux en gardant la position de défilement du panneau ouvert.
  // Sans ça, chaque rafraîchissement (synchro, mise à jour des graphiques…) reconstruisait le panneau
  // et la page remontait en haut. `key` identifie ce qui est affiché : s'il change (autre onglet, autre joueur),
  // on repart en haut ; sinon on remet exactement la position précédente.
  function swapCardHtml(container, key, html) {
    const old = container.querySelector("#fmz-gb-card");
    const prevKey = container.dataset.fmzScrollKey || "";
    const savedTop = old ? old.scrollTop : 0;
    container.innerHTML = html;
    container.dataset.fmzScrollKey = key;
    const card = container.querySelector("#fmz-gb-card");
    if (!card || !old || prevKey !== key) return;
    card.classList.remove("fmz-hud-enter"); // pas de nouvelle animation d'ouverture à chaque rafraîchissement
    const restore = () => { if (card.isConnected && Math.abs(card.scrollTop - savedTop) > 1) card.scrollTop = savedTop; };
    restore();
    requestAnimationFrame(restore);
    setTimeout(restore, 120); // après le calcul de hauteur maximale (fitGlobalCards)
  }

  function renderGlobalBubble(forceRender = false) {
    if (!ensureContainersAttached()) return;
    injectGlobalBubbleStyles();

    const leftDock = document.getElementById("fmz-gb-left-dock");
    const root = document.getElementById("fmz-gb-root");
    const now = Date.now();
    const devUser = getDevUser();
    const collapsedMap = getCollapsedSections();

    const myAttacks = getOutgoingAttacksForCurrentUser(now);
    const allHunts = getAllActiveHunts(now);
    const myHunts = allHunts.filter((h) => samePseudo(h.player, devUser));
    const myConvoys = getConvoySummaryForUser(devUser, now);
    const myConvoyTotal = myConvoys.incoming.length + myConvoys.outgoing.length;

    const allAllianceAttacks = getAllAllianceAttacks(now);
    const incomingToMe = getIncomingAttacksForCurrentUser();
    const hasUrgentIncoming = incomingToMe.some((a) => (Number(a.arrivalAt || 0) - now) <= 30 * 60 * 1000);
    const openConvoyRequestsCount = getOrdersToDeliver(devUser).length; // livraisons que je dois effectuer

    const domeOpen = isGlobalBubbleOpen();
    const convoyOpen = isConvoyBubbleOpen();
    const allianceOpen = isAllianceBubbleOpen();
    const statsOpen = isStatsBubbleOpen();
    const playersOpen = isPlayersBubbleOpen();
    const scriptOpen = isScriptViewer() && scriptPanelOpen && !playersOpen && !statsOpen;
    const enemiesOpen = isEnemiesBubbleOpen();
    const enemyAttackCount = countAttacksOnEnemies(now);

    const leftDockSig = [
      devUser,
      statsOpen ? "1" : "0",
      playersOpen ? "1" : "0",
      scriptOpen ? "1" : "0",
      scriptOpen ? scriptVersionsRev : "",
      pendingAccess.length,
      selectedPlayerKey,
      selectedPlayerTab,
      playerInsightRev,
      insightRange,
      tdcMovesShowAll ? "1" : "0",
      allianceStatsPageOpen ? "1" : "0",
      allianceStatsTab,
      allianceStatsPeriod,
      tdcHistRev,
      historyRev,
      allAllianceAttacks.length,
      getAllActiveHunts(now).length,
      getOngoingDirectConvoys(now).length,
      convoyOrdersSig(now),
      syncStatus.state,
      syncStatus.label,
      updateAvailableInfo.available ? "1" : "0",
      updateAvailableInfo.remoteVersion,
      getStoredToken() ? "1" : "0"
    ].join("|");

    if (forceRender || leftDockSig !== lastLeftDockSig) {
      lastLeftDockSig = leftDockSig;

      const playerCardHtml = playersOpen
        ? `<div id="fmz-gb-card" class="fmz-gb-card fmz-player-page fmz-hud-enter">${renderPlayersPageHtml(devUser, now)}</div>`
        : "";

      const statsCardHtml =
        statsOpen && !playersOpen
          ? `<div id="fmz-gb-card" class="fmz-gb-card fmz-hud-enter">${buildAllianceStatsPageHtml(devUser, now)}</div>`
          : "";

      const scriptCardHtml = scriptOpen
        ? `<div id="fmz-gb-card" class="fmz-gb-card fmz-hud-enter">${buildScriptVersionsHtml(now)}</div>`
        : "";

      const leftDockHtml = `
        ${playerCardHtml}
        ${statsCardHtml}
        ${scriptCardHtml}
        <div class="fmz-gb-top-row">${buildAuthFabHtml()}${buildUpdateLinkHtml()}</div>
        <div class="fmz-gb-dock">
          <button id="fmz-gb-st-fab" class="fmz-gb-fab stats ${statsOpen ? "active" : ""}" type="button" title="Tableau de bord ${OWN_ALLIANCE_TAG}">
            <span>${fmzIcon("grid")}${OWN_ALLIANCE_TAG}</span>
          </button>
          <button id="fmz-gb-pl-fab" class="fmz-gb-fab players ${playersOpen ? "active" : ""}" type="button" title="Fiche joueur (${esc(devUser)})">
            <span>${fmzIcon("user")}Joueur</span>
          </button>
          ${isScriptViewer() ? `<button id="fmz-gb-sv-fab" class="fmz-gb-fab players ${scriptOpen ? "active" : ""}" type="button" title="Versions du script (réservé à DEADKAT)"><span>${fmzIcon("scroll")}Script${pendingAccess.length ? ` 🔔${pendingAccess.length}` : ""}</span></button>` : ""}
        </div>
      `;
      swapCardHtml(
        leftDock,
        ["pl", scriptOpen ? 1 : 0, playersOpen ? 1 : 0, selectedPlayerKey, selectedPlayerTab, statsOpen ? 1 : 0, allianceStatsPageOpen ? 1 : 0, allianceStatsTab, allianceStatsPeriod].join("|"),
        leftDockHtml
      );
      refreshTabScrollHints();
    }

    const domeCount = myAttacks.length + myHunts.length + myConvoyTotal;

    let cardHtml = "";
    if (!playersOpen) {
      if (domeOpen) {
        const attacksHtml = !myAttacks.length
          ? `<div class="fmz-gb-empty">Aucune attaque envoyée en cours.</div>`
          : myAttacks
              .slice()
              .sort((x, y) => Number(x.arrivalAt || 0) - Number(y.arrivalAt || 0))
              .map((a) => renderAttackCardHtml(a, now, devUser))
              .join("");

        const allHuntsHtml = !allHunts.length
          ? `<div class="fmz-gb-empty">Aucune chasse en cours.</div>`
          : allHunts
              .slice()
              .sort((x, y) => Number(x.arrivalAt || 0) - Number(y.arrivalAt || 0))
              .map((h) => renderHuntCardHtml(h, now))
              .join("");

        const huntsHtml = !myHunts.length
          ? `<div class="fmz-gb-empty">Aucune chasse en cours.</div>`
          : myHunts
              .slice()
              .sort((x, y) => Number(x.arrivalAt || 0) - Number(y.arrivalAt || 0))
              .map((h) => renderHuntCardHtml(h, now))
              .join("");

        const convoysHtml = !myConvoyTotal
          ? `<div class="fmz-gb-empty">Aucun convoi en cours.</div>`
          : myConvoys.incoming
              .concat(myConvoys.outgoing)
              .map((c) => {
                const leftSec = Math.max(0, Math.ceil((Number(c.arrivalAt || 0) - now) / 1000));
                return `
                  <div class="fmz-gb-row">
                    <div class="fmz-gb-row-top">
                      <span>🚚 <b>${pnLinkHtml(c.fromName)}</b> → <b>${pnLinkHtml(c.toName)}</b></span>
                      <span class="fmz-gb-cd" data-cd="${c.arrivalAt}">${formatDuration(leftSec)}</span>
                    </div>
                    <div class="fmz-gb-sub">🪵 ${formatNumber(c.wood)} · 🍎 ${formatNumber(c.apples)}${convoyAntsHtml(c)}</div>
                  </div>
                `;
              })
              .join("");

        cardHtml = `
          <div id="fmz-gb-card" class="fmz-gb-card fmz-hud-enter">
            <div class="fmz-gb-head">
              <b>🏛️ Dôme · ${esc(devUser)}</b>
              <div class="fmz-gb-head-actions">
                ${discordHeadBtnHtml()}
                <button id="fmz-gb-account-btn" class="fmz-gb-btn" type="button" title="Compte : connexion, inscription, déconnexion">🔐 Compte</button>
                <button id="fmz-gb-refresh" class="fmz-gb-btn" type="button" title="Rafraîchir maintenant">🔄</button>
                <button id="fmz-gb-close" class="fmz-gb-btn" type="button" title="Réduire">Réduire ▾</button>
              </div>
            </div>
            <div class="fmz-gb-status-bar">
              ${renderSyncStatusHtml()}
            </div>
            ${renderSectionBlock("dome_all_hunts", "🌍 Chasses en cours", allHunts.length, allHuntsHtml, "hunt", !!collapsedMap.dome_all_hunts)}
            ${renderSectionBlock("dome_hunts", "🏹 Mes chasses", myHunts.length, huntsHtml, "hunt", !!collapsedMap.dome_hunts)}
            ${renderSectionBlock("dome_attacks", "⚔️ Mes attaques", myAttacks.length, attacksHtml, "danger", !!collapsedMap.dome_attacks)}
            ${renderSectionBlock("dome_convoys", "🚚 Mes convois", myConvoyTotal, convoysHtml, "in", !!collapsedMap.dome_convoys)}
          </div>
        `;
      } else if (allianceOpen) {
        cardHtml = `<div id="fmz-gb-card" class="fmz-gb-card fmz-hud-enter">${buildAllianceBubbleHtml(devUser, now, collapsedMap)}</div>`;
      } else if (convoyOpen) {
        cardHtml = `<div id="fmz-gb-card" class="fmz-gb-card fmz-cv-wide fmz-hud-enter">${buildConvoyBubbleHtml(devUser, now, collapsedMap)}</div>`;
      } else if (enemiesOpen) {
        cardHtml = `<div id="fmz-gb-card" class="fmz-gb-card fmz-hud-enter">${buildEnemiesBubbleHtml(devUser, now, collapsedMap)}</div>`;
      }
    }

    const activeInputs = Array.from(document.querySelectorAll("#fmz-gb-card input, #fmz-gb-card textarea, #fmz-gb-card select"));
    // Ne jamais redessiner pendant une saisie : ni dans nos cartes, ni dans un champ du jeu (clavier mobile)
    const ae = document.activeElement;
    const isTypingInGame = !!(ae && /^(INPUT|TEXTAREA|SELECT)$/.test(ae.tagName) && !ae.closest("#fmz-gb-auth"));
    const isTypingInCard = isTypingInGame || activeInputs.some((el) => document.activeElement === el);

    const rootSig = [
      devUser,
      domeOpen ? "1" : "0",
      convoyOpen ? "1" : "0",
      allianceOpen ? "1" : "0",
      playersOpen ? "1" : "0",
      enemiesOpen ? "1" : "0",
      enemiesOpen ? enemiesSig(now) : getEnemies().length + ":" + enemyAttackCount,
      accountDrawerOpen ? "1" : "0",
      allianceAttackFilter,
      allianceAttackSort,
      domeCount,
      allHunts.length,
      allAllianceAttacks.length,
      openConvoyRequestsCount,
      convoyOrdersSig(now),
      hasUrgentIncoming ? "1" : "0",
      syncStatus.state,
      syncStatus.label,
      updateAvailableInfo.available ? "1" : "0",
      updateAvailableInfo.remoteVersion,
      lastCommerceMessage
    ].join("|");

    if (!isTypingInCard && (forceRender || rootSig !== lastRootSig)) {
      lastRootSig = rootSig;
      const rootHtml = `
        ${cardHtml}
        ${isScriptViewer() ? `<div class="fmz-gb-dock"><button id="fmz-gb-sch-fab" class="fmz-gb-fab players ${schedPanelOpen ? "active" : ""}" type="button" title="Attaque programmée (réservé à DEADKAT)"><span>${fmzIcon("calendar")}</span></button></div>` : ""}
        <div class="fmz-gb-dock">
          <button id="fmz-gb-al-fab" class="fmz-gb-fab alliance ${allianceOpen ? "active" : ""} ${hasUrgentIncoming ? "alert" : ""}" type="button" title="Attaques alliance">
            <span>${fmzIcon("swords")}Attaques</span>
            ${fmzPill(allAllianceAttacks.length)}
          </button>
          <button id="fmz-gb-en-fab" class="fmz-gb-fab enemies ${enemiesOpen ? "active" : ""} ${enemyAttackCount ? "hot" : ""}" type="button" title="Ennemis">
            <span>${fmzIcon("target")}Ennemis</span>
            ${fmzPill(enemyAttackCount)}
          </button>
          <button id="fmz-gb-pos-fab" class="fmz-gb-fab position ${document.getElementById("fmz-pos-page") ? "active" : ""}" type="button" title="Position">
          <span><svg class="fmz-ico" viewBox="0 0 24 24" fill="none" stroke="#c084fc" stroke-width="2" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.800-7 11-7 11z"/><circle cx="12" cy="10" r="2.5"/></svg>Position</span>
          ${fmzPill((readMembersAuth() || { names: [] }).names.length)}
        </button>
        <button id="fmz-gb-cv-fab" class="fmz-gb-fab convoy ${convoyOpen ? "active" : ""}" type="button" title="Convois">
            <span>${fmzIcon("truck")}Convois</span>
            ${fmzPill(openConvoyRequestsCount)}
          </button>
          <button id="fmz-gb-fab" class="fmz-gb-fab ${domeOpen ? "active" : ""}" type="button" title="Dôme">
            <span>${fmzIcon("dome")}Dôme</span>
            ${fmzPill(domeCount)}
          </button>
        </div>
      `;
      swapCardHtml(root, ["rt", domeOpen ? 1 : 0, allianceOpen ? 1 : 0, convoyOpen ? 1 : 0, enemiesOpen ? 1 : 0, playersOpen ? 1 : 0].join("|"), rootHtml);

      const alFab = document.getElementById("fmz-gb-al-fab");
      const cvFab = document.getElementById("fmz-gb-cv-fab");
      const dmFab = document.getElementById("fmz-gb-fab");
      if (prevPillCounts.alliance !== null && allAllianceAttacks.length > prevPillCounts.alliance && alFab) {
        alFab.classList.remove("fmz-pill-pop");
        void alFab.offsetWidth;
        alFab.classList.add("fmz-pill-pop");
      }
      if (prevPillCounts.convoy !== null && openConvoyRequestsCount > prevPillCounts.convoy && cvFab) {
        cvFab.classList.remove("fmz-pill-pop");
        void cvFab.offsetWidth;
        cvFab.classList.add("fmz-pill-pop");
      }
      if (prevPillCounts.dome !== null && domeCount > prevPillCounts.dome && dmFab) {
        dmFab.classList.remove("fmz-pill-pop");
        void dmFab.offsetWidth;
        dmFab.classList.add("fmz-pill-pop");
      }
      prevPillCounts.alliance = allAllianceAttacks.length;
      prevPillCounts.convoy = openConvoyRequestsCount;
      prevPillCounts.dome = domeCount;
    }

    document.querySelectorAll("[data-cd]").forEach((el) => {
      const targetMs = Number(el.getAttribute("data-cd") || 0);
      const sec = Math.max(0, Math.ceil((targetMs - now) / 1000));
      const prefix = el.textContent && el.textContent.startsWith("⏳") ? "⏳ " : "";
      el.textContent = prefix + formatDuration(sec);
    });

    scheduleFitCards();
  }

  function handleGlobalBubbleClick(e) {
    const target = e.target;
    if (!target || !target.closest) return;

    if (target.closest("#fmz-guide-next")) { advanceGuide(); return; }
    if (target.closest("#fmz-guide-skip")) { endGuide(); return; }

    // Un autre menu s'ouvre : l'onglet Script (DEADKAT) se referme
    if (target.closest("#fmz-gb-st-fab, #fmz-gb-pl-fab, #fmz-gb-fab, #fmz-gb-al-fab, #fmz-gb-cv-fab, #fmz-gb-en-fab, [data-dashboard-player]")) {
      scriptPanelOpen = false;
    }
    if (target.closest("#fmz-gb-sv-fab")) {
      if (!isScriptViewer()) return;
      const next = !scriptPanelOpen;
      scriptPanelOpen = next;
      if (next) {
        allianceStatsPageOpen = false;
        setPlayersBubbleOpen(false);
        setStatsBubbleOpen(false);
        setGlobalBubbleOpen(false);
        setConvoyBubbleOpen(false);
        setAllianceBubbleOpen(false);
        setEnemiesBubbleOpen(false);
        loadAccessUsers();
        requestPresenceRefresh().then(() => { scriptVersionsRev++; renderGlobalBubble(true); });
      }
      renderGlobalBubble(true);
      return;
    }
    const accBtn = target.closest("[data-acc-set]");
    if (accBtn) {
      if (!isScriptViewer()) return;
      setAccessFor(accBtn.getAttribute("data-acc-user") || "", accBtn.getAttribute("data-acc-set") || "");
      return;
    }
    const pwdBtn = target.closest("[data-pwd-reset]");
    if (pwdBtn) {
      if (!isScriptViewer()) return;
      resetPasswordFor(pwdBtn.getAttribute("data-pwd-reset") || "");
      return;
    }
    if (target.closest("#fmz-gb-sv-close")) {
      scriptPanelOpen = false;
      renderGlobalBubble(true);
      return;
    }
    if (target.closest("#fmz-gb-sv-refresh")) {
      loadAccessUsers();
        requestPresenceRefresh().then(() => { scriptVersionsRev++; renderGlobalBubble(true); });
      return;
    }

    const openPlayerEl = target.closest("[data-open-player]");
    if (openPlayerEl) {
      e.preventDefault();
      e.stopPropagation();
      openPlayerSheet(openPlayerEl.getAttribute("data-open-player") || "");
      return;
    }

    const secHeader = target.closest("[data-toggle-sec]");
    if (secHeader && secHeader.closest("#fmz-gb-card")) {
      const secKey = secHeader.getAttribute("data-toggle-sec");
      const nowCollapsed = toggleSectionCollapsed(secKey);
      const secEl = secHeader.closest(".fmz-gb-sec");
      if (secEl) {
        secEl.classList.toggle("collapsed", nowCollapsed);
        const arrow = secHeader.querySelector(".fmz-gb-sec-arrow");
        if (arrow) arrow.textContent = nowCollapsed ? "▸" : "▾";
      }
      return;
    }

    const filterBtn = target.closest("[data-al-filter]");
    if (filterBtn && filterBtn.closest("#fmz-gb-card")) {
      allianceAttackFilter = filterBtn.getAttribute("data-al-filter") || "all";
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("[data-res-diag-open]")) {
      showResourceDiag();
      return;
    }

    const dashPlayerBtn = target.closest("[data-dashboard-player]");
    if (dashPlayerBtn && dashPlayerBtn.closest("#fmz-gb-card")) {
      selectedPlayerKey = dashPlayerBtn.getAttribute("data-dashboard-player") || normalizePseudo(getDevUser());
      selectedPlayerTab = "combats";
      setPlayersBubbleOpen(true);
      renderGlobalBubble(true);
      return;
    }

    const insightRangeBtn = target.closest("[data-insight-range]");
    if (insightRangeBtn && insightRangeBtn.closest("#fmz-gb-card")) {
      insightRange = insightRangeBtn.getAttribute("data-insight-range") === "d7" ? "d7" : "d1";
      renderGlobalBubble(true);
      return;
    }

    const tdcMoreBtn = target.closest("[data-tdc-more]");
    if (tdcMoreBtn && tdcMoreBtn.closest("#fmz-gb-card")) {
      tdcMovesShowAll = !tdcMovesShowAll;
      renderGlobalBubble(true);
      return;
    }

    const playerTabBtn = target.closest("[data-player-tab]");
    if (playerTabBtn && playerTabBtn.closest("#fmz-gb-card")) {
      selectedPlayerTab = playerTabBtn.getAttribute("data-player-tab") || "combats";
      renderGlobalBubble(true);
      return;
    }

    const bldgHubTabBtn = target.closest("[data-bldg-hub-tab]");
    if (bldgHubTabBtn && bldgHubTabBtn.closest("#fmz-gb-card")) {
      buildingHubTab = bldgHubTabBtn.getAttribute("data-bldg-hub-tab") || "buildings";
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-ap-open")) {
      allianceStatsPageOpen = true;
      recordAllianceHistory(true);
      renderGlobalBubble(true);
      return;
    }

    const apPeriodBtn = target.closest("[data-ap-period]");
    if (apPeriodBtn && apPeriodBtn.closest("#fmz-gb-card")) {
      allianceStatsPeriod = [1, 7, 30].includes(Number(apPeriodBtn.getAttribute("data-ap-period")))
        ? Number(apPeriodBtn.getAttribute("data-ap-period"))
        : 7;
      renderGlobalBubble(true);
      return;
    }

    const tdcHunterBtn = target.closest("[data-tdc-hunter]");
    if (tdcHunterBtn) {
      tdcHunterTab = tdcHunterBtn.getAttribute("data-tdc-hunter") || "";
      tdcHistRev++;
      renderGlobalBubble(true);
      return;
    }
    const tdcChartEl = target.closest("[data-tdc-chart]");
    if (tdcChartEl && tdcChartEl.closest("#fmz-gb-card")) {
      handleTdcChartTap(e, tdcChartEl);
      return;
    }

    const apTabBtn = target.closest("[data-ap-tab]");
    if (apTabBtn && apTabBtn.closest("#fmz-gb-card")) {
      allianceStatsTab = apTabBtn.getAttribute("data-ap-tab") || "hunts";
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-ap-reset")) {
      if (window.confirm("Remettre à zéro l'historique des stats (chassé, floods, attaques, convois) sur ce navigateur ?\nLe graphique du TDC n'est pas concerné.")) {
        resetAllianceHistory();
        renderGlobalBubble(true);
      }
      return;
    }

    if (target.closest("#fmz-gb-ap-back")) {
      allianceStatsPageOpen = false;
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-ap-close")) {
      allianceStatsPageOpen = false;
      setStatsBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }

    // Un autre menu s'ouvre : le menu Ennemis se referme
    if (target.closest("#fmz-gb-st-fab, #fmz-gb-pl-fab, #fmz-gb-fab, #fmz-gb-al-fab, #fmz-gb-cv-fab")) {
      setEnemiesBubbleOpen(false);
    }

    if (target.closest("#fmz-gb-en-fab")) {
      const next = !isEnemiesBubbleOpen();
      setEnemiesBubbleOpen(next);
      if (next) {
        enemyUiMsg = "";
        setPlayersBubbleOpen(false);
        setStatsBubbleOpen(false);
        setGlobalBubbleOpen(false);
        setConvoyBubbleOpen(false);
        setAllianceBubbleOpen(false);
      }
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-en-close")) {
      setEnemiesBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-en-add-btn")) {
      e.preventDefault();
      handleEnemyAdd();
      return;
    }

    const enDelBtn = target.closest("[data-en-del]");
    if (enDelBtn && enDelBtn.closest("#fmz-gb-card")) {
      e.preventDefault();
      const name = enDelBtn.getAttribute("data-en-del") || "";
      if (!isEnemyAdmin() || !name) return;
      if (enDelBtn.getAttribute("data-confirm") !== "1") {
        // Confirmation sur le bouton lui-même (deuxième appui)
        enDelBtn.setAttribute("data-confirm", "1");
        enDelBtn.textContent = `⚠️ Confirmer le retrait de ${name}`;
        return;
      }
      sendEnemyOp({ op: "removeEnemy", name }, `✅ ${name} retiré des ennemis.`);
      return;
    }

    if (target.closest("#fmz-gb-st-fab")) {
      const next = !isStatsBubbleOpen();
      allianceStatsPageOpen = next; // l'onglet LDDLP ouvre directement les statistiques (plus de liste des membres)
      setStatsBubbleOpen(next);
      if (next) {
        recordAllianceHistory(true);
        requestPresenceRefresh().then(() => renderGlobalBubble(true));
        setPlayersBubbleOpen(false);
        setGlobalBubbleOpen(false);
        setConvoyBubbleOpen(false);
        setAllianceBubbleOpen(false);
      }
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-st-close")) {
      allianceStatsPageOpen = false;
      setStatsBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-pl-fab")) {
      const next = !isPlayersBubbleOpen();
      setPlayersBubbleOpen(next);
      if (next) {
        if (!selectedPlayerKey) selectedPlayerKey = normalizePseudo(getDevUser());
        setStatsBubbleOpen(false);
        setGlobalBubbleOpen(false);
        setConvoyBubbleOpen(false);
        setAllianceBubbleOpen(false);
      }
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-pl-close")) {
      setPlayersBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-fab")) {
      const next = !isGlobalBubbleOpen();
      setGlobalBubbleOpen(next);
      if (next) {
        setPlayersBubbleOpen(false);
        setStatsBubbleOpen(false);
        setConvoyBubbleOpen(false);
        setAllianceBubbleOpen(false);
      }
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-close")) {
      setGlobalBubbleOpen(false);
      accountDrawerOpen = false;
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-al-fab")) {
      const next = !isAllianceBubbleOpen();
      setAllianceBubbleOpen(next);
      if (next) {
        setPlayersBubbleOpen(false);
        setStatsBubbleOpen(false);
        setGlobalBubbleOpen(false);
        setConvoyBubbleOpen(false);
      }
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-al-close")) {
      setAllianceBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-cv-fab")) {
      const next = !isConvoyBubbleOpen();
      setConvoyBubbleOpen(next);
      if (next) {
        setPlayersBubbleOpen(false);
        setStatsBubbleOpen(false);
        setGlobalBubbleOpen(false);
        setAllianceBubbleOpen(false);
      }
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-cv-close")) {
      setConvoyBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }

    if (target.closest("#fmz-gb-refresh")) {
      if (IS_HUNT_PAGE) reconcileHunts();
      if (IS_ATTACK_PAGE) reconcileArmeeAttacks();
      if (IS_COMMERCE) reconcileCommerceConvoys();
      if (IS_CONSTRUCTION) scrapeConstructionPage(true);
      if (IS_LABORATOIRE) scrapeLaboratoirePage(true);
      scrapeAllianceMembersTdc(true);
      refreshMembersInBackground(true);
      refreshOwnProfilePagesInBackground(true);
      checkScriptUpdate(true);
      Object.keys(playerInsightCache).forEach((k) => { playerInsightCache[k].at = 0; }); // graphiques + alertes rechargés
      pullFromWorker(true).finally(() => renderGlobalBubble(true));
      return;
    }

    if (target.closest("#fmz-gb-account-btn") || target.closest("#fmz-gb-auth-fab")) {
      openAuthPanel(getStoredToken() ? undefined : authUi.mode, "");
      return;
    }

    if (target.closest("#fmz-gb-pseudo-save")) {
      if (isSessionLocked()) {
        accountDrawerOpen = false;
        renderGlobalBubble(true);
        return;
      }
      const inp = document.getElementById("fmz-gb-pseudo-input");
      if (inp && inp.value.trim()) {
        setDevUser(inp.value.trim());
        accountDrawerOpen = false;
        pullFromWorker(true).finally(() => renderGlobalBubble(true));
      }
      return;
    }

    const odBtn = target.closest("[data-od-act]");
    if (odBtn) {
      const act = odBtn.getAttribute("data-od-act");
      const id = odBtn.getAttribute("data-od-id") || "";

      if (act === "clear") {
        if (!isConvoyAdmin()) return;
        if (!window.confirm("Annuler tous les ordres de convois en cours ?")) return;
        adminOrderAction("clear").then((res) => {
          lastCommerceMessage = res.message;
          showImportedToast(res.ok ? "Ordres annulés" : "Échec de l'annulation");
          refreshOrdersUi();
        });
        return;
      }

      const o = convoyOrders.find((item) => item && String(item.id) === String(id));
      if (!o) return;

      if (act === "reqapples") {
        if (!isOrderReceiver(o, getDevUser()) && !isConvoyAdmin()) return;
        const reqCard = target.closest("[data-od-card]");
        const reqInp = reqCard ? reqCard.querySelector('[data-od-f="applespct"]') : null;
        const pct = Math.max(0, Math.min(100, clampNonNegativeInt(reqInp ? reqInp.value : applesPctDrafts[id])));
        requestApplesPct(o, pct).then((res) => {
          delete applesPctDrafts[id];
          lastCommerceMessage = res.message;
          showImportedToast(res.ok ? (pct > 0 ? `Demande : ${pct} % de pommes` : "Demande retirée") : "Échec de la demande");
          refreshOrdersUi();
        });
        return;
      }

      if (act === "cancel") {
        if (!isConvoyAdmin()) return;
        if (!window.confirm(`Annuler l'ordre ${playerDisplayName(o.from)} → ${playerDisplayName(o.to)} (${formatNumber(o.amount)}) ?`)) return;
        adminOrderAction("cancel", id).then((res) => {
          lastCommerceMessage = res.message;
          showImportedToast(res.ok ? "Ordre annulé" : "Échec de l'annulation");
          refreshOrdersUi();
        });
        return;
      }

      if (act === "reshare") {
        if (!canReshareOrders(getDevUser())) return;
        reshareOrder(o).then((res) => {
          lastCommerceMessage = res.message;
          showImportedToast(res.message);
          refreshOrdersUi();
        });
        return;
      }

      // Toute autre action concerne la livraison : réservée au donneur
      if (!canDeliverOrder(o, getDevUser())) {
        lastCommerceMessage = `🔒 Seul ${playerDisplayName(o.from)} peut livrer cet ordre.`;
        renderGlobalBubble(true);
        return;
      }

      const rem = orderRemaining(o);
      const card = target.closest("[data-od-card]");
      const woodInp = card ? card.querySelector('[data-od-f="wood"]') : null;
      const applesInp = card ? card.querySelector('[data-od-f="apples"]') : null;
      const split = orderRemainingSplit(o);

      const OD_PCT = { pct15: 0.15, pct30: 0.3, pct49: 0.49 };
      if (act === "allwood" || OD_PCT[act]) {
        delete convoyBlocked[id];
        let nextWood;
        let nextApples;
        if (act === "allwood") {
          // Tout le reste, réparti selon la demande de pommes du receveur
          nextWood = split.wood;
          nextApples = split.apples;
        } else {
          // 49 % (et non 50 %) : évite deux convois strictement identiques, pris pour des doublons
          const part = Math.max(1, Math.floor(rem * OD_PCT[act]));
          nextApples = split.pct > 0 ? Math.min(split.apples, Math.round(part * split.pct / 100)) : 0;
          nextWood = Math.max(0, Math.min(part - nextApples, rem - nextApples));
        }
        convoyDrafts[id] = { wood: nextWood, apples: nextApples };
        if (woodInp) woodInp.value = String(nextWood);
        if (applesInp) applesInp.value = String(nextApples);
        return;
      }

      if (act === "send" || act === "sendforce") {
        const dr = convoyDrafts[id] || {};
        const blocked = convoyBlocked[id];
        const rawWood = woodInp ? woodInp.value : (dr.wood !== undefined ? dr.wood : (blocked ? blocked.wood : split.wood));
        const rawApples = applesInp ? applesInp.value : (dr.apples !== undefined ? dr.apples : split.apples);
        const res = prepareOrderDelivery({
          orderId: id,
          rawWood,
          rawApples,
          redirectToCommerce: true,
          force: act === "sendforce"
        });
        if (res.blocked) convoyBlocked[id] = { wood: res.wood, message: res.message };
        else delete convoyBlocked[id];
        lastCommerceMessage = res.message;
        renderGlobalBubble(true);
      }
    }
  }

  function handleGlobalBubbleChange(e) {
    const target = e.target;
    if (!target || !target.closest) return;

    if (target.id === "fmz-gb-player-select") {
      selectedPlayerKey = target.value || normalizePseudo(getDevUser());
      renderGlobalBubble(true);
      return;
    }

    if (target.matches("[data-od-f]")) {
      const field = target.getAttribute("data-od-f");
      const id = target.getAttribute("data-od-id");
      if (field === "applespct") {
        applesPctDrafts[id] = Math.max(0, Math.min(100, clampNonNegativeInt(target.value)));
        return;
      }
      const o = convoyOrders.find((item) => item && String(item.id) === String(id));
      const rem = o ? orderRemaining(o) : 0;
      const card = target.closest("[data-od-card]");
      const otherInp = card ? card.querySelector(`[data-od-f="${field === "wood" ? "apples" : "wood"}"]`) : null;
      const other = otherInp ? Math.min(clampNonNegativeInt(otherInp.value), rem) : 0;
      // bois + pommes ne peuvent pas dépasser le reste à livrer de l'ordre
      const clamped = Math.min(clampNonNegativeInt(target.value), Math.max(0, rem - other));
      if (String(clamped) !== String(target.value)) {
        target.value = String(clamped);
      }
      convoyDrafts[id] = field === "wood" ? { wood: clamped, apples: other } : { wood: other, apples: clamped };
      delete convoyBlocked[id];
    }
  }

  function handleGlobalBubbleKeydown(e) {
    if (e.key === "Enter" && e.target && e.target.id === "fmz-gb-pseudo-input") {
      e.preventDefault();
      const saveBtn = document.getElementById("fmz-gb-pseudo-save");
      if (saveBtn) saveBtn.click();
    }
  }

  function handleOutsideClickCollapse(e) {
    const anyOpen =
      isGlobalBubbleOpen() || isConvoyBubbleOpen() || isAllianceBubbleOpen() ||
      isStatsBubbleOpen() || isPlayersBubbleOpen() || scriptPanelOpen;
    if (!anyOpen) return;
    const path = typeof e.composedPath === "function" ? e.composedPath() : [];
    const isOwnUi = (el) => el && el.id && (el.id === "fmz-gb-root" || el.id === "fmz-gb-left-dock" || el.id === "fmz-gb-auth" || el.id === "fmz-gb-guide" || String(el.id).startsWith("fmz-inline"));
    let inside = path.some(isOwnUi);
    if (!inside && !path.length && e.target && e.target.closest) {
      inside = !!e.target.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #fmz-gb-guide");
    }
    if (inside) return;
    setGlobalBubbleOpen(false);
    setConvoyBubbleOpen(false);
    setAllianceBubbleOpen(false);
    setStatsBubbleOpen(false);
    setPlayersBubbleOpen(false);
    scriptPanelOpen = false;
    allianceStatsPageOpen = false;
    accountDrawerOpen = false;
    renderGlobalBubble(true);
  }

  // ---- Onglets défilants : dégradé tant qu'il y a une suite, onglet actif centré ----
  function refreshTabScrollHints() {
    document.querySelectorAll(".fmz-ap-tabs").forEach((el) => {
      if (!el.dataset.fmzCentered) {
        el.dataset.fmzCentered = "1";
        const act = el.querySelector(".fmz-gb-tab.active");
        if (act) {
          const a = act.getBoundingClientRect();
          const c = el.getBoundingClientRect();
          el.scrollLeft += (a.left + a.width / 2) - (c.left + c.width / 2);
        }
      }
      el.classList.toggle("fmz-at-end", el.scrollLeft + el.clientWidth >= el.scrollWidth - 4);
    });
  }

  // ---- Mini-guide de premier lancement (jamais bloquant) ----
  const GUIDE_KEY = "fmz_guide_seen_v1";
  const GUIDE_STEPS = [
    { sel: "#fmz-gb-st-fab", title: "📊 Tableau de bord", text: "Touche ici pour ouvrir le classement de l'alliance. Touche ensuite un joueur pour ouvrir sa fiche." },
    { sel: "#fmz-gb-pl-fab", title: "👤 Joueur", text: "Ta fiche, ou celle d'un membre : combats et livraisons." },
    { sel: "#fmz-gb-al-fab", title: "🛡️ Attaques", text: "Toutes les attaques de l'alliance, avec filtres, tri et compte à rebours." },
    { sel: "#fmz-gb-cv-fab", title: "🚚 Convois", text: "Les ordres de convois (partage des ressources) : tes livraisons à effectuer et ce que tu dois recevoir." },
    { sel: "#fmz-gb-en-fab", title: "🎯 Ennemis", text: "Les ennemis désignés par DEADKAT : attaques en cours sur chacun et temps de trajet de tous les membres. Ils apparaissent aussi sur la carte du forum." },
    { sel: "#fmz-gb-fab", title: "🏛️ Dôme", text: "Tes chasses, tes attaques et tes convois en cours. Le ▴ au-dessus d'un bouton indique qu'il ouvre un panneau ; « Réduire ▾ » le referme." }
  ];
  let guideStep = -1;

  function guideSeen() {
    try { return localStorage.getItem(GUIDE_KEY) === "1"; } catch (e) { return false; }
  }

  function positionGuideRing() {
    const ring = document.getElementById("fmz-gb-guide-ring");
    if (!ring || guideStep < 0) return;
    const step = GUIDE_STEPS[guideStep];
    const el = step && document.querySelector(step.sel);
    if (!el) { ring.style.display = "none"; return; }
    const r = el.getBoundingClientRect();
    ring.style.display = "block";
    ring.style.left = (r.left - 4) + "px";
    ring.style.top = (r.top - 4) + "px";
    ring.style.width = (r.width + 8) + "px";
    ring.style.height = (r.height + 8) + "px";
  }

  function renderGuide() {
    let box = document.getElementById("fmz-gb-guide");
    let ring = document.getElementById("fmz-gb-guide-ring");
    if (guideStep < 0 || guideStep >= GUIDE_STEPS.length) {
      if (box) box.remove();
      if (ring) ring.remove();
      return;
    }
    if (!document.body) return;
    injectGlobalBubbleStyles();
    if (!box) {
      box = document.createElement("div");
      box.id = "fmz-gb-guide";
      document.body.appendChild(box);
    }
    if (!ring) {
      ring = document.createElement("div");
      ring.id = "fmz-gb-guide-ring";
      document.body.appendChild(ring);
    }
    const s = GUIDE_STEPS[guideStep];
    const last = guideStep === GUIDE_STEPS.length - 1;
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;gap:8px">
        <b style="color:#f8fafc;font-size:13px">${esc(s.title)}</b>
        <span style="color:#94a3b8;font-size:11px">${guideStep + 1}/${GUIDE_STEPS.length}</span>
      </div>
      <div style="margin:6px 0 10px">${esc(s.text)}</div>
      <div style="display:flex;gap:8px;justify-content:flex-end">
        <button id="fmz-guide-skip" class="fmz-gb-btn" type="button">Passer</button>
        <button id="fmz-guide-next" class="fmz-gb-btn primary" type="button">${last ? "Compris ✓" : "Suivant ›"}</button>
      </div>`;
    positionGuideRing();
  }

  function startGuide(force = false) {
    if (!force && guideSeen()) return false;
    if (!document.getElementById("fmz-gb-st-fab")) return false;
    guideStep = 0;
    renderGuide();
    return true;
  }

  function endGuide() {
    guideStep = -1;
    try { localStorage.setItem(GUIDE_KEY, "1"); } catch (e) {}
    renderGuide();
  }

  function advanceGuide() {
    guideStep++;
    if (guideStep >= GUIDE_STEPS.length) { endGuide(); return; }
    renderGuide();
  }

  // Premier lancement : on attend que la fenêtre de connexion soit fermée, sans jamais bloquer
  function tryStartGuide(attempt = 0) {
    if (guideSeen() || guideStep >= 0) return;
    if (attempt > 10) return;
    if (authUi.open || !document.getElementById("fmz-gb-st-fab")) {
      setTimeout(() => tryStartGuide(attempt + 1), 4000);
      return;
    }
    startGuide(false);
  }

  function bindGlobalBubbleEvents() {
    if (document.body.dataset.fmzGbEventsBound === "1") return;
    document.body.dataset.fmzGbEventsBound = "1";
    document.addEventListener("click", handleOutsideClickCollapse, true);
    document.addEventListener("click", handleGlobalBubbleClick);
    document.addEventListener("input", handleGlobalBubbleChange);
    document.addEventListener("change", handleGlobalBubbleChange);
    document.addEventListener("keydown", handleGlobalBubbleKeydown);
    document.addEventListener("scroll", refreshTabScrollHints, true);
    window.addEventListener("resize", positionGuideRing);
    bindAttackLaunchCapture();
  }

  // ===== Production de ressources et partage (page Ressources) =====
  // Tout le panneau est calcule sur une tranche de 24 h : production = TDC x 48. Moyenne = total / nombre de joueurs.
  // Part due : une recrue a droit a 30 % de la moyenne, les autres se partagent le reste a egalite.
  const PROD_MULT_24H = 48;
  const PROD_SHARE_RECRUE = 0.3;
  // Parts effectives : part d'une recrue + parts fixées joueur par joueur par DEADKAT (allianceCfg.shares).
  function getProdShares() {
    const o = allianceCfg.shares || {};
    const R = o.R !== undefined && o.R !== null && Number.isFinite(Number(o.R)) ? Number(o.R) : PROD_SHARE_RECRUE;
    const players = o.players && typeof o.players === "object" ? o.players : {};
    return { R, players };
  }
  // Hors recrues : un chasseur a droit a 25 % de plus qu'un passeur (poids 1,25), un grenier a 10 % de plus (poids 1,10).
  // Ce qui reste apres les recrues est reparti au prorata de ces poids, le total de l'alliance reste equilibre.
  const PROD_ROLE_WEIGHT = { C: 1.25, G: 1.1 };
  const prodRoleWeight = (role) => (PROD_ROLE_WEIGHT[role] !== undefined ? PROD_ROLE_WEIGHT[role] : 1);
  // Colonies : la colonie reverse automatiquement une part de sa production a son parent.
  // A modifier ici si une colonie change (pseudos en minuscules).
  const PROD_COLONIES = [
    { colony: "legrotteuh", parent: "spartiate61", pct: 0.29 },
    { colony: "peps", parent: "grenouilleqc101", pct: 0.29 }
  ];
  // Liste effective : celle enregistrée par DEADKAT (partagée par le Worker), sinon la liste par défaut ci-dessus.
  function getProdColonies() {
    return Array.isArray(allianceCfg.colonies) ? allianceCfg.colonies : PROD_COLONIES;
  }
  // Partenaires : Sage et bubu711 sortent du tableau principal quand DEADKAT saisit la quantité de TDC qui leur appartient.
  // TDC pris = quantité saisie − (TDC moyen 24 h de Sage + de bubu711) ; production = TDC pris × 48 ;
  // 70 % (réglable) leur reviennent, le reste profite à l'alliance. Sans quantité saisie, rien ne change.
  const PROD_PARTNER_KEYS = ["sage", "bubu711"];
  function getProdPartnersCfg() {
    const c = allianceCfg.partners;
    return c && Number(c.Q) > 0 ? c : null;
  }
  // rowsP : lignes des partenaires (avgTdc = TDC moyen 24 h) ; missing : partenaires dont le TDC est inconnu
  function computePartnersData(PT, rowsP, missing) {
    if (!PT) return null;
    const ownTdc = rowsP.reduce((t, r) => t + r.avgTdc, 0);
    const rawTaken = PT.Q - ownTdc;
    const taken = Math.max(0, rawTaken);
    const prod = taken * PROD_MULT_24H;
    const total = prod * PT.pct;
    const split = PT.split || {};
    const man = rowsP.filter((r) => split[r.key] !== undefined);
    const auto = rowsP.filter((r) => split[r.key] === undefined);
    const manualSum = man.reduce((t, r) => t + split[r.key], 0);
    const shareOf = {};
    man.forEach((r) => { shareOf[r.key] = split[r.key]; });
    const left = Math.max(0, 1 - manualSum);
    const w = auto.reduce((t, r) => t + r.avgTdc, 0);
    auto.forEach((r) => { shareOf[r.key] = left * (w > 0 ? r.avgTdc / w : 1 / auto.length); });
    const tot = Object.keys(shareOf).reduce((t, k) => t + shareOf[k], 0);
    const items = rowsP.map((r) => {
      const share = tot > 0 ? shareOf[r.key] / tot : 1 / rowsP.length;
      return { key: r.key, name: r.name, tdc: r.tdc, avgTdc: r.avgTdc, share, manual: split[r.key] !== undefined, amount: total * share, isLive: r.isLive };
    });
    return {
      Q: PT.Q, pct: PT.pct, ownTdc, rawTaken, taken, prod,
      toPartners: items.length ? total : 0,
      toAlliance: items.length ? prod - total : prod,
      items, missing: missing || []
    };
  }
  const PROD_OPEN_KEY = "fmz_prod_box_open_v1";
  const PROD_BOX_ID = "fmz-prod-box";
  let prodLastSig = "";

  function prodRoleLabel(t) {
    return ({ G: "Grenier", C: "Chasseur", P: "Passeur", R: "Recrue" })[t] || "Rôle ?";
  }

  function prodFmtPct(x, signed) {
    const v = Number(x) || 0;
    const txt = Math.abs(v).toFixed(1).replace(".", ",") + " %";
    if (!signed) return txt;
    return (v > 0 ? "+" : v < 0 ? "−" : "") + txt;
  }

  function prodFmtSigned(n) {
    const v = Math.round(Number(n) || 0);
    return (v > 0 ? "+" : v < 0 ? "−" : "") + formatNumber(Math.abs(v));
  }

  function prodFmtAge(ms) {
    const min = Math.max(0, Math.round(ms / 60000));
    if (min < 1) return "à l'instant";
    if (min < 60) return "il y a " + min + " min";
    const h = Math.floor(min / 60);
    if (h < 24) return "il y a " + h + " h " + (min % 60 ? (min % 60) + " min" : "");
    return "il y a " + Math.floor(h / 24) + " j";
  }

  // TDC affiche sur la page Ressources (valeur exacte et a jour du joueur connecte)
  function readLiveOwnTdc() {
    try {
      const m = (document.body.textContent || "").match(/Terrain de [Cc]hasse\s*:\s*([\d\s\u00a0\u202f]+)cm/);
      if (!m) return 0;
      const n = parseInt(m[1].replace(/[^\d]/g, ""), 10);
      return n > 0 ? n : 0;
    } catch (e) {
      return 0;
    }
  }

  // TDC moyen sur les dernières 24 h, pondéré par le temps passé à chaque valeur.
  // hist = points [horodatage, tdc] ; cur = TDC actuel ; curAt = moment où cur a été relevé.
  // Avant le premier point connu on suppose la première valeur ; sans historique, le TDC actuel est supposé constant.
  // Retourne { avg, coverMs } : coverMs = durée réellement couverte par l'historique (0 = aucun historique).
  // cap : modèle d'ouvrières (workersModel) ou nombre fixe → la production ne dépasse pas les ouvrières DISPONIBLES
  // à chaque instant (TDC utile = min(TDC, ouvrières(t))) : le plafond baisse pendant un convoi et remonte à son arrivée.
  function prodTdcAverage(hist, cur, curAt, now, cap) {
    const W = 24 * 60 * 60 * 1000;
    const model = cap && typeof cap === "object" ? cap : null;
    const fixed = !model && cap > 0 ? cap : Infinity;
    const capAt = (t) => (model ? workersFromModel(model, t) : fixed);
    const start = now - W;
    let pts = cleanTdcHist(hist).map((h) => [Math.min(h[0], now), h[1]]);
    let coverMs = 0;
    if (!pts.length) {
      pts = [[start, cur]];
    } else {
      const last = pts[pts.length - 1];
      if (last[1] !== cur) pts.push([Math.min(Math.max(curAt || now, last[0]), now), cur]);
      coverMs = Math.min(W, Math.max(0, now - pts[0][0]));
    }
    const cuts = new Set([start, now]);
    pts.forEach((p) => { if (p[0] > start && p[0] < now) cuts.add(p[0]); });
    workersBreakpoints(model, start, now).forEach((t) => cuts.add(t));
    const sorted = Array.from(cuts).sort((a, b) => a - b);
    let total = 0;
    for (let i = 0; i < sorted.length - 1; i++) {
      const a = sorted[i];
      const b = sorted[i + 1];
      if (!(b > a)) continue;
      let v = pts[0][1];
      for (let k = 0; k < pts.length; k++) { if (pts[k][0] <= a) v = pts[k][1]; else break; }
      total += Math.min(v, capAt(a)) * (b - a);
    }
    return { avg: total / W, coverMs };
  }

  function collectProductionData() {
    const auth = readMembersAuth();
    const map = readAllianceTdcMap();
    const ranks = readRankMap();
    const me = normalizePseudo(getDevUser());
    const live = readLiveOwnTdc();
    const now = Date.now();

    const entries = [];
    if (auth) {
      auth.names.forEach((n) => entries.push({ key: normalizePseudo(n), name: playerDisplayName(n) }));
    } else {
      Object.keys(map).forEach((k) => {
        if (!k || k.startsWith("_")) return;
        entries.push({ key: k, name: playerDisplayName((map[k] && map[k].pseudo) || k) });
      });
    }

    const rows = [];
    const unknown = [];
    const seen = new Set();
    entries.forEach((e) => {
      if (!e.key || seen.has(e.key)) return;
      seen.add(e.key);
      const entry = map[e.key];
      let tdc = entry && Number(entry.tdc) > 0 ? Math.floor(Number(entry.tdc)) : 0;
      let at = entry && Number(entry.updatedAt) > 0 ? Number(entry.updatedAt) : 0;
      let isLive = false;
      if (e.key === me && live > 0) {
        tdc = live;
        at = now;
        isLive = true;
      }
      if (tdc > 0) {
        const rk = ranks[e.key];
        const wModel = workersModel(e.name);
        const workers = wModel ? workersFromModel(wModel, now) : null;
        const av = prodTdcAverage(entry && entry.hist, tdc, at, now, wModel);
        rows.push({ key: e.key, name: e.name, tdc, workers, capped: workers != null && tdc > workers, at, isLive, role: (rk && rk.t) || "", avgTdc: av.avg, coverMs: av.coverMs });
      } else {
        unknown.push(e.name);
      }
    });

    // Partenaires : sortis du tableau principal (ils ne comptent ni dans la moyenne ni dans le nombre de joueurs)
    const PT = getProdPartnersCfg();
    const partnerRows = [];
    const partnerMissing = [];
    if (PT) {
      for (let i = rows.length - 1; i >= 0; i--) {
        if (PROD_PARTNER_KEYS.includes(rows[i].key)) partnerRows.unshift(rows.splice(i, 1)[0]);
      }
      for (let i = unknown.length - 1; i >= 0; i--) {
        if (PROD_PARTNER_KEYS.includes(normalizePseudo(unknown[i]))) partnerMissing.unshift(unknown.splice(i, 1)[0]);
      }
    }

    // Colonies : reversement du pourcentage de la colonie vers son parent (le total de l'alliance ne change pas)
    const byKey = {};
    rows.forEach((r) => { byKey[r.key] = r; r.tributeOut = 0; r.tributeIn = 0; r.parentName = ""; r.colonyNames = []; });
    const colonyLinks = [];
    getProdColonies().forEach((c) => {
      const col = byKey[normalizePseudo(c.colony)];
      const par = byKey[normalizePseudo(c.parent)];
      if (!col || !par || col === par) return;
      const amount = col.avgTdc * PROD_MULT_24H * c.pct;
      col.tributeOut += amount;
      col.parentName = par.name;
      col.colonyPct = c.pct;
      par.tributeIn += amount;
      par.colonyNames.push(col.name);
      colonyLinks.push({ colony: col.name, parent: par.name, pct: c.pct, amount });
    });

    const N = rows.length;
    const R = rows.filter((r) => r.role === "R").length;
    const O = N - R;
    const total24 = rows.reduce((t, r) => t + r.avgTdc * PROD_MULT_24H, 0);
    const totalTdc = rows.reduce((t, r) => t + r.tdc, 0);
    const totalAvgTdc = rows.reduce((t, r) => t + r.avgTdc, 0);
    const partialHist = rows.filter((r) => r.coverMs < 23.5 * 3600 * 1000).length;
    const avg24 = N ? total24 / N : 0;
    // Partenaires : leurs 70 % sont prélevés sur la production des membres avant de calculer la part de chacun.
    const partners = computePartnersData(PT, partnerRows, partnerMissing);
    const partnersOut = partners ? partners.toPartners : 0;
    const shareBase = N ? Math.max(0, total24 - partnersOut) / N : 0; // moyenne réellement partagée entre les membres
    // Part due (en fraction de la moyenne) :
    //  - un joueur dont DEADKAT a fixé le pourcentage garde ce pourcentage ;
    //  - sinon une recrue a la part recrue (30 % par défaut) ;
    //  - le reste est réparti automatiquement entre les passeurs / chasseurs / greniers non fixés,
    //    au prorata de leur poids (passeur 1, chasseur 1,25, grenier 1,10).
    // Modifier un joueur change donc la part de tous les joueurs en automatique : le total reste à 100 %.
    const SH = getProdShares();
    // "=" saisi pour un joueur : sa part est égale à sa production nette (après colonies), donc il ne livre ni ne reçoit.
    const isEq = (r) => SH.players[r.key] === "=";
    const manualOf = (r) => (SH.players[r.key] !== undefined && !isEq(r) ? Number(SH.players[r.key]) : null);
    const isFixed = (r) => manualOf(r) !== null || isEq(r) || r.role === "R";
    const eqCoef = (r) => (shareBase ? (r.avgTdc * PROD_MULT_24H - r.tributeOut + r.tributeIn) / shareBase : 1);
    const fixedCoef = (r) => (isEq(r) ? eqCoef(r) : manualOf(r) !== null ? manualOf(r) : (O > 0 ? SH.R : 1));
    const recrueShare = O > 0 ? SH.R : 1;
    const fixedSum = rows.filter(isFixed).reduce((t, r) => t + fixedCoef(r), 0);
    const weightSum = rows.filter((r) => !isFixed(r)).reduce((t, r) => t + prodRoleWeight(r.role), 0);
    const unit = weightSum > 0 ? Math.max(0, N - fixedSum) / weightSum : 1; // part d'un passeur en automatique
    const roleCoef = { C: unit * PROD_ROLE_WEIGHT.C, G: unit * PROD_ROLE_WEIGHT.G, P: unit };
    const otherShare = roleCoef.P;

    // Ordres en retard (lot > 24 h non solde) : le reste du est reporte, il s'ajoute au nouveau lot
    const lateOrders = convoyOrders.filter((o) => isOrderLate(o, now) && orderRemaining(o) > 0);

    rows.forEach((r) => {
      r.p24 = r.avgTdc * PROD_MULT_24H; // production = TDC moyen des 24 dernières heures x 48
      r.net = r.p24 - r.tributeOut + r.tributeIn; // production reellement disponible apres colonies (24 h)
      r.dev = r.net - avg24;
      r.devPct = avg24 ? (r.dev / avg24) * 100 : 0;
      r.manual = manualOf(r) !== null || isEq(r);
      r.eq = isEq(r);
      r.shareCoef = isFixed(r) ? fixedCoef(r) : unit * prodRoleWeight(r.role);
      r.due = shareBase * r.shareCoef;
      r.flow = r.net - r.due; // > 0 : doit donner, < 0 : doit recevoir
      r.state = r.net > avg24 ? "up" : r.net < avg24 ? "down" : "eq";
      r.lateGive = lateOrders.filter((o) => normalizePseudo(o.from) === r.key).reduce((t, o) => t + orderRemaining(o), 0);
      r.lateRecv = lateOrders.filter((o) => normalizePseudo(o.to) === r.key).reduce((t, o) => t + orderRemaining(o), 0);
    });
    rows.sort((a, b) => b.tdc - a.tdc);
    // Si DEADKAT fixe trop de joueurs, la somme des parts peut ne pas faire 100 % : on le signale
    const shareGap = rows.reduce((t, r) => t + r.shareCoef, 0) - N;

    const ats = rows.filter((r) => !r.isLive && r.at > 0).map((r) => r.at);
    return {
      rows, unknown, N, R, O, total24, totalTdc, totalAvgTdc, partialHist, avg24, partners, shareBase, otherShare, roleCoef, recrueShare, shareGap, colonyLinks,
      oldestAt: ats.length ? Math.min.apply(null, ats) : 0,
      now
    };
  }

  // ===== Ordres de convois : attribution selon le temps de trajet =====
  // Le panneau calcule pour chaque joueur « Partage (24 h) » : positif = doit donner, négatif = doit recevoir.
  // On transforme ces soldes en ordres « donneur -> receveur : montant » en traitant d'abord
  // les paires dont le temps de trajet est le plus court (les plus proches se servent entre eux en premier).
  let prodOrdersMsg = "";

  function estimateConvoyTravel(fromName, toName) {
    const va = getPlayerAttackSpeed(fromName);
    const est = estimateAttackTravelSeconds(fromName, toName, va != null ? va : 0);
    return est ? { seconds: est.seconds, distance: est.distance } : null;
  }

  function computeConvoyOrders(d) {
    const givers = [];
    const receivers = [];
    (d.rows || []).forEach((r) => {
      const f = Math.round(r.flow);
      if (f > 0) givers.push({ key: r.key, name: r.name, left: f });
      else if (f < 0) receivers.push({ key: r.key, name: r.name, need: -f });
    });

    // Partenaires : montant fixe à recevoir (leur part de la production du TDC pris)
    ((d.partners && d.partners.items) || []).forEach((p) => {
      const a = Math.round(p.amount);
      if (a > 0) receivers.push({ key: p.key, name: p.name, need: a });
    });

    const pairs = [];
    givers.forEach((g) => {
      receivers.forEach((rc) => {
        const tr = estimateConvoyTravel(g.name, rc.name);
        pairs.push({ g, rc, sec: tr ? tr.seconds : Infinity, dist: tr ? tr.distance : null });
      });
    });
    // Trajet le plus court d'abord ; à égalité (ou trajet inconnu) : ordre alphabétique, donc résultat stable
    pairs.sort((a, b) => {
      if (a.sec !== b.sec) return a.sec < b.sec ? -1 : 1;
      if (a.g.key !== b.g.key) return a.g.key < b.g.key ? -1 : 1;
      return a.rc.key < b.rc.key ? -1 : a.rc.key > b.rc.key ? 1 : 0;
    });

    const orders = [];
    pairs.forEach((p) => {
      const amt = Math.min(p.g.left, p.rc.need);
      if (amt <= 0) return;
      p.g.left -= amt;
      p.rc.need -= amt;
      orders.push({
        from: p.g.name,
        to: p.rc.name,
        amount: amt,
        travelSec: Number.isFinite(p.sec) ? p.sec : null,
        distance: p.dist
      });
    });
    orders.sort((a, b) => {
      const n = normalizePseudo(a.from).localeCompare(normalizePseudo(b.from));
      if (n) return n;
      return (a.travelSec == null ? Infinity : a.travelSec) - (b.travelSec == null ? Infinity : b.travelSec);
    });
    return orders;
  }

  function prodTravelTxt(sec) {
    return Number(sec) > 0 ? formatDuration(Number(sec)) : "?";
  }

  function buildProdOrdersHtml(d) {
    const me = getDevUser();
    const now = d.now;
    const admin = isConvoyAdmin();
    const live = sortOrdersByTravel(convoyOrders.filter((o) => o && getOrderState(o, now).state !== "hidden"));
    const pending = convoyOrders.filter((o) => o && o.status !== "done").length;
    const lateCount = convoyOrders.filter((o) => isOrderLate(o, now)).length;
    const lateRest = convoyOrders.filter((o) => isOrderLate(o, now)).reduce((t, o) => t + orderRemaining(o), 0);
    const fresh = pending - lateCount; // ordres du lot en cours (moins de 24 h)
    const canPublish = fresh === 0 || admin;
    const proposed = canPublish ? computeConvoyOrders(d) : [];

    let html = `<div class="fmz-prod-orders"><div class="fmz-prod-h">🚚 Ordres de convois</div>`;
    if (prodOrdersMsg) html += `<div class="fmz-prod-warn">${esc(prodOrdersMsg)}</div>`;

    if (live.length) {
      html += `<div class="fmz-prod-sub2">Ordres en cours — seul le donneur (ou DEADKAT / legrotteuh / peps) peut livrer</div>
        <div class="fmz-prod-wrap"><table class="fmz-prod-t fmz-prod-ot"><thead><tr>
        <th>Donneur</th><th>Receveur</th><th>Montant</th><th>Trajet</th><th>État</th><th></th>
        </tr></thead><tbody>`;
      live.forEach((o) => {
        const st = getOrderState(o, now).state;
        const del = orderDelivered(o);
        const rem = orderRemaining(o);
        const mineG = canDeliverOrder(o, me);
        const mineR = isOrderReceiver(o, me);
        const isTodo = st === "todo" || st === "late";
        const roomDot = isTodo && rem > 0 ? (() => {
          const rr = roomForWood(o.to, now);
          return rr.known ? (rr.room <= 0 ? " 🔴" : rr.room >= rem ? " 🟢" : " 🟠") : "";
        })() : "";
        const stateTxt = (st === "late"
          ? `⚠️ En retard · Reste ${formatNumber(rem)}`
          : st === "todo"
            ? (del.total > 0 ? `Reste ${formatNumber(rem)}` : "À livrer")
            : st === "processing" ? "⏳ En route" : "✅ Soldé") + roomDot;
        let actions = "";
        if (mineG && isTodo) actions += `<button type="button" class="fmz-prod-mini" data-prod-act="open-cv">🚚 Livrer</button>`;
        if (admin && isTodo) actions += ` <button type="button" class="fmz-prod-mini" data-prod-act="cancel" data-prod-id="${esc(o.id)}">🗑️</button>`;
        html += `<tr class="${st === "late" ? "fmz-prod-ordlate " : ""}${mineG ? "fmz-prod-mine-give" : mineR ? "fmz-prod-mine-recv" : ""}">
          <td><span class="fmz-prod-name">${fmzProfileLink(playerDisplayName(o.from))}</span>${mineG ? '<span class="fmz-prod-role">à vous de livrer</span>' : ""}</td>
          <td><span class="fmz-prod-name">${fmzProfileLink(playerDisplayName(o.to))}</span>${mineR ? '<span class="fmz-prod-role">vous recevez</span>' : ""}</td>
          <td>${formatNumber(o.amount)}${orderApplesPct(o) ? ` · 🍎 ${orderApplesPct(o)} %` : ""}</td>
          <td>${esc(prodTravelTxt(o.travelSec))}</td>
          <td>${esc(stateTxt)}</td>
          <td>${actions}</td>
        </tr>`;
      });
      html += `</tbody></table></div>`;
    }

    if (lateCount > 0) {
      html += `<div class="fmz-prod-warn">⚠️ ${lateCount} ordre(s) en retard (reste ${formatNumber(lateRest)} à livrer). Ils restent à livrer en plus du prochain lot.</div>`;
    }
    if (!canPublish) {
      const lateAts = convoyOrders.filter((o) => o && o.status !== "done" && !isOrderLate(o, now) && Number(o.createdAt) > 0).map((o) => Number(o.createdAt) + ORDER_LATE_MS);
      const nextIn = lateAts.length ? Math.max(0, Math.ceil((Math.min.apply(null, lateAts) - now) / 1000)) : 0;
      html += `<div class="fmz-prod-note">Le lot en cours a moins de 24 h (${fresh} ordre(s) à livrer). Nouveau lot possible dès que tout est soldé${nextIn ? " ou dans " + esc(formatDuration(nextIn)) : ""}.</div>`;
    } else if (!proposed.length) {
      html += `<div class="fmz-prod-note">Aucun ordre à générer : personne n'a de solde de partage.</div>`;
    } else {
      if (fresh > 0) {
        html += `<div class="fmz-prod-note">ℹ️ ${fresh} ordre(s) du lot en cours (moins de 24 h) sont conservés : les nouveaux ordres s'y ajoutent, rien n'est effacé.</div>`;
      }
      html += `<div class="fmz-prod-sub2">Ordres proposés — chaque donneur est attribué au receveur au trajet le plus court</div>
        <div class="fmz-prod-wrap"><table class="fmz-prod-t fmz-prod-ot"><thead><tr>
        <th>Donneur</th><th>Receveur</th><th>Montant</th><th>Trajet</th>
        </tr></thead><tbody>`;
      proposed.forEach((o) => {
        const mineG = canDeliverOrder(o, me);
        html += `<tr class="${mineG ? "fmz-prod-mine-give" : isOrderReceiver(o, me) ? "fmz-prod-mine-recv" : ""}">
          <td><span class="fmz-prod-name">${fmzProfileLink(o.from)}</span></td>
          <td><span class="fmz-prod-name">${fmzProfileLink(o.to)}</span></td>
          <td>${formatNumber(o.amount)}</td>
          <td>${esc(prodTravelTxt(o.travelSec))}</td>
        </tr>`;
      });
      html += `</tbody></table></div>
        <div class="fmz-prod-actions">
          <button type="button" class="fmz-prod-btn2" id="fmz-prod-gen" data-prod-act="generate">${fresh ? "🔄 Remplacer les ordres en cours" : "🚚 Publier les ordres"}</button>
          ${admin && pending ? `<button type="button" class="fmz-prod-btn2 ghost" data-prod-act="clear">🗑️ Annuler les ordres en cours</button>` : ""}
        </div>`;
    }
    if (!proposed.length && admin && pending) {
      html += `<div class="fmz-prod-actions"><button type="button" class="fmz-prod-btn2 ghost" data-prod-act="clear">🗑️ Annuler les ordres en cours</button></div>`;
    }
    html += `<div class="fmz-prod-note">Trajet estimé d'après les coordonnées et la vitesse d'attaque du donneur (⏱️ « ? » si une coordonnée est inconnue : l'ordre est alors attribué en dernier).</div></div>`;
    return html;
  }

  async function handleProdOrderAction(el) {
    const act = el.getAttribute("data-prod-act");
    if (act === "open-cv") {
      setConvoyBubbleOpen(true);
      setPlayersBubbleOpen(false);
      setStatsBubbleOpen(false);
      setGlobalBubbleOpen(false);
      setAllianceBubbleOpen(false);
      renderGlobalBubble(true);
      return;
    }
    if (act === "generate") {
      if (!window.confirm("Publier ces ordres de convois pour toute l'alliance ?")) return;
      prodOrdersMsg = "⏳ Publication en cours…";
      prodLastSig = ""; setupProductionShareBox();
      const res = await publishConvoyOrders();
      prodOrdersMsg = res.ok ? "" : res.message;
      if (res.ok) showImportedToast(res.message.replace(/^✓\s*/, ""));
      refreshOrdersUi();
      return;
    }
    if (act === "cancel" || act === "clear") {
      const id = el.getAttribute("data-prod-id") || "";
      if (!window.confirm(act === "clear" ? "Annuler tous les ordres de convois en cours ?" : "Annuler cet ordre ?")) return;
      const res = await adminOrderAction(act, id);
      prodOrdersMsg = res.ok ? "" : res.message;
      refreshOrdersUi();
    }
  }

  function ensureProdStyles() {
    if (document.getElementById("fmz-prod-style")) return;
    const st = document.createElement("style");
    st.id = "fmz-prod-style";
    st.textContent = `
      #fmz-prod-box { margin: 8px 0 12px; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
      #fmz-prod-box .fmz-prod-btn { display: flex; align-items: center; justify-content: space-between; gap: 8px; width: 100%; box-sizing: border-box; padding: 11px 14px; border-radius: 10px; border: 1px solid #0e7490; background: linear-gradient(180deg, #0f3a4a, #0b2a38); color: #e0f2fe; font-size: 14px; font-weight: 700; text-align: left; cursor: pointer; }
      #fmz-prod-box .fmz-prod-panel { margin-top: 6px; padding: 10px; border-radius: 10px; border: 1px solid #1e293b; background: #0b1220; color: #e5e7eb; font-size: 13px; line-height: 1.4; }
      #fmz-prod-box .fmz-prod-chips { display: flex; flex-wrap: wrap; gap: 6px; margin-bottom: 8px; }
      #fmz-prod-box .fmz-prod-chip { padding: 4px 8px; border-radius: 8px; background: #111c33; border: 1px solid #1e3a5f; color: #cbd5e1; font-size: 12px; }
      #fmz-prod-box .fmz-prod-chip b { color: #f8fafc; }
      #fmz-prod-box .fmz-prod-legend { display: flex; flex-wrap: wrap; gap: 12px; margin: 0 0 8px; font-size: 12px; color: #cbd5e1; }
      #fmz-prod-box .fmz-prod-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; border-radius: 8px; border: 1px solid #1e293b; }
      #fmz-prod-box table.fmz-prod-t { border-collapse: collapse; width: 100%; min-width: 980px; margin: 0; background: #0b1220; }
      #fmz-prod-box table.fmz-prod-t th { position: sticky; top: 0; padding: 7px 8px; background: #0f172a; color: #93c5fd; font-size: 11px; font-weight: 700; text-align: right; white-space: nowrap; border: 0; border-bottom: 1px solid #1e3a5f; }
      #fmz-prod-box table.fmz-prod-t td { padding: 7px 8px; text-align: right; white-space: nowrap; border: 0; border-bottom: 1px solid #16233b; color: #e5e7eb; font-size: 12.5px; font-variant-numeric: tabular-nums; }
      #fmz-prod-box table.fmz-prod-t th:first-child, #fmz-prod-box table.fmz-prod-t td:first-child { position: sticky; left: 0; text-align: left; background: inherit; z-index: 1; }
      #fmz-prod-box table.fmz-prod-t th:first-child { background: #0f172a; z-index: 2; }
      #fmz-prod-box tr.fmz-prod-up { background: #10301f; }
      #fmz-prod-box tr.fmz-prod-down { background: #33141a; }
      #fmz-prod-box tr.fmz-prod-eq { background: #172033; }
      #fmz-prod-box tr.fmz-prod-up .fmz-prod-v { color: #86efac; font-weight: 700; }
      #fmz-prod-box tr.fmz-prod-down .fmz-prod-v { color: #fca5a5; font-weight: 700; }
      #fmz-prod-box tr.fmz-prod-sum { background: #0f172a; }
      #fmz-prod-box tr.fmz-prod-sum td { font-weight: 700; color: #f8fafc; border-top: 1px solid #1e3a5f; }
      #fmz-prod-box .fmz-prod-name { font-weight: 700; color: #f8fafc; }
      #fmz-prod-box .fmz-prod-role { display: block; font-size: 10.5px; color: #94a3b8; font-weight: 400; }
      #fmz-prod-box .fmz-prod-sub { display: block; font-size: 11px; opacity: .85; }
      #fmz-prod-box .fmz-prod-late { color: #fca5a5; font-weight: 700; }
      #fmz-prod-box tr.fmz-prod-ordlate { background: #33141a; }
      #fmz-prod-box .fmz-prod-give { color: #fbbf24; font-weight: 700; }
      #fmz-prod-box .fmz-prod-recv { color: #38bdf8; font-weight: 700; }
      #fmz-prod-box .fmz-prod-note { margin-top: 8px; font-size: 11.5px; color: #94a3b8; }
      #fmz-prod-box .fmz-prod-warn { margin-top: 8px; padding: 6px 8px; border-radius: 8px; background: #2a2310; border: 1px solid #854d0e; color: #fde68a; font-size: 12px; }
      #fmz-prod-box .fmz-prod-orders { margin-top: 12px; padding-top: 10px; border-top: 1px solid #1e3a5f; }
      #fmz-prod-box .fmz-prod-h { font-size: 14px; font-weight: 700; color: #f8fafc; margin-bottom: 6px; }
      #fmz-prod-box .fmz-prod-sub2 { margin: 8px 0 4px; font-size: 12px; font-weight: 700; color: #93c5fd; }
      #fmz-prod-box table.fmz-prod-ot { min-width: 520px; }
      #fmz-prod-box tr.fmz-prod-mine-give { background: #33280f; }
      #fmz-prod-box tr.fmz-prod-mine-recv { background: #0f2a38; }
      #fmz-prod-box .fmz-prod-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
      #fmz-prod-box .fmz-prod-btn2 { padding: 8px 12px; border-radius: 8px; border: 1px solid #0e7490; background: #0e7490; color: #f0f9ff; font-size: 13px; font-weight: 700; cursor: pointer; }
      #fmz-prod-box .fmz-prod-btn2.ghost { background: transparent; color: #fca5a5; border-color: #7f1d1d; }
      #fmz-prod-box .fmz-prod-mini { padding: 3px 8px; border-radius: 6px; border: 1px solid #854d0e; background: #422006; color: #fde68a; font-size: 12px; font-weight: 700; cursor: pointer; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  // Ou placer le bouton : juste au-dessus du premier cadre de la page Ressources (celui des recoltes)
  function findProdAnchor() {
    const body = document.body;
    const skip = (el) => !el || !el.closest || el.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #" + PROD_BOX_ID);
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    let aEl = null;
    let bEl = null;
    let n;
    while ((n = walker.nextNode())) {
      const v = n.nodeValue || "";
      if (!aEl && /Ouvri[eè]res\s+r[ée]coltant/i.test(v)) {
        if (!skip(n.parentElement)) aEl = n.parentElement;
      } else if (aEl && !bEl && /Terrain de [Cc]hasse/.test(v)) {
        if (!skip(n.parentElement)) bEl = n.parentElement;
      }
      if (aEl && bEl) break;
    }
    if (!aEl) return null;
    let box = aEl;
    if (bEl) {
      while (box.parentElement && box.parentElement !== body && !box.parentElement.contains(bEl)) box = box.parentElement;
    } else {
      while (box.parentElement && box.parentElement !== body && box.parentElement.children.length === 1) box = box.parentElement;
    }
    // On ne peut pas poser un <div> entre des lignes de tableau : on remonte au tableau
    if (/^(TR|TD|TH|TBODY|THEAD|TFOOT)$/.test(box.tagName)) {
      const tbl = box.closest("table");
      if (tbl) box = tbl;
    }
    return box;
  }

  let prodCfgMsg = "";

  function ensureProdAdmStyles() {
    if (document.getElementById("fmz-prod-adm-style")) return;
    const st = document.createElement("style");
    st.id = "fmz-prod-adm-style";
    st.textContent = `
      #fmz-prod-box .fmz-prod-adm { margin: 10px 0 0; padding: 10px; border-radius: 10px; border: 1px solid #854d0e; background: #1c1608; color: #fde68a; }
      #fmz-prod-box .fmz-prod-adm-h { font-size: 13px; font-weight: 700; margin: 0 0 8px; }
      #fmz-prod-box .fmz-prod-adm-h span { font-weight: 500; color: #fbbf24; font-size: 11px; }
      #fmz-prod-box .fmz-prod-adm-sub { margin: 10px 0 6px; font-size: 12px; font-weight: 700; color: #fcd34d; }
      #fmz-prod-box .fmz-prod-adm-row { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin: 0 0 6px; font-size: 12.5px; }
      #fmz-prod-box .fmz-prod-adm-t { min-width: 150px; }
      #fmz-prod-box .fmz-prod-adm input, #fmz-prod-box .fmz-prod-adm select { padding: 3px 6px; border-radius: 6px; border: 1px solid #854d0e; background: #0b1220; color: #f8fafc; font-size: 12.5px; }
      #fmz-prod-box .fmz-prod-adm input[type=number] { width: 72px; }
      #fmz-prod-box .fmz-prod-adm button { padding: 3px 9px; border-radius: 6px; border: 1px solid #b45309; background: #78350f; color: #fef3c7; font-size: 12px; font-weight: 700; cursor: pointer; }
      #fmz-prod-box .fmz-prod-adm-empty { font-size: 12px; color: #d6b36a; margin: 0 0 6px; }
      #fmz-prod-box .fmz-prod-adm-msg { margin-top: 6px; font-size: 12px; color: #fef3c7; }
    `;
    document.head.appendChild(st);
  }

  // Carte « Partenaires » : détail du calcul (visible par tous, vide tant que DEADKAT n'a pas saisi la quantité)
  function buildProdPartnersHtml(d) {
    const P = d.partners;
    if (!P) return "";
    const now = d.now;
    const pctTxt = (v) => String(Math.round(v * 1000) / 10).replace(".", ",");
    const names = P.items.map((i) => esc(i.name)).join(" & ") || PROD_PARTNER_KEYS.map(esc).join(" & ");
    let h = `<div class="fmz-prod-orders"><div class="fmz-prod-h">🤝 Partenaires — ${names}</div>`;
    h += `<div class="fmz-prod-chips">
      <span class="fmz-prod-chip">TDC leur appartenant : <b>${formatNumber(P.Q)}</b></span>
      <span class="fmz-prod-chip">Leur TDC (moy. 24 h) : <b>${formatNumber(Math.round(P.ownTdc))}</b></span>
      <span class="fmz-prod-chip">TDC pris : <b>${formatNumber(Math.round(P.taken))}</b></span>
      <span class="fmz-prod-chip">Production ×48 : <b>${formatNumber(Math.round(P.prod))}</b></span>
      <span class="fmz-prod-chip">Pour eux (${pctTxt(P.pct)} %) : <b>${formatNumber(Math.round(P.toPartners))}</b></span>
      <span class="fmz-prod-chip">Pour l'alliance (${pctTxt(1 - P.pct)} %) : <b>${formatNumber(Math.round(P.toAlliance))}</b></span>
    </div>`;
    if (P.rawTaken < 0) {
      h += `<div class="fmz-prod-warn">Leur TDC (${formatNumber(Math.round(P.ownTdc))}) dépasse la quantité saisie (${formatNumber(P.Q)}) : aucun TDC n'est pris, rien à livrer. Vérifie la quantité saisie.</div>`;
    }
    if (P.missing.length) {
      h += `<div class="fmz-prod-warn">TDC encore inconnu : ${P.missing.map(esc).join(", ")}. Ouvre la page Membres pour l'ajouter : tant qu'il manque, le TDC pris est surestimé.</div>`;
    }
    if (P.items.length) {
      h += `<div class="fmz-prod-wrap"><table class="fmz-prod-t fmz-prod-ot"><thead><tr>
        <th>Joueur</th><th>TDC actuel</th><th>TDC moyen<br>(24 h)</th><th>Part de<br>leurs ${pctTxt(P.pct)} %</th><th>À recevoir<br>(24 h)</th><th>Reste (ordres<br>en cours)</th>
        </tr></thead><tbody>`;
      P.items.forEach((it) => {
        const rest = convoyOrders
          .filter((o) => o && o.status !== "done" && normalizePseudo(o.to) === it.key)
          .reduce((t, o) => t + orderRemaining(o), 0);
        h += `<tr>
          <td><span class="fmz-prod-name">${fmzProfileLink(it.name)}${it.isLive ? " ✅" : ""}</span></td>
          <td>${formatNumber(it.tdc)}</td>
          <td>${formatNumber(Math.round(it.avgTdc))}</td>
          <td>${pctTxt(it.share)} %${it.manual ? " ✏️" : ""}</td>
          <td class="fmz-prod-v"><span class="fmz-prod-recv">${formatNumber(Math.round(it.amount))}</span></td>
          <td>${rest > 0 ? formatNumber(rest) : "—"}</td>
        </tr>`;
      });
      h += `</tbody></table></div>`;
    }
    h += `<div class="fmz-prod-note">TDC pris = quantité saisie − TDC moyen 24 h des partenaires (0 minimum), puis ×48. Leur part est prélevée sur la production des membres : elle est livrée par ceux qui donnent, avec les ordres de convois ci-dessous. Le reste est partagé selon les règles habituelles. ✏️ = répartition fixée à la main, sinon au prorata de leur TDC.</div></div>`;
    return h;
  }

  // Pseudo cliquable → page du joueur sur Fourmizzz
  function fmzProfileLink(name) {
    const n = String(name || "");
    if (!n) return "";
    return `<span class="fmz-pl-link" data-open-player="${esc(n)}" title="Actions sur ce joueur">${esc(n)}</span>`;
  }

  function prodAdmMemberNames() {
    const auth = readMembersAuth();
    const names = auth ? auth.names.slice() : [];
    return names.map((n) => playerDisplayName(n)).sort((a, b) => a.localeCompare(b, "fr"));
  }

  // Réservé à DEADKAT : modifier les pourcentages, ajouter / retirer une colonie, saisir une coordonnée manquante.
  // Le Worker refuse de toute façon toute modification qui ne vient pas d'un administrateur.
  function buildProdAdminHtml(d) {
    if (!isConvoyAdmin()) return "";
    const names = prodAdmMemberNames();
    const opts = names.map((n) => `<option value="${esc(normalizePseudo(n))}">${esc(n)}</option>`).join("");
    const nameOf = (key) => names.find((n) => normalizePseudo(n) === key) || key;
    const cols = getProdColonies();
    let h = `<div class="fmz-prod-adm"><div class="fmz-prod-adm-h">⚙️ Colonies, pourcentages et coordonnées <span>(réservé à DEADKAT)</span></div>`;
    cols.forEach((c, i) => {
      const pctTxt = (Number(c.pct) * 100).toFixed(1).replace(/\.0$/, "");
      h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t"><b>${esc(nameOf(c.colony))}</b> → <b>${esc(nameOf(c.parent))}</b></span>
        <input type="number" class="fmz-adm-pct" min="0" max="90" step="0.5" value="${pctTxt}"> %
        <button type="button" data-prod-cfg="col-save" data-i="${i}">Enregistrer</button>
        <button type="button" data-prod-cfg="col-del" data-i="${i}" title="Supprimer cette colonie">✕</button></div>`;
    });
    if (!cols.length) h += `<div class="fmz-prod-adm-empty">Aucune colonie.</div>`;
    h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t">➕ Nouvelle colonie</span>
      <select class="fmz-adm-col"><option value="">Colonie…</option>${opts}</select> → <select class="fmz-adm-par"><option value="">Parent…</option>${opts}</select>
      <input type="number" class="fmz-adm-pct" min="0" max="90" step="0.5" value="29"> %
      <button type="button" data-prod-cfg="col-add">Ajouter</button></div>`;
    // Pourcentages de partage joueur par joueur (part due, en % de la moyenne)
    const SH = getProdShares();
    const pctTxt = (v) => String(Math.round(v * 1000) / 10).replace(".", ",");
    h += `<div class="fmz-prod-adm-sub">⚖️ Part due par joueur (% de la moyenne)</div>`;
    h += `<div class="fmz-prod-adm-empty">Vide = calcul automatique (passeur / chasseur / grenier). Un pourcentage saisi fixe la part de ce joueur ; le reste est réparti automatiquement entre les autres. « = » : le joueur ne livre ni ne reçoit (sa part suit sa production).</div><div class="fmz-prod-adm-shares">`;
    h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t"><b>Part d'une recrue</b></span>
      <input type="number" class="fmz-adm-rec" min="0" max="300" step="0.5" value="${allianceCfg.shares && allianceCfg.shares.R !== undefined ? pctTxt(SH.R).replace(",", ".") : ""}" placeholder="${pctTxt(PROD_SHARE_RECRUE)}"> % <span style="opacity:.7">(défaut : ${pctTxt(PROD_SHARE_RECRUE)} %)</span></div>`;
    ((d && d.rows) || []).slice().sort((a, b) => a.name.localeCompare(b.name, "fr")).forEach((r) => {
      const man = SH.players[r.key];
      const val = man === "=" ? "=" : (man !== undefined ? String(Math.round(Number(man) * 1000) / 10) : "");
      const autoTxt = r.eq ? "= équilibré : " + pctTxt(r.shareCoef) + " %" : r.manual ? "fixé" : "auto : " + pctTxt(r.shareCoef) + " %";
      h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t"><b>${fmzProfileLink(r.name)}</b> <span style="opacity:.7">${esc(prodRoleLabel(r.role))}</span></span>
        <input type="text" inputmode="decimal" class="fmz-adm-pshare" data-key="${esc(r.key)}" value="${esc(val)}" placeholder="auto" title="Vide = auto · nombre = % fixe · = : ne livre ni ne reçoit" style="width:72px"> %
        <span style="opacity:.7">(${esc(autoTxt)})</span></div>`;
    });
    h += `</div><div class="fmz-prod-adm-row"><button type="button" data-prod-cfg="sh-save">Enregistrer les pourcentages</button> <button type="button" data-prod-cfg="sh-reset">Tout en automatique</button></div>`;
    // Partenaires (Sage + bubu711) : quantité de TDC leur appartenant, part qui leur revient, répartition entre eux
    const PTc = allianceCfg.partners || null;
    const ptSplit = (PTc && PTc.split) || {};
    h += `<div class="fmz-prod-adm-sub">🤝 Partenaires (${PROD_PARTNER_KEYS.map((k) => esc(nameOf(k))).join(" & ")})</div>`;
    h += `<div class="fmz-prod-adm-empty">Quantité de TDC qui leur appartient. Le script en déduit leur TDC, multiplie par 48, et leur verse le pourcentage ci-dessous (le reste va à l'alliance). Quantité vide = fonction désactivée : ils redeviennent des joueurs normaux.</div>`;
    h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t">TDC leur appartenant</span>
      <input type="text" inputmode="numeric" class="fmz-adm-pq" value="${PTc ? esc(String(PTc.Q)) : ""}" placeholder="ex. 1000000" style="width:120px"> cm²</div>`;
    h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t">Part pour eux</span>
      <input type="number" class="fmz-adm-ppct" min="0" max="100" step="0.5" value="${PTc ? String(Math.round(PTc.pct * 1000) / 10) : "70"}"> %</div>`;
    PROD_PARTNER_KEYS.forEach((k) => {
      const v = ptSplit[k] !== undefined ? String(Math.round(Number(ptSplit[k]) * 1000) / 10) : "";
      h += `<div class="fmz-prod-adm-row"><span class="fmz-prod-adm-t"><b>${esc(nameOf(k))}</b></span>
        <input type="text" inputmode="decimal" class="fmz-adm-psplit" data-key="${esc(k)}" value="${esc(v)}" placeholder="auto" title="Vide = au prorata du TDC" style="width:72px"> % <span style="opacity:.7">de leur part (vide = au prorata du TDC)</span></div>`;
    });
    h += `<div class="fmz-prod-adm-row"><button type="button" data-prod-cfg="pt-save">Enregistrer les partenaires</button> <button type="button" data-prod-cfg="pt-off">Désactiver</button></div>`;
    const missing = names.filter((n) => !getPlayerCoordinates(n));
    if (missing.length) {
      h += `<div class="fmz-prod-adm-sub">📍 Coordonnées manquantes (l'import automatique n'a pas pu les lire)</div>`;
      missing.forEach((n) => {
        h += `<div class="fmz-prod-adm-row" data-name="${esc(n)}"><span class="fmz-prod-adm-t"><b>${esc(n)}</b></span>
          x <input type="number" class="fmz-adm-x" min="0" max="1000" step="1"> y <input type="number" class="fmz-adm-y" min="0" max="1000" step="1">
          <button type="button" data-prod-cfg="coord-save">Enregistrer</button></div>`;
      });
    }
    if (prodCfgMsg) h += `<div class="fmz-prod-adm-msg">${esc(prodCfgMsg)}</div>`;
    h += `</div>`;
    return h;
  }

  async function prodCfgSend(body, okMsg, needKey) {
    prodCfgMsg = "Enregistrement…";
    prodLastSig = "";
    setupProductionShareBox();
    const res = await postAllianceConfig(body);
    if (res && res.ok && res.data && (needKey || "coords") in res.data) prodCfgMsg = okMsg;
    else if (res && res.ok) prodCfgMsg = needKey === "shares" ? "⚠️ Enregistré sur ton navigateur seulement : le Worker n'est pas à jour (op setShares), les autres joueurs ne verront pas ces pourcentages." : needKey === "partners" ? "⚠️ Enregistré sur ton navigateur seulement : le Worker n'est pas à jour (op setPartners), les autres joueurs ne verront pas les partenaires." : "⚠️ Le Worker n'est pas à jour : déploie le nouveau worker.js.";
    else prodCfgMsg = "⚠️ " + ((res && res.error) || "Échec de l'enregistrement.");
    prodLastSig = "";
    setupProductionShareBox();
  }

  function handleProdCfgAction(el) {
    if (!isConvoyAdmin()) return;
    const act = el.getAttribute("data-prod-cfg");
    const row = el.closest ? el.closest(".fmz-prod-adm-row") : null;
    const cur = getProdColonies().map((c) => ({ colony: c.colony, parent: c.parent, pct: c.pct }));
    const warn = (m) => { prodCfgMsg = "⚠️ " + m; prodLastSig = ""; setupProductionShareBox(); };
    const pctOf = () => {
      const inp = row && row.querySelector(".fmz-adm-pct");
      const v = Number(String(inp ? inp.value : "").replace(",", "."));
      return inp && inp.value !== "" && v >= 0 && v <= 90 ? v / 100 : null;
    };
    const idx = Number(el.getAttribute("data-i"));
    if (act === "pt-save" || act === "pt-off") {
      let partners = null;
      if (act === "pt-save") {
        const box = el.closest ? el.closest(".fmz-prod-adm") : null;
        const num = (sel) => String((box && box.querySelector(sel) ? box.querySelector(sel).value : "") || "").replace(/[\s\u00a0\u202f]/g, "").replace(",", ".");
        const qTxt = num(".fmz-adm-pq");
        const q = qTxt === "" ? NaN : Math.floor(Number(qTxt));
        if (!Number.isFinite(q) || q <= 0) return warn("Quantité de TDC invalide (nombre positif attendu).");
        const pTxt = num(".fmz-adm-ppct");
        const pv = pTxt === "" ? 70 : Number(pTxt);
        if (!Number.isFinite(pv) || pv < 0 || pv > 100) return warn("Part pour les partenaires invalide (entre 0 et 100).");
        const split = {};
        let bad = "";
        box && box.querySelectorAll(".fmz-adm-psplit").forEach((inp) => {
          const t = String(inp.value || "").trim().replace(",", ".");
          if (t === "") return;
          const v = Number(t);
          const k = inp.getAttribute("data-key");
          if (!Number.isFinite(v) || v < 0 || v > 100) bad = k;
          else if (k) split[k] = v / 100;
        });
        if (bad) return warn("Pourcentage invalide pour " + bad + " (entre 0 et 100).");
        partners = sanitizePartners({ Q: q, pct: pv / 100, split });
      }
      allianceCfg = { colonies: allianceCfg.colonies, coords: allianceCfg.coords, shares: allianceCfg.shares, partners, enemies: allianceCfg.enemies || [] };
      try { localStorage.setItem(ALLIANCE_CFG_KEY, JSON.stringify(allianceCfg)); } catch (e) {}
      prodCfgSend({ op: "setPartners", partners }, act === "pt-off" ? "✅ Partenaires désactivés : Sage et bubu711 redeviennent des joueurs normaux." : "✅ Partenaires enregistrés (visibles par tous à la prochaine synchro).", "partners");
      return;
    }
    if (act === "sh-save" || act === "sh-reset") {
      let shares = null;
      if (act === "sh-save") {
        const box = el.closest ? el.closest(".fmz-prod-adm") : null;
        const raw = { players: {} };
        let bad = "";
        const readPct = (inp) => {
          const txt = String(inp.value || "").trim().replace(",", ".");
          if (txt === "") return null; // vide = automatique / défaut
          if (txt === "=") return "="; // équilibré : ne livre ni ne reçoit
          const v = Number(txt);
          return Number.isFinite(v) && v >= 0 && v <= 300 ? v / 100 : NaN;
        };
        const rec = box && box.querySelector(".fmz-adm-rec");
        if (rec) {
          const v = readPct(rec);
          if (Number.isNaN(v) || v === "=") bad = "la part recrue";
          else if (v !== null) raw.R = v;
        }
        box && box.querySelectorAll(".fmz-adm-pshare").forEach((inp) => {
          const v = readPct(inp);
          const k = inp.getAttribute("data-key");
          if (Number.isNaN(v)) bad = k;
          else if (v !== null && k) raw.players[k] = v;
        });
        if (bad) return warn("Pourcentage invalide pour " + bad + " (entre 0 et 300).");
        shares = sanitizeShares(raw);
      }
      // Appliqué tout de suite sur ce navigateur, puis envoyé au Worker pour les autres joueurs
      allianceCfg = { colonies: allianceCfg.colonies, coords: allianceCfg.coords, shares, partners: allianceCfg.partners || null, enemies: allianceCfg.enemies || [] };
      try { localStorage.setItem(ALLIANCE_CFG_KEY, JSON.stringify(allianceCfg)); } catch (e) {}
      prodCfgSend({ op: "setShares", shares }, act === "sh-reset" ? "✅ Tous les joueurs repassent en calcul automatique." : "✅ Pourcentages enregistrés (visibles par tous à la prochaine synchro).", "shares");
      return;
    }
    if (act === "col-save") {
      if (!cur[idx]) return;
      const pct = pctOf();
      if (pct === null) return warn("Pourcentage invalide (entre 0 et 90).");
      cur[idx].pct = pct;
      prodCfgSend({ op: "setColonies", colonies: cur }, "✅ Pourcentage enregistré (visible par tous à la prochaine synchro).");
    } else if (act === "col-del") {
      if (!cur[idx]) return;
      cur.splice(idx, 1);
      prodCfgSend({ op: "setColonies", colonies: cur }, "✅ Colonie supprimée.");
    } else if (act === "col-add") {
      const col = row && row.querySelector(".fmz-adm-col") ? row.querySelector(".fmz-adm-col").value : "";
      const par = row && row.querySelector(".fmz-adm-par") ? row.querySelector(".fmz-adm-par").value : "";
      const pct = pctOf();
      if (!col || !par) return warn("Choisis la colonie et son parent.");
      if (col === par) return warn("La colonie et son parent doivent être différents.");
      if (pct === null) return warn("Pourcentage invalide (entre 0 et 90).");
      const at = cur.findIndex((c) => normalizePseudo(c.colony) === col);
      if (at >= 0) cur[at] = { colony: col, parent: par, pct };
      else cur.push({ colony: col, parent: par, pct });
      prodCfgSend({ op: "setColonies", colonies: cur }, "✅ Colonie enregistrée.");
    } else if (act === "coord-save") {
      const name = row ? row.getAttribute("data-name") : "";
      const xi = parseInt(row && row.querySelector(".fmz-adm-x") ? row.querySelector(".fmz-adm-x").value : "", 10);
      const yi = parseInt(row && row.querySelector(".fmz-adm-y") ? row.querySelector(".fmz-adm-y").value : "", 10);
      if (!name || !Number.isFinite(xi) || !Number.isFinite(yi) || xi < 0 || yi < 0) return warn("Coordonnées invalides.");
      prodCfgSend({ op: "setCoords", pseudo: name, x: xi, y: yi }, "✅ Coordonnées enregistrées.");
    }
  }

  function buildProductionHtml(d, open) {
    const arrow = open ? "▴" : "▾";
    let html = `<button type="button" class="fmz-prod-btn" id="fmz-prod-btn"><span>📊 Production de ressource et partage</span><span>${arrow}</span></button>`;
    if (!open) return html;

    if (!d.N) {
      html += `<div class="fmz-prod-panel"><div class="fmz-prod-warn">Aucun TDC connu pour le moment. Ouvre la page Membres de l'alliance pour que le script lise les terrains.</div></div>`;
      return html;
    }

    const pctOther = (d.otherShare * 100).toFixed(1).replace(".", ",");
    const pctRec = (d.recrueShare * 100).toFixed(0);
    html += `<div class="fmz-prod-panel">`;
    html += `<div class="fmz-prod-chips">
      <span class="fmz-prod-chip">Joueurs : <b>${d.N}</b></span>
      <span class="fmz-prod-chip">TDC total : <b>${formatNumber(d.totalTdc)}</b></span>
      <span class="fmz-prod-chip">Moyenne ×48 (24 h) : <b>${formatNumber(Math.round(d.avg24))}</b></span>
      ${d.partners ? `<span class="fmz-prod-chip">Moyenne à partager (après partenaires) : <b>${formatNumber(Math.round(d.shareBase))}</b></span>` : ""}
    </div>`;
    html += `<div class="fmz-prod-legend"><span>🟩 Au-dessus de la moyenne</span><span>🟥 En dessous de la moyenne</span></div>`;

    html += `<div class="fmz-prod-wrap"><table class="fmz-prod-t"><thead><tr>
      <th>Joueur</th><th>TDC actuel<br>(cm²)</th><th>TDC moyen<br>(24 h)</th><th>Production ×48<br>(24 h)</th><th>Colonie<br>(24 h)</th><th>Net après<br>colonie (24 h)</th><th>Écart à la<br>moyenne</th><th>Part due<br>(24 h)</th><th>Partage<br>(24 h)</th>
    </tr></thead><tbody>`;

    d.rows.forEach((r, i) => {
      const cls = r.state === "up" ? "fmz-prod-up" : r.state === "down" ? "fmz-prod-down" : "fmz-prod-eq";
      const flowR = Math.round(r.flow);
      const flowTxt = flowR > 0
        ? `<span class="fmz-prod-give">↗ Donne ${formatNumber(flowR)}</span>`
        : flowR < 0
          ? `<span class="fmz-prod-recv">↙ Reçoit ${formatNumber(-flowR)}</span>`
          : `<span>= Équilibré</span>`;
      const liveTag = r.isLive ? " ✅" : "";
      let coverTxt = "";
      if (r.coverMs <= 0) coverTxt = `<span class="fmz-prod-sub">pas d'historique</span>`;
      else if (r.coverMs < 23.5 * 3600 * 1000) coverTxt = `<span class="fmz-prod-sub">sur ${esc(formatDuration(Math.floor(r.coverMs / 1000)))}</span>`;
      let lateTxt = "";
      if (r.lateGive > 0) lateTxt += `<span class="fmz-prod-sub fmz-prod-late">⚠️ + ${formatNumber(r.lateGive)} en retard à donner</span>`;
      if (r.lateRecv > 0) lateTxt += `<span class="fmz-prod-sub fmz-prod-late">⚠️ + ${formatNumber(r.lateRecv)} en retard à recevoir</span>`;
      let colonyTxt = "—";
      if (r.tributeOut > 0) {
        colonyTxt = `<span class="fmz-prod-give">−${formatNumber(Math.round(r.tributeOut))}</span><span class="fmz-prod-sub">${prodFmtPct(r.colonyPct * 100, false)} → ${esc(r.parentName)}</span>`;
      } else if (r.tributeIn > 0) {
        colonyTxt = `<span class="fmz-prod-recv">+${formatNumber(Math.round(r.tributeIn))}</span><span class="fmz-prod-sub">de ${r.colonyNames.map(esc).join(", ")}</span>`;
      }
      html += `<tr class="${cls}">
        <td><span class="fmz-prod-name">${i + 1}. ${fmzProfileLink(r.name)}${liveTag}</span><span class="fmz-prod-role">${esc(prodRoleLabel(r.role))} · ${prodFmtPct(r.shareCoef * 100, false)} de la moyenne${r.eq ? " = (équilibré)" : r.manual ? " ✏️" : ""}</span></td>
        <td>${formatNumber(r.tdc)}</td>
        <td>${formatNumber(Math.round(r.avgTdc))}${coverTxt}${r.capped ? `<span class="fmz-prod-sub">👷 plafonné : ${formatNumber(r.workers)} ouvrières</span>` : ""}</td>
        <td class="fmz-prod-v">${formatNumber(Math.round(r.p24))}</td>
        <td>${colonyTxt}</td>
        <td class="fmz-prod-v">${formatNumber(Math.round(r.net))}</td>
        <td class="fmz-prod-v">${prodFmtSigned(r.dev)}<span class="fmz-prod-sub">${prodFmtPct(r.devPct, true)}</span></td>
        <td>${formatNumber(Math.round(r.due))}</td>
        <td>${flowTxt}${lateTxt}</td>
      </tr>`;
    });

    html += `<tr class="fmz-prod-sum"><td>Total (${d.N} joueurs)</td><td>${formatNumber(d.totalTdc)}</td><td>${formatNumber(Math.round(d.totalAvgTdc))}</td><td>${formatNumber(Math.round(d.total24))}</td><td>Σ = 0</td><td>${formatNumber(Math.round(d.total24))}</td><td>—</td><td>${formatNumber(Math.round(d.total24 - (d.partners ? d.partners.toPartners : 0)))}</td><td>${d.partners ? "Σ = +" + formatNumber(Math.round(d.partners.toPartners)) + " (partenaires)" : "Σ = 0"}</td></tr>`;
    html += `<tr class="fmz-prod-sum"><td>Moyenne</td><td>${formatNumber(Math.round(d.totalTdc / d.N))}</td><td>${formatNumber(Math.round(d.totalAvgTdc / d.N))}</td><td>${formatNumber(Math.round(d.avg24))}</td><td>—</td><td>${formatNumber(Math.round(d.avg24))}</td><td>—</td><td>—</td><td>—</td></tr>`;
    html += `</tbody></table></div>`;

    html += `<div class="fmz-prod-note">Tout est calculé sur 24 h : production = TDC moyen des 24 dernières heures (pondéré par la durée de chaque valeur) × 48, plafonné au nombre d'ouvrières quand il est connu (👷) · Moyenne = total ÷ nombre de joueurs.${d.partialHist ? `<br>Historique du TDC incomplet pour ${d.partialHist} joueur(s) : avant le premier relevé, leur TDC connu est supposé constant. Il se complète tout seul au fil des relevés.` : ""}<br>
      Part due : une recrue a droit à ${pctRec} % de la moyenne. ✏️ = pourcentage fixé à la main par DEADKAT. Les autres se partagent automatiquement le reste : un passeur a droit à ${pctOther} % de la moyenne, un chasseur à ${(d.roleCoef.C * 100).toFixed(1).replace(".", ",")} %, un grenier à ${(d.roleCoef.G * 100).toFixed(1).replace(".", ",")} %.${Math.abs(d.shareGap) > 0.005 ? `<br><b style="color:#fbbf24">⚠️ Les parts fixées ne totalisent pas 100 % de la moyenne (écart ${d.shareGap > 0 ? "+" : "−"}${Math.abs(d.shareGap).toFixed(2).replace(".", ",")} part) : le total des partages n'est pas nul. Baisse des pourcentages fixés ou laisse plus de joueurs en automatique.</b>` : ""}<br>
      Colonies : une colonie reverse ${d.colonyLinks.length ? "" : "(aucune détectée) "}une part de sa production à son parent${d.colonyLinks.length ? " (" + d.colonyLinks.map((c) => esc(c.colony) + " → " + esc(c.parent) + " " + prodFmtPct(c.pct * 100, false)).join(", ") + ")" : ""} ; le total de l'alliance ne change pas, seule la production nette de chacun change.<br>
      Partage = production nette 24 h − part due : positif, le joueur donne ; négatif, il reçoit.${d.partners ? `<br>Partenaires : leur part (${formatNumber(Math.round(d.partners.toPartners))}) est retirée de la production avant de calculer la moyenne à partager ; elle est livrée par les joueurs qui donnent (voir la carte « Partenaires » ci-dessous).` : ""}${d.oldestAt ? `<br>Lecture la plus ancienne : ${esc(prodFmtAge(d.now - d.oldestAt))}. ✅ = TDC lu en direct sur cette page.` : ""}</div>`;

    html += buildProdPartnersHtml(d);
    html += buildProdAdminHtml(d);
    html += buildProdOrdersHtml(d);

    if (d.unknown.length) {
      html += `<div class="fmz-prod-warn">TDC encore inconnu (exclus du calcul) : ${d.unknown.map(esc).join(", ")}. Ouvre la page Membres pour les ajouter.</div>`;
    }
    html += `</div>`;
    return html;
  }

  function setupProductionShareBox() {
    if (!IS_RESSOURCES || !document.body) return;
    let wrap = document.getElementById(PROD_BOX_ID);
    if (!wrap) {
      const anchor = findProdAnchor();
      if (!anchor || !anchor.parentNode) return;
      ensureProdStyles();
      ensureProdAdmStyles();
      wrap = document.createElement("div");
      wrap.id = PROD_BOX_ID;
      anchor.parentNode.insertBefore(wrap, anchor);
      prodLastSig = "";
      wrap.addEventListener("click", (ev) => {
        const cfgEl = ev.target && ev.target.closest ? ev.target.closest("[data-prod-cfg]") : null;
        if (cfgEl) {
          ev.preventDefault();
          ev.stopPropagation();
          handleProdCfgAction(cfgEl);
          return;
        }
        const actEl = ev.target && ev.target.closest ? ev.target.closest("[data-prod-act]") : null;
        if (actEl) {
          ev.preventDefault();
          ev.stopPropagation();
          handleProdOrderAction(actEl);
          return;
        }
        const b = ev.target && ev.target.closest ? ev.target.closest("#fmz-prod-btn") : null;
        if (!b) return;
        ev.preventDefault();
        ev.stopPropagation();
        let cur = false;
        try { cur = localStorage.getItem(PROD_OPEN_KEY) === "1"; } catch (e) {}
        try { localStorage.setItem(PROD_OPEN_KEY, cur ? "0" : "1"); } catch (e) {}
        prodLastSig = "";
        setupProductionShareBox();
      });
    }
    let open = false;
    try { open = localStorage.getItem(PROD_OPEN_KEY) === "1"; } catch (e) {}
    const d = open ? collectProductionData() : null;
    const sig = open
      ? JSON.stringify([3, prodOrdersMsg, convoyOrdersSig(d.now), Math.floor(Date.now() / 60000), d.rows.map((r) => [r.key, r.tdc, r.role]), d.unknown, getProdColonies(), allianceCfg.coords, allianceCfg.shares, allianceCfg.partners, prodCfgMsg, isConvoyAdmin()])
      : "closed";
    if (sig === prodLastSig && wrap.firstChild) return;
    // Ne pas effacer un pourcentage en cours de saisie : on redessine dès que le champ perd le focus
    const focused = document.activeElement;
    if (open && wrap.firstChild && focused && wrap.contains(focused) && /^(INPUT|SELECT|TEXTAREA)$/.test(focused.tagName)) return;
    prodLastSig = sig;
    wrap.innerHTML = buildProductionHtml(d, open);
  }

  // ===== Page Membres : suivi des ordres de convois sous le tableau =====
  // 1) Ordres en attente de traitement  2) Ordres en cours de livraison  3) Livraisons terminées
  // 100 % local : lit les ordres déjà synchronisés, aucun appel réseau.
  const MO_BOX_ID = "fmz-mo-box";

  function moFmtDur(sec) {
    const s = Math.max(0, Math.floor(Number(sec) || 0));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return d + "j " + h + "h";
    if (h > 0) return h + "h " + m + "min";
    return Math.max(1, m) + "min";
  }

  function moFmtClock(ts, now) {
    const d = new Date(ts);
    const n = new Date(now);
    const hh = String(d.getHours()).padStart(2, "0");
    const mm = String(d.getMinutes()).padStart(2, "0");
    const sameDay = d.getFullYear() === n.getFullYear() && d.getMonth() === n.getMonth() && d.getDate() === n.getDate();
    const day = sameDay ? "" : String(d.getDate()).padStart(2, "0") + "/" + String(d.getMonth() + 1).padStart(2, "0") + " ";
    return day + hh + "h" + mm;
  }

  // Convois d'un ordre encore en route : total, nombre, prochaine et derniere arrivee
  function moFlights(o, now) {
    const r = { total: 0, n: 0, nextAt: 0, lastAt: 0 };
    for (const d of (o && o.deliveries) || []) {
      const at = Number(d && d.arrivalAt);
      if (!(at > now)) continue;
      r.total += (Number(d.wood) || 0) + (Number(d.apples) || 0);
      r.n++;
      r.nextAt = r.nextAt ? Math.min(r.nextAt, at) : at;
      r.lastAt = Math.max(r.lastAt, at);
    }
    return r;
  }

  function moAntsSub(o, onlyFlying, now) {
    const t = orderAntsText(orderAnts(o, onlyFlying, now));
    return t ? `<span class="fmz-mo-sub">${t}</span>` : "";
  }

  function moInflight(o, now) {
    return moFlights(o, now).total;
  }

  // Livraison faite par un autre joueur que le donneur de l'ordre (DEADKAT, legrotteuh, peps ou un admin).
  // onlyFlying : ne considère que les convois encore en route.
  function moProxyHtml(o, now, onlyFlying) {
    const by = [];
    for (const d of (o && o.deliveries) || []) {
      if (!d) continue;
      if (onlyFlying && !(Number(d.arrivalAt) > now)) continue;
      const who = d.by || d.loggedBy;
      if (!who || samePseudo(who, o.from)) continue;
      const label = playerDisplayName(who);
      if (!by.includes(label)) by.push(label);
    }
    if (!by.length) return "";
    return `<span class="fmz-mo-sub fmz-mo-proxy">🔁 Livré par ${by.map((b) => pnLinkHtml(b)).join(", ")} à la place de ${pnLinkHtml(playerDisplayName(o.from))}</span>`;
  }

  function ensureMoStyles() {
    if (document.getElementById("fmz-mo-style")) return;
    const st = document.createElement("style");
    st.id = "fmz-mo-style";
    st.textContent = `
      #fmz-mo-box { margin: 14px 0; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: #e5e7eb; }
      #fmz-mo-box .fmz-mo-sec { margin: 0 0 10px; padding: 10px; border-radius: 10px; border: 1px solid #1e293b; background: #0b1220; }
      #fmz-mo-box .fmz-mo-h { display: flex; justify-content: space-between; align-items: center; gap: 8px; margin: 0 0 8px; font-size: 14px; font-weight: 700; color: #f8fafc; }
      #fmz-mo-box .fmz-mo-count { padding: 1px 8px; border-radius: 999px; background: #111c33; border: 1px solid #1e3a5f; font-size: 12px; font-weight: 700; color: #93c5fd; }
      #fmz-mo-box .fmz-mo-wrap { overflow-x: auto; -webkit-overflow-scrolling: touch; }
      #fmz-mo-box table.fmz-mo-t { border-collapse: collapse; width: 100%; margin: 0; background: transparent; }
      #fmz-mo-box table.fmz-mo-t th { padding: 6px 8px; background: #0f172a; color: #93c5fd; font-size: 11px; font-weight: 700; text-align: left; white-space: nowrap; border: 0; border-bottom: 1px solid #1e3a5f; }
      #fmz-mo-box table.fmz-mo-t td { padding: 6px 8px; text-align: left; border: 0; border-bottom: 1px solid #16233b; color: #e5e7eb; font-size: 12.5px; background: transparent; }
      #fmz-mo-box table.fmz-mo-t td.fmz-mo-num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
      #fmz-mo-box tr.fmz-mo-late td { background: #33141a; }
      #fmz-mo-box tr.fmz-mo-mine td { box-shadow: inset 2px 0 0 #fbbf24; }
      #fmz-mo-box .fmz-mo-red { color: #fca5a5; font-weight: 700; }
      #fmz-mo-box .fmz-mo-sub { display: block; font-size: 11px; color: #94a3b8; }
      #fmz-mo-box .fmz-mo-proxy { color: #fbbf24; }
      #fmz-mo-box .fmz-mo-empty { font-size: 12.5px; color: #94a3b8; }
      /* Sections colorées comme la maquette : orange (en attente), bleu (en livraison), vert (terminée) */
      #fmz-mo-box .fmz-mo-sec { border-radius: 14px; padding: 12px; background: #0a1324; }
      #fmz-mo-box .fmz-mo-pend { border: 1px solid #8a5a12; box-shadow: 0 0 0 1px rgba(245,158,11,.12) inset; }
      #fmz-mo-box .fmz-mo-proc { border: 1px solid #1f5f9e; box-shadow: 0 0 0 1px rgba(56,189,248,.12) inset; }
      #fmz-mo-box .fmz-mo-done { border: 1px solid #1c7a4f; box-shadow: 0 0 0 1px rgba(52,211,153,.12) inset; }
      #fmz-mo-box .fmz-mo-pend table.fmz-mo-t th { background: #3b2a0c; color: #fcd9a0; border-bottom-color: #8a5a12; }
      #fmz-mo-box .fmz-mo-proc table.fmz-mo-t th { background: #0f2747; color: #a8d4ff; border-bottom-color: #1f5f9e; }
      #fmz-mo-box .fmz-mo-done table.fmz-mo-t th { background: #0d3524; color: #a7f0c8; border-bottom-color: #1c7a4f; }
      #fmz-mo-box .fmz-mo-pend .fmz-mo-count { background: #3b2a0c; border-color: #8a5a12; color: #fbbf24; }
      #fmz-mo-box .fmz-mo-proc .fmz-mo-count { background: #0f2747; border-color: #1f5f9e; color: #7dd3fc; }
      #fmz-mo-box .fmz-mo-done .fmz-mo-count { background: #0d3524; border-color: #1c7a4f; color: #6ee7b7; }
      #fmz-mo-box tr.fmz-mo-late td { background: rgba(127,29,29,.28); }
      #fmz-mo-box .fmz-mo-eta { display: inline-flex; align-items: center; gap: 5px; font-weight: 700; color: #f1f5f9; }
      #fmz-mo-box .fmz-mo-eta .fmz-ico { width: 14px; height: 14px; color: #7dd3fc; }
      #fmz-mo-box .fmz-mo-bar { display: block; height: 6px; margin-top: 5px; border-radius: 99px; background: #16294a; overflow: hidden; }
      #fmz-mo-box .fmz-mo-bar i { display: block; height: 100%; border-radius: 99px; background: linear-gradient(90deg,#2563eb,#38bdf8); }
    `;
    document.head.appendChild(st);
  }

  function buildMembersOrdersHtml(now) {
    const me = getDevUser();
    const withState = convoyOrders.filter(Boolean).map((o) => ({ o, st: getOrderState(o, now) }));
    const pend = sortOrdersByTravel(withState.filter((x) => x.st.state === "todo" || x.st.state === "late").map((x) => x.o));
    // En cours de livraison : tout ordre qui a au moins un convoi encore en route (livre en entier ou en partie)
    const proc = convoyOrders.filter(Boolean)
      .map((o) => ({ o, fl: moFlights(o, now) }))
      .filter((x) => x.fl.total > 0)
      .sort((a, b) => a.fl.nextAt - b.fl.nextAt);
    const done = withState.filter((x) => x.st.state === "treated").sort((a, b) => b.st.treatedAt - a.st.treatedAt);

    const names = (o) => `<td>${pnLinkHtml(playerDisplayName(o.from))}</td><td>${pnLinkHtml(playerDisplayName(o.to))}</td><td class="fmz-mo-num">${formatNumber(o.amount)}</td>`;
    const section = (title, count, head, rowsHtml, emptyTxt, tone) => `
      <div class="fmz-mo-sec fmz-mo-${tone}">
        <div class="fmz-mo-h"><span>${title}</span><span class="fmz-mo-count">${count}</span></div>
        ${count
          ? `<div class="fmz-mo-wrap"><table class="fmz-mo-t"><thead><tr>${head}</tr></thead><tbody>${rowsHtml}</tbody></table></div>`
          : `<div class="fmz-mo-empty">${esc(emptyTxt)}</div>`}
      </div>`;

    const pendRows = pend.map((o) => {
      const st = getOrderState(o, now);
      const del = orderDelivered(o);
      const rem = orderRemaining(o);
      const fly = moInflight(o, now);
      let stateHtml;
      if (st.state === "late") {
        stateHtml = `<span class="fmz-mo-red">⚠️ En retard</span><span class="fmz-mo-sub">Reste ${formatNumber(rem)}${fly ? " · " + formatNumber(fly) + " en route" : ""}</span>`;
      } else {
        const lateIn = st.lateAt ? `<span class="fmz-mo-sub">retard dans ${esc(moFmtDur((st.lateAt - now) / 1000))}</span>` : "";
        stateHtml = (del.total > 0 ? `Reste ${formatNumber(rem)}` : "À livrer") + (fly ? ` <span class="fmz-mo-sub">${formatNumber(fly)} en route</span>` : "") + lateIn;
      }
      const cls = (st.state === "late" ? "fmz-mo-late " : "") + (isOrderGiver(o, me) ? "fmz-mo-mine" : "");
      return `<tr class="${cls}">${names(o)}<td>${stateHtml}${moProxyHtml(o, now, false)}</td></tr>`;
    }).join("");

    const procRows = proc.map(({ o, fl }) => {
      const cls = isOrderGiver(o, me) ? "fmz-mo-mine" : "";
      const sub = fl.n > 1
        ? `${fl.n} convois · dernier à ${esc(moFmtClock(fl.lastAt, now))}`
        : esc(moFmtClock(fl.nextAt, now));
      return `<tr class="${cls}"><td>${pnLinkHtml(playerDisplayName(o.from))}</td><td>${pnLinkHtml(playerDisplayName(o.to))}</td>`
        + `<td class="fmz-mo-num">${formatNumber(fl.total)}<span class="fmz-mo-sub">sur ${formatNumber(o.amount)}</span>${moAntsSub(o, true, now)}</td>`
        + `<td><span class="fmz-mo-eta">${fmzIcon("clock")}dans ${esc(moFmtDur((fl.nextAt - now) / 1000))}</span><span class="fmz-mo-sub">${sub}</span>`
        + `<span class="fmz-mo-bar"><i style="width:${Math.max(4, Math.min(100, Math.round((fl.total / Math.max(1, Number(o.amount) || 1)) * 100)))}%"></i></span>${moProxyHtml(o, now, true)}</td></tr>`;
    }).join("");

    const doneRows = done.map(({ o, st }) => {
      const cls = isOrderGiver(o, me) ? "fmz-mo-mine" : "";
      return `<tr class="${cls}"><td>${pnLinkHtml(playerDisplayName(o.from))}</td><td>${pnLinkHtml(playerDisplayName(o.to))}</td><td class="fmz-mo-num">${formatNumber(o.amount)}${moAntsSub(o, false, now)}</td><td>${esc(moFmtClock(st.treatedAt, now))}<span class="fmz-mo-sub">archivé dans ${esc(moFmtDur((st.expiresAt - now) / 1000))}</span>${moProxyHtml(o, now, false)}</td></tr>`;
    }).join("");

    return section("📥 Ordres en attente de traitement", pend.length, "<th>Donneur</th><th>Receveur</th><th>Montant</th><th>État</th>", pendRows, "Aucun ordre en attente.", "pend")
      + section("🚚 Ordres en cours de livraison", proc.length, "<th>Donneur</th><th>Receveur</th><th>En route</th><th>Arrivée</th>", procRows, "Aucun ordre en cours de livraison.", "proc")
      + section("✅ Livraison terminée", done.length, "<th>Donneur</th><th>Receveur</th><th>Montant</th><th>Arrivée</th>", doneRows, "Aucune livraison terminée récemment.", "done");
  }

  // ---------- Cadrans intégrés dans les pages du jeu (même habillage que les menus du script) ----------
  function inlineCard(id, anchor, html, extraClass) {
    let wrap = document.getElementById(id);
    if (!wrap) {
      wrap = document.createElement("div");
      wrap.id = id;
      wrap.className = "fmz-inline";
      wrap.style.cssText = "clear:both;margin:12px auto;max-width:560px;text-align:left;font-family:system-ui,-apple-system,Roboto,Arial,sans-serif;font-size:12px;line-height:1.35;color:#e2e8f0";
      wrap.innerHTML = `<style>.fmz-inline *{box-sizing:border-box}.fmz-inline [id$="-close"]{display:none!important}</style><div id="fmz-gb-card" class="fmz-gb-card ${extraClass}" style="position:static!important;width:100%!important;max-width:none!important;max-height:none!important;overflow:visible!important"></div>`;
      anchor.parentNode.insertBefore(wrap, anchor.nextSibling);
    }
    const card = wrap.lastElementChild;
    const typing = card.contains(document.activeElement) && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName);
    if (!typing && wrap.fmzHtml !== html) {
      wrap.fmzHtml = html;
      card.innerHTML = html;
    }
  }

  function setupCommerceOrdersBox() {
    if (!IS_COMMERCE || !document.body) return;
    const launch = Array.from(document.querySelectorAll('input[type="submit"], input[type="button"], button'))
      .find((el) => /lancer le convoi/i.test(el.value || el.textContent || ""));
    const anchor = launch && (launch.closest("form") || launch.closest("table"));
    if (!anchor) return;
    const now = Date.now();
    const me = getDevUser();
    const orders = sortOrdersByTravel(getOrdersToDeliver(me));
    const list = orders.length ? orders.map((o) => renderOrderCardHtml(o, me, now)).join("") : `<div class="fmz-gb-empty">Aucune livraison à effectuer.</div>`;
    injectGlobalBubbleStyles();
    inlineCard("fmz-inline-convoys", anchor, renderSectionBlock("cv_give", "📤 Mes livraisons à effectuer", orders.length, list, "out", !!getCollapsedSections().cv_give), "");
  }

  let profileKeyShown = "";
  function setupAllyProfileCard() {
    if (!window.location.pathname.toLowerCase().endsWith("membre.php")) return;
    let pseudo = "";
    new URLSearchParams(window.location.search).forEach((v, k) => {
      if (k.toLowerCase() === "pseudo") pseudo = v;
    });
    const key = normalizePseudo(pseudo);
    if (!key || !getKnownAllianceKeys().has(key)) return;
    // Ancre : le cadre « Action » du profil (le plus grand parent qui ne contient pas « Informations »)
    let anchor = Array.from(document.querySelectorAll("a")).find((el) => !el.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock") && /envoyer un (message|convoi)/i.test(el.textContent || ""));
    while (anchor && anchor.parentElement && anchor.parentElement !== document.body && !/Informations/.test(anchor.parentElement.textContent)) anchor = anchor.parentElement;
    if (!anchor) return;
    if (profileKeyShown !== key) {
      profileKeyShown = key;
      selectedPlayerKey = key;
    }
    injectGlobalBubbleStyles();
    inlineCard("fmz-inline-player", anchor, renderPlayersPageHtml(getDevUser(), Date.now()), "");
  }

  // Page Membres du site : retire la légende des pastilles (Actif / Inactif 3 jours / Inactif 10 jours / En vacances / Banni / Colonisé).
  // On cherche le plus petit bloc qui contient les six libellés (le titre « Les membres de l'Alliance » et le tableau restent).
  function hideMembersLegend() {
    if (!PATH.includes("alliance.php") || !document.body) return;
    const t = (el) => String(el.textContent || "").replace(/\s+/g, " ").toLowerCase();
    const isLegend = (txt) =>
      txt.length <= 260 &&
      /\bactif\b/.test(txt) &&
      /inactif\s*\(?\s*3\s*jours/.test(txt) &&
      /inactif\s*\(?\s*10\s*jours/.test(txt) &&
      /vacances/.test(txt) &&
      /banni/.test(txt) &&
      /colonis/.test(txt);
    const hits = Array.from(document.body.querySelectorAll("div, table, ul, section, aside, p, span, td, dl"))
      .filter((el) => !el.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #fmz-sch-panel, #fmz-sch-banner, #fmz-pl-menu"))
      .filter((el) => el.getAttribute("data-fmz-legend") !== "1" && isLegend(t(el)));
    hits.forEach((el) => {
      // le plus profond uniquement : aucun enfant ne doit déjà contenir toute la légende
      if (Array.from(el.children).some((c) => isLegend(t(c)))) return;
      el.style.setProperty("display", "none", "important");
      el.setAttribute("data-fmz-legend", "1");
    });
  }

  function refreshInlineCards() {
    try { hideMembersLegend(); } catch (e) { console.warn("[fmz] légende membres", e); }
    try { setupCommerceOrdersBox(); } catch (e) { console.warn("[fmz] cadran convois", e); }
    try { setupAllyProfileCard(); } catch (e) { console.warn("[fmz] cadran joueur", e); }
    try { runPendingProfileAction(); } catch (e) { console.warn("[fmz] action profil", e); }
  }
  setInterval(refreshInlineCards, 1500);
  document.addEventListener("click", (e) => {
    if (e.target.closest && e.target.closest(".fmz-inline")) setTimeout(refreshInlineCards, 80);
  });

  // ===== Page Membres : habillage sombre (tableau en cartes, fond sombre, bouton vert) =====
  const DKM_STYLE_ID = "fmz-dkm-style";
  let dkmLastScan = 0;
  function ensureDkmStyles() {
    if (document.getElementById(DKM_STYLE_ID)) return;
    const st = document.createElement("style");
    st.id = DKM_STYLE_ID;
    st.textContent = `
      html.fmz-dkm, html.fmz-dkm body { background: #070f1f !important; background-image: none !important; color: #e2e8f0; }
      html.fmz-dkm .fmz-dkm-anc { background: transparent !important; background-image: none !important; box-shadow: none !important; border-color: transparent !important; }
      html.fmz-dkm body :where(p, span, div, li, label, font, b, strong, i, em, h1, h2, h3, h4, center, small):not(#fmz-mo-box *):not(#fmz-gb-root *):not(#fmz-gb-left-dock *):not(.fmz-inline *):not(.fmz-dkm-pc *) { color: #e2e8f0; }
      html.fmz-dkm body a:not(#fmz-mo-box a):not(#fmz-gb-root a):not(#fmz-gb-left-dock a):not(.fmz-dkm-pc a) { color: #7dd3fc; }
      html.fmz-dkm table.fmz-dkm-t { border-collapse: separate !important; border-spacing: 0 3px !important; background: transparent !important; border: 0 !important; width: 100% !important; }
      html.fmz-dkm table.fmz-dkm-t tr { background: transparent !important; }
      html.fmz-dkm table.fmz-dkm-t th { background: #0d1a31 !important; color: #8ea3c4 !important; border: 0 !important; font-size: 10px !important; font-weight: 700 !important; padding: 6px 3px !important; text-align: center; }
      html.fmz-dkm table.fmz-dkm-t td:not(.fmz-dkm-pc) { color: #e2e8f0 !important; }
      html.fmz-dkm table.fmz-dkm-t td { background: #0f1b31 !important; border: 0 !important; border-top: 1px solid #1b2c4b !important; border-bottom: 1px solid #1b2c4b !important; padding: 4px 3px !important; font-size: 12px !important; line-height: 1.2 !important; text-align: center; font-variant-numeric: tabular-nums; vertical-align: middle; white-space: nowrap; }
      html.fmz-dkm table.fmz-dkm-t td.fmz-dkm-rank { white-space: normal; font-size: 10.5px !important; line-height: 1.15 !important; }
      html.fmz-dkm table.fmz-dkm-t td:first-child { border-left: 1px solid #1b2c4b !important; border-radius: 9px 0 0 9px; }
      html.fmz-dkm table.fmz-dkm-t td:last-child { border-right: 1px solid #1b2c4b !important; border-radius: 0 9px 9px 0; }
      html.fmz-dkm table.fmz-dkm-t td:not(.fmz-dkm-pc) a, html.fmz-dkm table.fmz-dkm-t td:not(.fmz-dkm-pc) b, html.fmz-dkm table.fmz-dkm-t td:not(.fmz-dkm-pc) strong { color: #f8fafc !important; font-weight: 700; text-decoration: none; }
      html.fmz-dkm table.fmz-dkm-t td.fmz-dkm-pc a { text-decoration: none; }
      html.fmz-dkm table.fmz-dkm-t td img { max-height: 17px !important; width: auto !important; vertical-align: middle; }
      html.fmz-dkm .fmz-dkm-addall { display: inline-block !important; margin: 10px 0 !important; padding: 9px 14px !important; border: 1px solid #22c55e !important; border-radius: 10px !important; background: rgba(6,95,70,.35) !important; color: #86efac !important; font-weight: 700; text-decoration: none !important; font-size: 13px; }
      html.fmz-dkm .fmz-dkm-addall::before { content: "+ "; }
      html.fmz-dkm #fmz-rank-legend { background: #0d1a31 !important; color: #cbd5e1 !important; border: 1px solid #1b2c4b; }
      html.fmz-dkm #fmz-rank-legend span { color: #cbd5e1 !important; }
    `;
    document.head.appendChild(st);
  }

  function isLightColor(c) {
    const m = String(c || "").match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return false;
    if (m[4] !== undefined && Number(m[4]) < 0.2) return false;
    return (0.299 * m[1] + 0.587 * m[2] + 0.114 * m[3]) > 150;
  }

  // Habillage sombre de la page Membres désactivé : on garde la page aux couleurs d'origine du jeu.
  const DKM_THEME_ENABLED = false;

  function applyMembersTheme() {
    const root = document.documentElement;
    if (!DKM_THEME_ENABLED || !document.body || !isMembersPageView() || !isOwnMembersUrl()) {
      if (root.classList.contains("fmz-dkm")) root.classList.remove("fmz-dkm");
      return;
    }
    ensureDkmStyles();
    root.classList.add("fmz-dkm");
    const tables = Array.from(document.querySelectorAll("table")).filter(
      (tbl) => !(tbl.closest && tbl.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #" + MO_BOX_ID)) && memberTableCols(tbl)
    );
    tables.forEach((tbl) => {
      tbl.classList.add("fmz-dkm-t");
      const cols = memberTableCols(tbl);
      if (!cols) return;
      Array.from(tbl.rows || []).forEach((r, i) => {
        if (i > 0 && r.cells && r.cells[cols.rank]) r.cells[cols.rank].classList.add("fmz-dkm-rank");
        if (i > 0 && r.cells && r.cells[cols.pseudo]) r.cells[cols.pseudo].classList.add("fmz-dkm-pc");
      });
    });
    // Bouton « Ajouter tous les membres à ma liste d'amis »
    document.querySelectorAll("a, button, input[type=submit], input[type=button]").forEach((el) => {
      if (el.closest("#fmz-gb-root, #fmz-gb-left-dock, .fmz-inline, #" + MO_BOX_ID)) return;
      if (/ajouter\s+tous\s+les\s+membres/i.test(el.value || el.textContent || "")) el.classList.add("fmz-dkm-addall");
    });
    // Fonds clairs du jeu (beige) : rendus transparents pour laisser voir le fond sombre (scan léger, toutes les 4 s)
    const now = Date.now();
    if (now - dkmLastScan < 4000) return;
    dkmLastScan = now;
    const all = document.body.querySelectorAll("div, td, th, table, center, section, main, header, footer, ul, li, p, form, fieldset");
    let n = 0;
    for (const el of all) {
      if (++n > 1500) break;
      if (el.closest("#fmz-gb-root, #fmz-gb-left-dock, .fmz-inline, #" + MO_BOX_ID) || el.classList.contains("fmz-dkm-t")) continue;
      if (tables.some((t) => t.contains(el))) continue;
      if (isLightColor(getComputedStyle(el).backgroundColor)) el.classList.add("fmz-dkm-anc");
    }
  }

  function setupMembersOrdersBox() {
    if (!document.body || !isMembersPageView() || !isOwnMembersUrl()) return;
    const tables = Array.from(document.querySelectorAll("table")).filter(
      (tbl) => !(tbl.closest && tbl.closest(".fmz-inline, #fmz-gb-root, #fmz-gb-left-dock, #" + MO_BOX_ID)) && memberTableCols(tbl)
    );
    if (!tables.length) return;
    const anchor = tables[tables.length - 1];
    let el = document.getElementById(MO_BOX_ID);
    if (!el) {
      ensureMoStyles();
      el = document.createElement("div");
      el.id = MO_BOX_ID;
    }
    if (el.parentNode !== anchor.parentNode || el.previousSibling !== anchor) {
      anchor.parentNode.insertBefore(el, anchor.nextSibling);
    }
    const now = Date.now();
    const sig = JSON.stringify([convoyOrdersSig(now), Math.floor(now / 60000), getDevUser()]);
    if (el.dataset.sig === sig && el.firstChild) return;
    el.dataset.sig = sig;
    el.innerHTML = buildMembersOrdersHtml(now);
  }

  // ---------- Carte du forum : colonies + mouvements en temps réel ----------
  const FORUM_MAP_OPEN_KEY = "fmz_forum_map_open_v1";
  const FORUM_MAP_ICONS = { colony: "⛰️", enemy: "🏴", attack: "🐜", convoy: "🪵" };
  let forumMapTimer = null;
  let forumMapData = { at: 0, players: [], moves: [], unlocated: 0 };

  function forumMapCollect() {
    const now = Date.now();
    const byKey = new Map();
    const known = getKnownAllianceKeys();
    const addPlayer = (name) => {
      const k = normalizePseudo(name);
      if (!k || byKey.has(k) || !known.has(k)) return;
      const c = getPlayerCoordinates(name);
      if (c) byKey.set(k, { name: playerDisplayName(name), x: c.x, y: c.y });
    };
    DEFAULT_PLAYERS.forEach((p) => addPlayer(p.name));
    (rosterState.players || []).forEach((p) => addPlayer(p.pseudo));
    ((readMembersAuth() || { names: [] }).names || []).forEach((n) => addPlayer(n));
    // Ennemis ajoutés par DEADKAT : affichés sur la carte pour suivre les attaques en temps réel
    getEnemies().forEach((en) => {
      const k = normalizePseudo(en.name);
      if (!k || byKey.has(k) || known.has(k)) return;
      byKey.set(k, { name: en.name, x: en.x, y: en.y, enemy: true });
    });

    const coordOf = (obj, name) => {
      const k = normalizePseudo(name);
      if (byKey.has(k)) return byKey.get(k);
      if (!known.has(k)) return null; // ancien membre : plus affiché sur la carte
      if (obj && Number(obj.x) && Number(obj.y)) return { name, x: Number(obj.x), y: Number(obj.y) };
      return null;
    };

    const moves = [];
    let unlocated = 0;
    readCleanTimedArray(STORAGE_KEYS.attacks, now).forEach((a) => {
      if (!a || !(Number(a.arrivalAt) > now)) return;
      const from = coordOf(null, a.attacker);
      const to = coordOf(null, a.targetPseudo || a.target);
      if (!from || !to) { unlocated++; return; }
      const start = Number(a.detectedAt || a.startAt || 0) || now;
      moves.push({ kind: "attack", from, to, start, end: Number(a.arrivalAt), size: Number(a.ants) || 0, label: `${from.name} → ${to.name}` });
    });
    readCleanTimedArray(STORAGE_KEYS.movements, now).forEach((m) => {
      if (!m || m.type !== "convoy" || !(Number(m.arrivalAt) > now)) return;
      const fn = m.from && m.from.name, tn = m.to && m.to.name;
      const from = coordOf(m.from, fn);
      const to = coordOf(m.to, tn);
      if (!from || !to) { unlocated++; return; }
      const end = Number(m.arrivalAt);
      const start = Number(m.startAt || 0) || end - Math.max(1, Number(m.duration || 0)) * 1000;
      const qty = [m.wood ? formatNumber(m.wood) + " 🪵" : "", m.apples ? formatNumber(m.apples) + " 🍎" : ""].filter(Boolean).join(" ");
      moves.push({ kind: "convoy", from, to, start, end, size: (Number(m.wood) || 0) + (Number(m.apples) || 0), carry: m.wood ? "wood" : "apple", label: `${from.name} → ${to.name}${qty ? " (" + qty + ")" : ""}` });
    });
    forumMapData = { at: now, players: Array.from(byKey.values()), moves, unlocated };
  }

  let forumMapBgCache = null;
  let forumMapClouds = null;

  const FORUM_MAP_RING = 18;

  function forumMapNiceStep(range) {
    const raw = Math.max(1e-9, range / 6);
    const mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const f = raw / mag;
    return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * mag;
  }

  // Lumière du jour selon l'heure réelle : light 0 (nuit) → 1 (plein jour), twilight = lueur de l'aube / du crépuscule
  function forumMapDaylight() {
    const d = new Date();
    const h = d.getHours() + d.getMinutes() / 60;
    const s = Math.sin(((h - 6) / 12) * Math.PI);
    return {
      light: Math.max(0, Math.min(1, s * 3)),
      twilight: Math.max(0, Math.min(1, 1 - Math.abs(s - 0.12) / 0.2))
    };
  }

  // Cadre « vieux parchemin » : bord déchiré, double filet, coins, graduations de coordonnées, échelle et rose des vents
  function forumMapMakeFrame(W, H, dpr, grid, proj) {
    const RW = FORUM_MAP_RING;
    const f = document.createElement("canvas");
    f.width = Math.round(W * dpr); f.height = Math.round(H * dpr);
    const g = f.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    let seed = 777;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const jag = () => (rnd() - 0.5) * 3.2;

    const inner = [];
    for (let x = RW; x <= W - RW; x += 9) inner.push([x, RW + jag()]);
    for (let y = RW; y <= H - RW; y += 9) inner.push([W - RW + jag(), y]);
    for (let x = W - RW; x >= RW; x -= 9) inner.push([x, H - RW + jag()]);
    for (let y = H - RW; y >= RW; y -= 9) inner.push([RW + jag(), y]);
    const innerPath = () => {
      g.moveTo(inner[0][0], inner[0][1]);
      for (let i = 1; i < inner.length; i++) g.lineTo(inner[i][0], inner[i][1]);
      g.closePath();
    };

    const pg = g.createLinearGradient(0, 0, W, H);
    pg.addColorStop(0, "#ead9a6"); pg.addColorStop(0.5, "#d2b57a"); pg.addColorStop(1, "#e6d29c");
    g.beginPath(); g.rect(0, 0, W, H); innerPath();
    g.fillStyle = pg; g.fill("evenodd");

    g.save();
    g.beginPath(); g.rect(0, 0, W, H); innerPath(); g.clip("evenodd");
    for (let i = 0; i < Math.round(W * H / 900); i++) {
      g.fillStyle = rnd() > 0.5 ? "rgba(120,80,30,.10)" : "rgba(255,245,210,.14)";
      g.fillRect(rnd() * W, rnd() * H, 1 + rnd() * 2, 1 + rnd() * 2);
    }
    g.restore();

    g.save();
    g.shadowColor = "rgba(40,20,0,.55)"; g.shadowBlur = 6;
    g.strokeStyle = "#6e4a24"; g.lineWidth = 1.4;
    g.beginPath(); innerPath(); g.stroke();
    g.restore();

    g.strokeStyle = "#7a5230"; g.lineWidth = 1.6; g.strokeRect(4.5, 4.5, W - 9, H - 9);
    g.strokeStyle = "#a8793f"; g.lineWidth = 0.8; g.strokeRect(7.5, 7.5, W - 15, H - 15);

    [[0, 0, 1, 1], [W, 0, -1, 1], [0, H, 1, -1], [W, H, -1, -1]].forEach((k) => {
      g.save(); g.translate(k[0], k[1]); g.scale(k[2], k[3]);
      g.fillStyle = "#7a5230"; g.beginPath(); g.arc(11.5, 11.5, 3.2, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "#7a5230"; g.lineWidth = 1; g.beginPath(); g.arc(11.5, 11.5, 5.8, 0, Math.PI * 2); g.stroke();
      g.restore();
    });

    if (grid) {
      g.fillStyle = "#4a2f14"; g.strokeStyle = "#7a5230"; g.lineWidth = 1;
      g.font = "bold 9px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      grid.xs.forEach((q) => {
        const t = String(Math.round(q.v));
        g.fillText(t, q.X, 12.8); g.fillText(t, q.X, H - 12.8);
        g.beginPath(); g.moveTo(q.X, RW - 3); g.lineTo(q.X, RW); g.moveTo(q.X, H - RW); g.lineTo(q.X, H - RW + 3); g.stroke();
      });
      grid.ys.forEach((q) => {
        const t = String(Math.round(q.v));
        g.save(); g.translate(12.8, q.Y); g.rotate(-Math.PI / 2); g.fillText(t, 0, 0); g.restore();
        g.save(); g.translate(W - 12.8, q.Y); g.rotate(Math.PI / 2); g.fillText(t, 0, 0); g.restore();
        g.beginPath(); g.moveTo(RW - 3, q.Y); g.lineTo(RW, q.Y); g.moveTo(W - RW, q.Y); g.lineTo(W - RW + 3, q.Y); g.stroke();
      });
    }

    if (grid && proj) { // échelle
      const len = grid.step * proj.sc, x = RW + 14, y = H - RW - 14;
      g.lineCap = "butt";
      [["rgba(255,255,255,.85)", 4.5], ["#3b2a14", 1.6]].forEach((st) => {
        g.strokeStyle = st[0]; g.lineWidth = st[1];
        g.beginPath(); g.moveTo(x, y - 4); g.lineTo(x, y + 4); g.moveTo(x, y); g.lineTo(x + len, y); g.moveTo(x + len, y - 4); g.lineTo(x + len, y + 4); g.stroke();
      });
      const lab = Math.round(grid.step) + " cases";
      g.font = "bold 10px sans-serif"; g.textAlign = "left"; g.textBaseline = "bottom";
      g.lineJoin = "round"; g.lineWidth = 3; g.strokeStyle = "rgba(255,255,255,.85)"; g.strokeText(lab, x, y - 6);
      g.fillStyle = "#3b2a14"; g.fillText(lab, x, y - 6);
    }

    { // rose des vents
      const cx = W - RW - 34, cy = H - RW - 34, r = 19;
      g.save(); g.translate(cx, cy);
      g.fillStyle = "rgba(243,233,198,.82)"; g.strokeStyle = "#7a5230"; g.lineWidth = 1.6;
      g.beginPath(); g.arc(0, 0, r, 0, Math.PI * 2); g.fill(); g.stroke();
      g.lineWidth = 0.8; g.beginPath(); g.arc(0, 0, r - 3, 0, Math.PI * 2); g.stroke();
      const branch = (ang, len, col) => {
        g.fillStyle = col; g.beginPath();
        g.moveTo(Math.cos(ang) * len, Math.sin(ang) * len);
        g.lineTo(Math.cos(ang + Math.PI / 2) * 3.5, Math.sin(ang + Math.PI / 2) * 3.5);
        g.lineTo(Math.cos(ang - Math.PI / 2) * 3.5, Math.sin(ang - Math.PI / 2) * 3.5);
        g.closePath(); g.fill();
      };
      branch(0, r - 4, "#5b3a1e"); branch(Math.PI / 2, r - 4, "#5b3a1e"); branch(Math.PI, r - 4, "#5b3a1e");
      branch(-Math.PI / 2, r - 3, "#b91c1c");
      g.fillStyle = "#3b2a14"; g.beginPath(); g.arc(0, 0, 1.8, 0, Math.PI * 2); g.fill();
      g.font = "bold 10px sans-serif"; g.textAlign = "center"; g.textBaseline = "middle";
      g.lineJoin = "round"; g.lineWidth = 3; g.strokeStyle = "rgba(255,255,255,.85)"; g.strokeText("N", 0, -r - 8);
      g.fillStyle = "#3b2a14"; g.fillText("N", 0, -r - 8);
      g.restore();
    }
    return f;
  }

  // Décor de la plaine : herbe, collines, rivière, mares, chemins de terre, bosquets, brume — généré une fois par taille/disposition
  function forumMapBackground(W, H, dpr, avoid, proj) {
    const A = avoid || [];
    const sig = A.map((q) => Math.round(q.x / 4) + "," + Math.round(q.y / 4)).join(";");
    const pk = proj ? [proj.minX, proj.minY, proj.sc].map((v) => Math.round(v * 100)).join(",") : "none";
    const key = W + "x" + H + "@" + dpr + "|" + sig + "|" + pk;
    if (forumMapBgCache && forumMapBgCache.key === key) return forumMapBgCache;
    const RW = FORUM_MAP_RING;
    const c = document.createElement("canvas");
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    const g = c.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    let seed = 20261203;
    const rnd = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296; };
    const far = (x, y, d) => A.every((q) => Math.hypot(q.x - x, q.y - y) > d);

    const grad = g.createLinearGradient(0, 0, 0, H);
    grad.addColorStop(0, "#8cc660");
    grad.addColorStop(1, "#6aa543");
    g.fillStyle = grad; g.fillRect(0, 0, W, H);

    for (let i = 0; i < 26; i++) {
      const x = rnd() * W, y = rnd() * H, rx = 40 + rnd() * 90, ry = 25 + rnd() * 60;
      g.fillStyle = rnd() > 0.5 ? "rgba(190,230,120,.18)" : "rgba(40,100,40,.16)";
      g.beginPath(); g.ellipse(x, y, rx, ry, rnd() * Math.PI, 0, Math.PI * 2); g.fill();
    }

    // rivière sinueuse : on cherche un tracé qui reste à l'écart des colonies
    let river = null;
    for (let attempt = 0; attempt < 24 && !river; attempt++) {
      const horiz = rnd() > 0.5;
      const L = horiz ? W : H, T = horiz ? H : W;
      const a0 = T * (0.15 + rnd() * 0.7), a1 = T * (0.15 + rnd() * 0.7);
      const amp = Math.min(W, H) * (0.07 + rnd() * 0.08), k = 1.2 + rnd() * 1.4, ph = rnd() * Math.PI * 2;
      const rp = [];
      for (let i = 0; i <= 70; i++) {
        const t = i / 70;
        const along = -10 + t * (L + 20);
        const across = a0 + (a1 - a0) * t + Math.sin(t * Math.PI * k + ph) * amp;
        rp.push(horiz ? { x: along, y: across } : { x: across, y: along });
      }
      const hw = 5 + rnd() * 2.5;
      if (A.every((q) => rp.every((p) => Math.hypot(p.x - q.x, p.y - q.y) > hw + 34))) river = { pts: rp, hw };
    }
    const rw = river ? river.hw : 0;
    const riverDist = (x, y) => {
      if (!river) return Infinity;
      let m = Infinity;
      for (let i = 0; i < river.pts.length; i++) { const d = Math.hypot(river.pts[i].x - x, river.pts[i].y - y); if (d < m) m = d; }
      return m;
    };

    // chemins de terre : réseau (arbre couvrant minimal) qui relie chaque colonie à sa plus proche voisine
    const paths = [], pathPts = [];
    if (A.length > 1) {
      const used = A.map((_, i) => i === 0);
      const dist = A.map((q) => Math.hypot(q.x - A[0].x, q.y - A[0].y));
      const from = A.map(() => 0);
      for (let n = 1; n < A.length; n++) {
        let best = -1;
        for (let i = 0; i < A.length; i++) if (!used[i] && (best < 0 || dist[i] < dist[best])) best = i;
        used[best] = true;
        const a = A[from[best]], b = A[best];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len > 1) {
          const off = (rnd() - 0.5) * len * 0.3;
          const cp = { x: (a.x + b.x) / 2 - ((b.y - a.y) / len) * off, y: (a.y + b.y) / 2 + ((b.x - a.x) / len) * off };
          const samples = [];
          for (let i = 0; i <= 60; i++) {
            const t = i / 60, u = 1 - t;
            const p = { x: u * u * a.x + 2 * u * t * cp.x + t * t * b.x, y: u * u * a.y + 2 * u * t * cp.y + t * t * b.y };
            samples.push(p); pathPts.push(p);
          }
          paths.push({ a, b, cp, samples, ia: from[best], ib: best, len });
        }
        for (let i = 0; i < A.length; i++) if (!used[i]) {
          const d = Math.hypot(A[i].x - b.x, A[i].y - b.y);
          if (d < dist[i]) { dist[i] = d; from[i] = best; }
        }
      }
    }
    // raccourcis : si le détour par le réseau est trop long, on ajoute un chemin direct
    if (A.length > 2) {
      const nN = A.length;
      const D = Array.from({ length: nN }, (_, i) => Array.from({ length: nN }, (_, j) => (i === j ? 0 : Infinity)));
      const relax = () => { for (let k = 0; k < nN; k++) for (let i = 0; i < nN; i++) for (let j = 0; j < nN; j++) if (D[i][k] + D[k][j] < D[i][j]) D[i][j] = D[i][k] + D[k][j]; };
      paths.forEach((p) => { D[p.ia][p.ib] = D[p.ib][p.ia] = p.len; });
      relax();
      const pairs = [];
      for (let i = 0; i < nN; i++) for (let j = i + 1; j < nN; j++) pairs.push([i, j, Math.hypot(A[i].x - A[j].x, A[i].y - A[j].y)]);
      pairs.sort((u, v) => u[2] - v[2]);
      let extra = 0;
      const maxExtra = Math.ceil(nN / 2), maxLen = Math.max(W, H) * 0.4;
      for (const [i, j, direct] of pairs) {
        if (extra >= maxExtra) break;
        if (direct <= 1 || direct > maxLen || D[i][j] <= direct * 1.6 + 10) continue;
        const a = A[i], b = A[j];
        const off = (rnd() - 0.5) * direct * 0.3;
        const cp = { x: (a.x + b.x) / 2 - ((b.y - a.y) / direct) * off, y: (a.y + b.y) / 2 + ((b.x - a.x) / direct) * off };
        const samples = [];
        for (let k = 0; k <= 60; k++) {
          const t = k / 60, u = 1 - t;
          const p = { x: u * u * a.x + 2 * u * t * cp.x + t * t * b.x, y: u * u * a.y + 2 * u * t * cp.y + t * t * b.y };
          samples.push(p); pathPts.push(p);
        }
        paths.push({ a, b, cp, samples, ia: i, ib: j, len: direct });
        D[i][j] = D[j][i] = direct; relax(); extra++;
      }
    }
    const pathNear = (x, y, d) => {
      const d2 = d * d;
      for (let i = 0; i < pathPts.length; i++) { const dx = pathPts[i].x - x, dy = pathPts[i].y - y; if (dx * dx + dy * dy < d2) return true; }
      return false;
    };

    // collines ombrées
    const hills = [];
    const maxHills = Math.min(7, Math.round(W * H / 55000));
    for (let tries = 0; tries < 60 && hills.length < maxHills; tries++) {
      const rx = 38 + rnd() * 45, ry = rx * (0.5 + rnd() * 0.2);
      const x = rx + 12 + rnd() * (W - 2 * rx - 24), y = ry + 12 + rnd() * (H - 2 * ry - 24);
      if (!far(x, y, rx + 26) || riverDist(x, y) < rw + rx * 0.7) continue;
      if (hills.some((h) => Math.hypot(h.x - x, h.y - y) < (h.rx + rx) * 0.9)) continue;
      hills.push({ x, y, rx, ry });
    }
    hills.forEach((h) => {
      g.fillStyle = "rgba(20,60,20,.16)";
      g.beginPath(); g.ellipse(h.x + h.rx * 0.18, h.y + h.ry * 0.28, h.rx, h.ry, 0, 0, Math.PI * 2); g.fill();
      const hg = g.createRadialGradient(h.x - h.rx * 0.3, h.y - h.ry * 0.45, 2, h.x, h.y, h.rx);
      hg.addColorStop(0, "#b4dd7c"); hg.addColorStop(1, "#78b24c");
      g.fillStyle = hg; g.beginPath(); g.ellipse(h.x, h.y, h.rx, h.ry, 0, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "rgba(40,100,40,.28)"; g.lineWidth = 1;
      [0.68, 0.38].forEach((k) => { g.beginPath(); g.ellipse(h.x - h.rx * 0.06, h.y - h.ry * 0.1, h.rx * k, h.ry * k, 0, 0, Math.PI * 2); g.stroke(); });
      g.strokeStyle = "rgba(255,255,210,.45)"; g.lineWidth = 1.4;
      g.beginPath(); g.ellipse(h.x, h.y, h.rx * 0.97, h.ry * 0.97, 0, Math.PI * 1.05, Math.PI * 1.55); g.stroke();
    });

    // dessin de la rivière : berge de sable, eau, reflets
    if (river) {
      const strokeRiver = (w, style) => {
        const p = river.pts;
        g.save(); g.lineCap = "round"; g.lineJoin = "round"; g.strokeStyle = style; g.lineWidth = w;
        g.beginPath(); g.moveTo(p[0].x, p[0].y);
        for (let i = 1; i < p.length - 1; i++) g.quadraticCurveTo(p[i].x, p[i].y, (p[i].x + p[i + 1].x) / 2, (p[i].y + p[i + 1].y) / 2);
        g.lineTo(p[p.length - 1].x, p[p.length - 1].y);
        g.stroke(); g.restore();
      };
      strokeRiver(river.hw * 2 + 9, "#dccb8c");
      strokeRiver(river.hw * 2, "#3d92c9");
      strokeRiver(river.hw * 1.1, "rgba(143,211,242,.7)");
      g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 1.1;
      for (let i = 0; i < 16; i++) {
        const p = river.pts[2 + Math.floor(rnd() * (river.pts.length - 4))];
        const len = 3 + rnd() * 5, x = p.x + (rnd() - 0.5) * river.hw, y = p.y + (rnd() - 0.5) * river.hw;
        g.beginPath(); g.moveTo(x - len, y); g.lineTo(x + len, y); g.stroke();
      }
    }

    // plans d'eau (3 maximum), à l'écart des colonies, de la rivière et des chemins
    const ponds = [];
    const base = Math.min(W, H) / 9;
    for (let tries = 0; tries < 80 && ponds.length < 3; tries++) {
      const rx = base * (0.8 + rnd() * 0.8), ry = rx * (0.5 + rnd() * 0.3);
      const cx = rx + 24 + rnd() * (W - 2 * rx - 48), cy = ry + 24 + rnd() * (H - 2 * ry - 48);
      const okAvoid = A.every((q) => Math.pow((q.x - cx) / (rx + 38), 2) + Math.pow((q.y - cy) / (ry + 38), 2) > 1);
      const okPonds = ponds.every((o) => Math.hypot(o.cx - cx, o.cy - cy) > (o.rx + rx) * 1.1);
      const okRiver = riverDist(cx, cy) > Math.max(rx, ry) + rw + 14;
      const okPaths = pathPts.every((p) => Math.pow((p.x - cx) / (rx + 12), 2) + Math.pow((p.y - cy) / (ry + 12), 2) > 1);
      if (okAvoid && okPonds && okRiver && okPaths) ponds.push({ cx, cy, rx, ry });
    }
    ponds.forEach((o) => {
      const blobs = [[0, 0, 1, 1], [-0.45, 0.12, 0.62, 0.8], [0.5, -0.1, 0.58, 0.75]];
      g.fillStyle = "#dccb8c"; // rive
      blobs.forEach((bl) => { g.beginPath(); g.ellipse(o.cx + bl[0] * o.rx, o.cy + bl[1] * o.ry, o.rx * bl[2] + 5, o.ry * bl[3] + 5, 0, 0, Math.PI * 2); g.fill(); });
      const wg = g.createRadialGradient(o.cx - o.rx * 0.2, o.cy - o.ry * 0.3, 2, o.cx, o.cy, o.rx * 1.1);
      wg.addColorStop(0, "#8fd3f2"); wg.addColorStop(1, "#3d92c9");
      g.fillStyle = wg;
      blobs.forEach((bl) => { g.beginPath(); g.ellipse(o.cx + bl[0] * o.rx, o.cy + bl[1] * o.ry, o.rx * bl[2], o.ry * bl[3], 0, 0, Math.PI * 2); g.fill(); });
      g.strokeStyle = "rgba(255,255,255,.55)"; g.lineWidth = 1.2; // reflets
      for (let i = 0; i < 4; i++) {
        const rx2 = o.rx * (0.15 + rnd() * 0.25), x = o.cx + (rnd() - 0.5) * o.rx, y = o.cy + (rnd() - 0.5) * o.ry * 0.9;
        g.beginPath(); g.ellipse(x, y, rx2, rx2 * 0.28, 0, 0.15 * Math.PI, 0.85 * Math.PI); g.stroke();
      }
      for (let i = 0; i < 3; i++) { // nénuphars
        const x = o.cx + (rnd() - 0.5) * o.rx * 1.1, y = o.cy + (rnd() - 0.5) * o.ry * 1.0, r = 4 + rnd() * 3;
        g.fillStyle = "#3f9a45"; g.beginPath(); g.arc(x, y, r, 0.25, Math.PI * 2 - 0.25); g.lineTo(x, y); g.fill();
        if (rnd() > 0.5) { g.fillStyle = "#fbcfe8"; g.beginPath(); g.arc(x + 1, y - 1, 1.8, 0, Math.PI * 2); g.fill(); }
      }
      g.strokeStyle = "#3a7a2c"; g.lineWidth = 1.5; // roseaux
      for (let i = 0; i < 5; i++) {
        const ang = rnd() * Math.PI * 2, x = o.cx + Math.cos(ang) * (o.rx + 2), y = o.cy + Math.sin(ang) * (o.ry + 2);
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + (rnd() - 0.5) * 3, y - 9 - rnd() * 4); g.stroke();
        g.fillStyle = "#7a4a1e"; g.fillRect(x - 1, y - 12, 2.5, 4);
      }
    });
    const inPond = (x, y, m) => ponds.some((o) => Math.pow((x - o.cx) / (o.rx + m), 2) + Math.pow((y - o.cy) / (o.ry + m), 2) < 1) || riverDist(x, y) < rw + 5 + m;

    // dessin des chemins de terre (+ ponts de planches là où ils franchissent la rivière)
    paths.forEach((p) => {
      g.save(); g.lineCap = "round"; g.lineJoin = "round";
      g.strokeStyle = "rgba(60,38,12,.26)"; g.lineWidth = 8.5; // ombre : léger relief
      g.beginPath(); g.moveTo(p.a.x + 0.8, p.a.y + 1.6); g.quadraticCurveTo(p.cp.x + 0.8, p.cp.y + 1.6, p.b.x + 0.8, p.b.y + 1.6); g.stroke();
      [["rgba(110,78,36,.38)", 7.5], ["#cdb27a", 5], ["#dcc590", 2.4]].forEach((st) => {
        g.strokeStyle = st[0]; g.lineWidth = st[1];
        g.beginPath(); g.moveTo(p.a.x, p.a.y); g.quadraticCurveTo(p.cp.x, p.cp.y, p.b.x, p.b.y); g.stroke();
      });
      g.strokeStyle = "rgba(255,243,205,.4)"; g.lineWidth = 1.1; // liseré de lumière
      g.beginPath(); g.moveTo(p.a.x - 0.6, p.a.y - 1.2); g.quadraticCurveTo(p.cp.x - 0.6, p.cp.y - 1.2, p.b.x - 0.6, p.b.y - 1.2); g.stroke();
      g.restore();
      for (let i = 2; i < p.samples.length - 2; i += 3) { // cailloux
        const s = p.samples[i];
        g.fillStyle = "rgba(110,85,55,.5)"; g.beginPath(); g.arc(s.x + (rnd() - 0.5) * 5, s.y + (rnd() - 0.5) * 5, 0.9, 0, Math.PI * 2); g.fill();
      }
      if (river) {
        for (let i = 0; i < p.samples.length - 1; i++) {
          const s = p.samples[i], n = p.samples[i + 1];
          if (riverDist(s.x, s.y) > river.hw + 3) continue;
          g.save(); g.translate(s.x, s.y); g.rotate(Math.atan2(n.y - s.y, n.x - s.x));
          g.fillStyle = "#9a6a35"; g.fillRect(-2, -6, 4, 12);
          g.fillStyle = "rgba(60,35,10,.85)"; g.fillRect(-2, -7, 4, 1.4); g.fillRect(-2, 5.6, 4, 1.4);
          g.restore();
        }
      }
    });

    // carrefours : place de terre là où au moins 3 chemins se rejoignent
    const deg = A.map(() => 0);
    paths.forEach((p) => { deg[p.ia]++; deg[p.ib]++; });
    A.forEach((q, i) => {
      if (deg[i] < 3) return;
      const r = 11 + Math.min(4, deg[i]);
      const pg = g.createRadialGradient(q.x, q.y, 2, q.x, q.y, r);
      pg.addColorStop(0, "#e2cd9a"); pg.addColorStop(0.75, "#d3b97f"); pg.addColorStop(1, "rgba(150,115,60,0)");
      g.fillStyle = pg; g.beginPath(); g.arc(q.x, q.y, r, 0, Math.PI * 2); g.fill();
      g.strokeStyle = "rgba(110,78,36,.35)"; g.lineWidth = 1;
      g.beginPath(); g.arc(q.x, q.y, r - 1, 0, Math.PI * 2); g.stroke();
      for (let k = 0; k < 7; k++) {
        const ang = rnd() * Math.PI * 2, dd = r * (0.45 + rnd() * 0.5);
        g.fillStyle = "rgba(110,85,55,.5)"; g.beginPath(); g.arc(q.x + Math.cos(ang) * dd, q.y + Math.sin(ang) * dd, 0.9, 0, Math.PI * 2); g.fill();
      }
    });

    // grille discrète de coordonnées (les graduations sont sur le cadre)
    let grid = null;
    if (proj) {
      const x0 = proj.minX - proj.ox / proj.sc, x1 = proj.minX + (W - proj.ox) / proj.sc;
      const y0 = proj.minY - proj.oy / proj.sc, y1 = proj.minY + (H - proj.oy) / proj.sc;
      const step = forumMapNiceStep(Math.max(x1 - x0, y1 - y0));
      grid = { step, xs: [], ys: [] };
      for (let i = Math.ceil(x0 / step); i <= Math.floor(x1 / step); i++) {
        const X = proj.ox + (i * step - proj.minX) * proj.sc;
        if (X > RW + 14 && X < W - RW - 14) grid.xs.push({ v: i * step, X });
      }
      for (let i = Math.ceil(y0 / step); i <= Math.floor(y1 / step); i++) {
        const Y = proj.oy + (i * step - proj.minY) * proj.sc;
        if (Y > RW + 14 && Y < H - RW - 14) grid.ys.push({ v: i * step, Y });
      }
      g.save(); g.strokeStyle = "rgba(255,255,255,.16)"; g.lineWidth = 1; g.setLineDash([3, 5]);
      grid.xs.forEach((q) => { g.beginPath(); g.moveTo(q.X, RW); g.lineTo(q.X, H - RW); g.stroke(); });
      grid.ys.forEach((q) => { g.beginPath(); g.moveTo(RW, q.Y); g.lineTo(W - RW, q.Y); g.stroke(); });
      g.restore();
    }

    // touffes d'herbe + fleurs
    const tufts = Math.round(W * H / 700);
    for (let i = 0; i < tufts; i++) {
      const x = rnd() * W, y = rnd() * H, h = 4 + rnd() * 5;
      if (inPond(x, y, 6) || pathNear(x, y, 5)) continue;
      g.strokeStyle = rnd() > 0.5 ? "rgba(46,110,40,.55)" : "rgba(200,240,130,.55)";
      g.lineWidth = 1;
      g.beginPath();
      g.moveTo(x, y); g.lineTo(x - 2, y - h);
      g.moveTo(x, y); g.lineTo(x, y - h - 1);
      g.moveTo(x, y); g.lineTo(x + 2, y - h);
      g.stroke();
    }
    const flowers = ["#fde68a", "#ffffff", "#fca5a5", "#c4b5fd"];
    for (let i = 0; i < Math.round(W * H / 5000); i++) {
      const x = rnd() * W, y = rnd() * H;
      if (inPond(x, y, 6) || pathNear(x, y, 5)) continue;
      g.fillStyle = flowers[Math.floor(rnd() * flowers.length)];
      g.beginPath(); g.arc(x, y, 1.6, 0, Math.PI * 2); g.fill();
    }

    // bosquets (arbres groupés) + quelques arbres isolés, triés par y pour le recouvrement
    const trees = [];
    const okTree = (x, y, sp) => far(x, y, 36) && !inPond(x, y, 16) && !pathNear(x, y, 13) && !trees.some((t) => Math.hypot(t.x - x, t.y - y) < sp);
    const groves = [];
    const maxGroves = Math.min(8, Math.round(W * H / 42000));
    for (let tries = 0; tries < 80 && groves.length < maxGroves; tries++) {
      const gx = 34 + rnd() * (W - 68), gy = 46 + rnd() * (H - 86), gr = 42 + rnd() * 38;
      if (!far(gx, gy, gr * 0.7 + 30) || inPond(gx, gy, gr * 0.5)) continue;
      if (groves.some((q) => Math.hypot(q.x - gx, q.y - gy) < (q.r + gr) * 0.8)) continue;
      groves.push({ x: gx, y: gy, r: gr });
    }
    groves.forEach((q) => {
      g.fillStyle = "rgba(25,80,35,.2)";
      g.beginPath(); g.ellipse(q.x, q.y + 4, q.r, q.r * 0.7, 0, 0, Math.PI * 2); g.fill();
      for (let i = 0; i < 40; i++) {
        const ang = rnd() * Math.PI * 2, rr = Math.sqrt(rnd()) * q.r;
        const x = q.x + Math.cos(ang) * rr, y = q.y + Math.sin(ang) * rr * 0.75, sz = 10 + rnd() * 8, pine = rnd() > 0.4;
        if (x < 26 || x > W - 26 || y < 42 || y > H - RW - 8) continue;
        if (okTree(x, y, 15)) trees.push({ x, y, sz, pine });
      }
    });
    const singles = Math.round(W * H / 20000);
    for (let tries = 0, n = 0; tries < 300 && n < singles; tries++) {
      const x = 26 + rnd() * (W - 52), y = 42 + rnd() * (H - 50 - RW), sz = 11 + rnd() * 9, pine = rnd() > 0.55;
      if (okTree(x, y, 24)) { trees.push({ x, y, sz, pine }); n++; }
    }
    trees.sort((t1, t2) => t1.y - t2.y).forEach((t) => {
      g.fillStyle = "rgba(0,0,0,.2)";
      g.beginPath(); g.ellipse(t.x + t.sz * 0.35, t.y + 1, t.sz * 0.8, t.sz * 0.28, 0, 0, Math.PI * 2); g.fill();
      g.fillStyle = "#6b4423"; g.fillRect(t.x - t.sz * 0.12, t.y - t.sz * 0.6, t.sz * 0.24, t.sz * 0.65);
      if (t.pine) {
        [["#1f6b3a", 0], ["#278049", 0.35], ["#2f9558", 0.7]].forEach((l, i) => {
          const w = t.sz * (0.95 - i * 0.2), top = t.y - t.sz * (1.0 + l[1] + 0.0), bot = t.y - t.sz * (0.35 + l[1]);
          g.fillStyle = l[0];
          g.beginPath(); g.moveTo(t.x, top - t.sz * 0.5); g.lineTo(t.x + w, bot); g.lineTo(t.x - w, bot); g.closePath(); g.fill();
        });
      } else {
        g.fillStyle = "#2f7d32"; g.beginPath(); g.arc(t.x, t.y - t.sz * 1.05, t.sz * 0.85, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(t.x - t.sz * 0.5, t.y - t.sz * 0.75, t.sz * 0.6, 0, Math.PI * 2); g.fill();
        g.beginPath(); g.arc(t.x + t.sz * 0.5, t.y - t.sz * 0.75, t.sz * 0.6, 0, Math.PI * 2); g.fill();
        g.fillStyle = "rgba(170,230,110,.55)"; g.beginPath(); g.arc(t.x - t.sz * 0.25, t.y - t.sz * 1.3, t.sz * 0.4, 0, Math.PI * 2); g.fill();
      }
    });

    const vg = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.4, W / 2, H / 2, Math.max(W, H) * 0.75);
    vg.addColorStop(0, "rgba(0,0,0,0)"); vg.addColorStop(1, "rgba(20,60,20,.28)");
    g.fillStyle = vg; g.fillRect(0, 0, W, H);

    // brume légère sur les bords
    [[0, 0, 0, 56], [0, H, 0, H - 56], [0, 0, 56, 0], [W, 0, W - 56, 0]].forEach((m) => {
      const mg = g.createLinearGradient(m[0], m[1], m[2], m[3]);
      mg.addColorStop(0, "rgba(238,246,232,.42)"); mg.addColorStop(1, "rgba(238,246,232,0)");
      g.fillStyle = mg; g.fillRect(0, 0, W, H);
    });
    for (let i = 0; i < 6; i++) {
      const x = rnd() * W, y = rnd() < 0.5 ? rnd() * 44 : H - rnd() * 44;
      const fg = g.createRadialGradient(x, y, 2, x, y, 60);
      fg.addColorStop(0, "rgba(255,255,255,.2)"); fg.addColorStop(1, "rgba(255,255,255,0)");
      g.fillStyle = fg; g.fillRect(x - 60, y - 60, 120, 120);
    }

    forumMapBgCache = { key, canvas: c, frame: forumMapMakeFrame(W, H, dpr, grid, proj), ponds, paths, routes: new Map(), lanes: new Map() };
    return forumMapBgCache;
  }

  // Nuages : dérivent lentement vers la droite, ombre portée sur la plaine
  function forumMapCloudPath(ctx, c, W, H, dx, dy) {
    const x = c.x * W + dx, y = c.y * H + dy;
    ctx.beginPath();
    c.puffs.forEach((q) => { ctx.moveTo(x + q[0] * c.s + q[2] * c.s, y + q[1] * c.s); ctx.arc(x + q[0] * c.s, y + q[1] * c.s, q[2] * c.s, 0, Math.PI * 2); });
  }

  function forumMapStepClouds(W, H) {
    const now = Date.now();
    if (!forumMapClouds) {
      forumMapClouds = [];
      for (let i = 0; i < 6; i++) {
        const s = 16 + Math.random() * 14;
        forumMapClouds.push({
          x: Math.random() * 1.3 - 0.15, y: 0.05 + Math.random() * 0.9, s, v: 5 + Math.random() * 6,
          puffs: [[0, 0, 1], [0.9, 0.15, 0.8], [-0.9, 0.2, 0.7], [0.4, -0.45, 0.8], [-0.35, -0.35, 0.65]],
          at: now
        });
      }
    }
    forumMapClouds.forEach((c) => {
      const dt = Math.min(0.5, (now - c.at) / 1000); c.at = now;
      c.x += (c.v * dt) / W;
      if (c.x > 1.2) { c.x = -0.2; c.y = 0.05 + Math.random() * 0.9; }
    });
  }

  const FORUM_MAP_FILTER_KEY = "fmz_forum_map_filter_v1";
  let forumMapFilter = { attack: true, convoy: true };
  try {
    const f = JSON.parse(localStorage.getItem(FORUM_MAP_FILTER_KEY) || "null");
    if (f && typeof f === "object") forumMapFilter = { attack: f.attack !== false, convoy: f.convoy !== false };
  } catch (e) {}

  // Itinéraire = suite de points ; « cost » ralentit le déplacement dans les virages et aux carrefours (l'arrivée reste à l'heure exacte)
  function forumMapMakeRoute(points, straight, junctions) {
    const n = points.length;
    const len = [0], cost = [0], head = [];
    for (let i = 1; i < n; i++) {
      head.push(Math.atan2(points[i].y - points[i - 1].y, points[i].x - points[i - 1].x));
      len.push(len[i - 1] + Math.hypot(points[i].x - points[i - 1].x, points[i].y - points[i - 1].y));
    }
    const jl = (junctions || []).map((i) => len[i]);
    const dAng = (a, b) => { let d = b - a; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI; return Math.abs(d); };
    for (let i = 1; i < n; i++) {
      const l = len[i] - len[i - 1];
      const s = i - 1;
      const turn = head.length > 4 ? dAng(head[Math.max(0, s - 2)], head[Math.min(head.length - 1, s + 2)]) : 0;
      const mid = (len[i] + len[i - 1]) / 2;
      let near = Infinity;
      jl.forEach((x) => { near = Math.min(near, Math.abs(mid - x)); });
      const slow = near < 16 ? 1.6 * (1 - near / 16) : 0;
      cost.push(cost[i - 1] + l * (1 + Math.min(1, turn * 2.5) + slow));
    }
    return { pts: points, len, cost, total: len[n - 1], totalCost: cost[n - 1], straight: !!straight, edges: [] };
  }

  function forumMapIdxAt(arr, target) {
    let lo = 0, hi = arr.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (arr[mid] <= target) lo = mid; else hi = mid; }
    return lo;
  }

  function forumMapPointAtLen(rt, d) {
    d = Math.max(0, Math.min(rt.total, d));
    const i = forumMapIdxAt(rt.len, d);
    const j = Math.min(i + 1, rt.pts.length - 1);
    const a = rt.pts[i], b = rt.pts[j];
    const seg = rt.len[j] - rt.len[i];
    const u = seg > 0 ? (d - rt.len[i]) / seg : 0;
    return { x: a.x + (b.x - a.x) * u, y: a.y + (b.y - a.y) * u, i };
  }

  function forumMapLenAtFrac(rt, f) {
    f = Math.max(0, Math.min(1, f));
    const c = f * rt.totalCost;
    const i = forumMapIdxAt(rt.cost, c);
    const j = Math.min(i + 1, rt.cost.length - 1);
    const seg = rt.cost[j] - rt.cost[i];
    const u = seg > 0 ? (c - rt.cost[i]) / seg : 0;
    return rt.len[i] + (rt.len[j] - rt.len[i]) * u;
  }

  function forumMapHeadingAtLen(rt, d) {
    const a = forumMapPointAtLen(rt, d - 4), b = forumMapPointAtLen(rt, d + 4);
    if (Math.hypot(b.x - a.x, b.y - a.y) < 0.01) {
      const f = rt.pts[0], l = rt.pts[rt.pts.length - 1];
      return Math.atan2(l.y - f.y, l.x - f.x);
    }
    return Math.atan2(b.y - a.y, b.x - a.x);
  }

  // Plus court chemin sur le réseau de chemins de terre (colonie → colonie)
  function forumMapRoute(bg, pts, fromName, toName) {
    const kf = normalizePseudo(fromName), kt = normalizePseudo(toName);
    const key = kf + ">" + kt;
    if (bg.routes.has(key)) return bg.routes.get(key);
    let route = null;
    const ia = pts.findIndex((p) => normalizePseudo(p.name) === kf);
    const ib = pts.findIndex((p) => normalizePseudo(p.name) === kt);
    if (ia >= 0 && ib >= 0 && ia !== ib && bg.paths && bg.paths.length) {
      const n = pts.length;
      const dist = Array(n).fill(Infinity), from = Array(n).fill(null), done = Array(n).fill(false);
      dist[ia] = 0;
      for (let it = 0; it < n; it++) {
        let u = -1;
        for (let i = 0; i < n; i++) if (!done[i] && (u < 0 || dist[i] < dist[u])) u = i;
        if (u < 0 || dist[u] === Infinity) break;
        done[u] = true;
        if (u === ib) break;
        bg.paths.forEach((e) => {
          const v = e.ia === u ? e.ib : e.ib === u ? e.ia : -1;
          if (v < 0 || done[v]) return;
          const nd = dist[u] + e.len;
          if (nd < dist[v]) { dist[v] = nd; from[v] = { u, e }; }
        });
      }
      if (from[ib]) {
        const segs = [];
        for (let c = ib; from[c]; c = from[c].u) segs.unshift({ e: from[c].e, fwd: from[c].e.ia === from[c].u });
        const line = [], info = [], junc = [];
        segs.forEach((sg, si) => {
          const sm = sg.fwd ? sg.e.samples : sg.e.samples.slice().reverse();
          const i0 = line.length ? line.length - 1 : 0;
          sm.forEach((p, i) => { if (line.length && i === 0) return; line.push(p); });
          const i1 = line.length - 1;
          info.push({ ei: bg.paths.indexOf(sg.e), i0, i1 });
          if (si < segs.length - 1) junc.push(i1);
        });
        if (line.length > 1) {
          route = forumMapMakeRoute(line, false, junc);
          route.edges = info.map((e) => ({ ei: e.ei, d0: route.len[e.i0], d1: route.len[e.i1] }));
        }
      }
    }
    if (route) route.key = key;
    bg.routes.set(key, route);
    return route;
  }

  function forumMapStrokeRoute(ctx, rt, d0, d1) {
    if (d1 <= d0) return;
    const a = forumMapPointAtLen(rt, d0), b = forumMapPointAtLen(rt, d1);
    ctx.beginPath(); ctx.moveTo(a.x, a.y);
    for (let i = a.i + 1; i <= b.i; i++) ctx.lineTo(rt.pts[i].x, rt.pts[i].y);
    ctx.lineTo(b.x, b.y); ctx.stroke();
  }

  // Fourmi vectorielle (regarde vers +x, puis pivotée) : pattes qui marchent, bûche ou pomme portée
  function forumMapDrawAnt(ctx, x, y, ang, phase, col, carry, sc) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(ang);
    if (sc < 1) { ctx.scale(sc, sc); ctx.globalAlpha *= Math.max(0.2, sc); }
    ctx.lineCap = "round"; ctx.strokeStyle = col; ctx.lineWidth = 0.9;
    for (let i = 0; i < 3; i++) for (let s = -1; s <= 1; s += 2) {
      const sw = Math.sin(phase + ((i + (s > 0 ? 1 : 0)) % 2) * Math.PI) * 1.5;
      const ox = (i - 1) * 1.9;
      ctx.beginPath(); ctx.moveTo(ox, 0); ctx.lineTo(ox + sw, s * 4.4); ctx.stroke();
    }
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.ellipse(-4.2, 0, 3.2, 2.3, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.ellipse(-0.2, 0, 2.2, 1.7, 0, 0, Math.PI * 2); ctx.fill();
    ctx.beginPath(); ctx.arc(3.2, 0, 1.8, 0, Math.PI * 2); ctx.fill();
    ctx.lineWidth = 0.7;
    ctx.beginPath(); ctx.moveTo(4.2, -0.7); ctx.lineTo(6.4, -2.4); ctx.moveTo(4.2, 0.7); ctx.lineTo(6.4, 2.4); ctx.stroke();
    if (carry === "wood") {
      ctx.fillStyle = "#a2713a"; ctx.strokeStyle = "#5a3a16"; ctx.lineWidth = 0.7;
      ctx.beginPath(); ctx.rect(-4.5, -1.6, 9, 3.2); ctx.fill(); ctx.stroke();
      ctx.fillStyle = "#d8b27a"; ctx.beginPath(); ctx.ellipse(4.5, 0, 0.9, 1.6, 0, 0, Math.PI * 2); ctx.fill();
    } else if (carry === "apple") {
      ctx.fillStyle = "#dc2626"; ctx.beginPath(); ctx.arc(5.4, 0, 2.5, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = "#16a34a"; ctx.beginPath(); ctx.ellipse(6.6, -2.2, 1.3, 0.7, -0.6, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  function forumMapEdgeAt(rt, d) {
    const e = rt.edges.find((q) => d >= q.d0 && d <= q.d1);
    return e ? e.ei : -1;
  }

  // Piste de phéromones (reflet qui s'estompe, plus marqué sur les tronçons fréquentés) + traces de pas
  function forumMapDrawTrail(ctx, rt, upto, rgb, fade, tr, k) {
    if (rt.straight || upto < 6 || fade <= 0.02) return;
    const tint = rgb === "185,28,28" ? "255,176,150" : "165,205,255";
    ctx.save(); ctx.lineCap = "round"; ctx.lineWidth = 3.2;
    for (let s = 0; s < upto; s += 12) {
      const s1 = Math.min(upto, s + 12);
      const pf = 0.7 + 0.15 * Math.min(3, tr.get(forumMapEdgeAt(rt, (s + s1) / 2)) || 0);
      const a = k * fade * pf * 0.5 * Math.exp(-(upto - s) / (110 * (0.5 + 0.5 * k)));
      if (a < 0.02) continue;
      const p0 = forumMapPointAtLen(rt, s), p1 = forumMapPointAtLen(rt, s1);
      ctx.strokeStyle = `rgba(${tint},${a.toFixed(3)})`;
      ctx.beginPath(); ctx.moveTo(p0.x, p0.y); ctx.lineTo(p1.x, p1.y); ctx.stroke();
    }
    for (let s = 4, n = 0; s < upto; s += 7, n++) {
      const a = k * fade * 0.45 * Math.exp(-(upto - s) / (170 * (0.5 + 0.5 * k)));
      if (a < 0.03) continue;
      const q = forumMapPointAtLen(rt, s), ang = forumMapHeadingAtLen(rt, s) + Math.PI / 2;
      const side = (n % 2 ? 1 : -1) * 1.7;
      ctx.fillStyle = `rgba(88,58,28,${a.toFixed(3)})`;
      ctx.beginPath(); ctx.arc(q.x + Math.cos(ang) * side, q.y + Math.sin(ang) * side, 0.85, 0, Math.PI * 2); ctx.fill();
    }
    ctx.restore();
  }

  let forumMapTrails = new Map();
  let forumMapTrailsKey = "";
  let forumMapSel = null; // { kind: "colony" | "move", k, label }
  let forumMapHit = { colonies: [], moves: [] };

  // Décale un itinéraire sur le côté (voie parallèle) ; le décalage s'efface près des colonies
  function forumMapLaneRoute(bg, rt, off) {
    if (!off || rt.straight || !rt.key) return rt;
    const key = rt.key + "#" + off;
    if (bg.lanes.has(key)) return bg.lanes.get(key);
    const n = rt.pts.length;
    const pts = rt.pts.map((p, i) => {
      const a = rt.pts[Math.max(0, i - 2)], b = rt.pts[Math.min(n - 1, i + 2)];
      const h = Math.atan2(b.y - a.y, b.x - a.x) + Math.PI / 2;
      const t = Math.max(0, Math.min(1, rt.len[i] / 16, (rt.total - rt.len[i]) / 16));
      return { x: p.x + Math.cos(h) * off * t, y: p.y + Math.sin(h) * off * t };
    });
    const r = { ...rt, pts };
    bg.lanes.set(key, r);
    return r;
  }

  function forumMapPill(ctx, x, y, text, rgb) {
    ctx.font = "bold 10px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
    const w = ctx.measureText(text).width + 10, h = 15, r = 7;
    const x0 = x - w / 2, y0 = y - h / 2;
    ctx.beginPath();
    ctx.moveTo(x0 + r, y0); ctx.arcTo(x0 + w, y0, x0 + w, y0 + h, r); ctx.arcTo(x0 + w, y0 + h, x0, y0 + h, r);
    ctx.arcTo(x0, y0 + h, x0, y0, r); ctx.arcTo(x0, y0, x0 + w, y0, r); ctx.closePath();
    ctx.fillStyle = "rgba(255,255,255,.88)"; ctx.fill();
    ctx.strokeStyle = `rgba(${rgb},.9)`; ctx.lineWidth = 1.2; ctx.stroke();
    ctx.fillStyle = "#1f2a14"; ctx.fillText(text, x, y + 0.5);
  }

  function forumMapFmtRemaining(sec) {
    const s = Math.max(0, Math.ceil(sec));
    const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
    if (d) return d + "j " + h + "h";
    if (h) return h + "h" + String(m).padStart(2, "0");
    return m + "m" + String(r).padStart(2, "0") + "s";
  }

  function forumMapDraw(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const W = canvas.clientWidth || 300;
    const H = canvas.clientHeight || 260;
    if (canvas.width !== Math.round(W * dpr) || canvas.height !== Math.round(H * dpr)) {
      canvas.width = Math.round(W * dpr);
      canvas.height = Math.round(H * dpr);
    }
    const ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalAlpha = 1;
    ctx.clearRect(0, 0, W, H);

    // projection des colonies
    const pts = forumMapData.players;
    let px = () => 0, py = () => 0;
    const avoid = [];
    let proj = null;
    if (pts.length) {
      let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      pts.forEach((p) => { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minY = Math.min(minY, p.y); maxY = Math.max(maxY, p.y); });
      const padX = Math.max(4, (maxX - minX) * 0.03), padY = Math.max(4, (maxY - minY) * 0.03);
      minX -= padX; maxX += padX; minY -= padY; maxY += padY;
      const m = 54;
      const sc = Math.min((W - 2 * m) / (maxX - minX), (H - 2 * m) / (maxY - minY));
      const ox = (W - sc * (maxX - minX)) / 2, oy = (H - sc * (maxY - minY)) / 2;
      px = (x) => ox + (x - minX) * sc;
      py = (y) => oy + (y - minY) * sc;
      proj = { minX, minY, sc, ox, oy };
      pts.forEach((p) => avoid.push({ x: px(p.x), y: py(p.y) }));
    }

    const bg = forumMapBackground(W, H, dpr, avoid, proj);
    ctx.drawImage(bg.canvas, 0, 0, W, H);
    forumMapStepClouds(W, H);

    // ombres des nuages sur le sol
    ctx.fillStyle = "rgba(10,40,10,.14)";
    forumMapClouds.forEach((c) => { forumMapCloudPath(ctx, c, W, H, 26, 34); ctx.fill(); });

    // ambiance jour / nuit selon l'heure réelle
    const dl = forumMapDaylight();
    const night = 1 - dl.light;
    if (night > 0.01) { ctx.fillStyle = `rgba(10,18,52,${(0.52 * night).toFixed(3)})`; ctx.fillRect(0, 0, W, H); }
    if (dl.twilight > 0.01) { ctx.fillStyle = `rgba(255,150,70,${(0.14 * dl.twilight).toFixed(3)})`; ctx.fillRect(0, 0, W, H); }

    if (!pts.length) {
      ctx.fillStyle = "#1f3d1a"; ctx.font = "13px sans-serif"; ctx.textAlign = "left"; ctx.textBaseline = "alphabetic";
      ctx.fillText("Aucune coordonnée connue (ouvre la page Membres).", 30, 44);
      ctx.drawImage(bg.frame, 0, 0, W, H);
      return;
    }

    // la nuit, les colonies s'éclairent
    if (night > 0.12) {
      ctx.save(); ctx.globalCompositeOperation = "lighter";
      pts.forEach((p) => {
        const X = px(p.x), Y = py(p.y);
        const gl = ctx.createRadialGradient(X, Y, 2, X, Y, 34);
        const gc = p.enemy ? "255,80,60" : "255,200,100";
        gl.addColorStop(0, `rgba(${gc},${(0.5 * night).toFixed(3)})`); gl.addColorStop(1, `rgba(${gc},0)`);
        ctx.fillStyle = gl; ctx.fillRect(X - 34, Y - 34, 68, 68);
      });
      ctx.restore();
    }

    const now = Date.now();
    if (forumMapTrailsKey !== bg.key) { forumMapTrails.clear(); forumMapTrailsKey = bg.key; }
    forumMapHit = { colonies: [], moves: [] };
    const meKey = normalizePseudo(getDevUser());
    const antCount = (n, fb) => (n > 0 ? Math.max(1, Math.min(3, 1 + Math.floor(Math.log10(n + 1) / 2.2))) : fb);
    const labels = [];

    const cand = [];
    forumMapData.moves.forEach((mv) => {
      if (!forumMapFilter[mv.kind]) return;
      cand.push({ mv, rt: forumMapRoute(bg, pts, mv.from.name, mv.to.name), key: `${mv.kind}|${mv.from.name}>${mv.to.name}|${mv.start}` });
    });
    if (forumMapSel && forumMapSel.kind === "move" && !cand.some((c) => c.key === forumMapSel.k)) forumMapSel = null;

    // voies parallèles : deux déplacements qui partagent un tronçon ne se superposent plus
    const laneOf = new Map(), assigned = [];
    cand.filter((c) => c.rt).sort((u, v) => (u.key < v.key ? -1 : 1)).forEach((c) => {
      const edges = c.rt.edges.map((e) => e.ei);
      const used = new Set();
      assigned.forEach((o) => { if (o.edges.some((e) => edges.includes(e))) used.add(o.lane); });
      const lane = [0, 1, -1, 2, -2, 3, -3, 4, -4].find((l) => !used.has(l));
      laneOf.set(c.key, lane === undefined ? 0 : lane);
      assigned.push({ edges, lane: lane === undefined ? 0 : lane });
    });

    const isHl = (mv, key) => !forumMapSel ? false
      : forumMapSel.kind === "move" ? key === forumMapSel.k
        : (normalizePseudo(mv.from.name) === forumMapSel.k || normalizePseudo(mv.to.name) === forumMapSel.k);

    const drawn = [];
    cand.forEach((c) => {
      const mv = c.mv;
      const rt = c.rt
        ? forumMapLaneRoute(bg, c.rt, (laneOf.get(c.key) || 0) * 3.4)
        : forumMapMakeRoute([{ x: px(mv.from.x), y: py(mv.from.y) }, { x: px(mv.to.x), y: py(mv.to.y) }], true, []);
      const frac = Math.max(0, Math.min(1, (now - mv.start) / Math.max(1, mv.end - mv.start)));
      const rgb = mv.kind === "attack" ? "185,28,28" : "29,78,216";
      const n = antCount(mv.size, 2);
      const g = Math.min(0.08, 11 / Math.max(rt.total, 1));
      const ext = 1 + (n - 1) * g;
      const seed = ((Number(mv.start) || 0) % 997) / 997 * 6.283;
      const ants = [];
      for (let j = 0; j < n; j++) {
        const fj = frac * ext - j * g;
        if (fj <= 0 || fj >= 1) continue;
        // petites pauses, dépassements et écarts : la file n'est pas parfaitement alignée
        const cyc = (now / 1000 + seed * 3 + j * 4.7) % 11;
        const bump = j > 0 && cyc < 1.2 ? Math.sin(cyc / 1.2 * Math.PI) : 0;
        let d = forumMapLenAtFrac(rt, fj) + Math.sin(now / 1300 + seed + j * 2.1) * (j ? 3.5 : 0.4) - 7 * bump;
        d = Math.max(0, Math.min(rt.total, d));
        const ang = forumMapHeadingAtLen(rt, d);
        const p = forumMapPointAtLen(rt, d);
        const lat = Math.sin(now / 900 + seed * 1.7 + j * 3.3) * (j ? 2 : 0.8);
        // entrée / sortie de la colonie : la fourmi émerge ou s'enfonce dans la fourmilière
        const sc = Math.max(0.2, Math.min(1, d / 14, (rt.total - d) / 14));
        ants.push({ j, d, x: p.x + Math.cos(ang + Math.PI / 2) * lat, y: p.y + Math.sin(ang + Math.PI / 2) * lat, ang, sc, bump });
      }
      const tail = ants.length ? ants.reduce((m, q) => (q.d < m.d ? q : m)) : null;
      const head = ants.length ? ants.reduce((m, q) => (q.d > m.d ? q : m)) : null;
      const upto = tail ? tail.d : (frac >= 0.5 ? rt.total : 0);
      const leadLen = forumMapLenAtFrac(rt, Math.min(1, frac * ext));
      const hl = isHl(mv, c.key);
      const mine = normalizePseudo(mv.from.name) === meKey || normalizePseudo(mv.to.name) === meKey;
      drawn.push({ mv, key: c.key, rt, frac, rgb, ants, tail, head, upto, leadLen, hl, dim: !!forumMapSel && !hl, mine });
      forumMapHit.moves.push({ key: c.key, pts: rt.pts, label: `${mv.from.name} → ${mv.to.name}` });
    });

    // mémoire des pistes : une piste continue de s'estomper un moment après l'arrivée
    const activeKeys = new Set();
    drawn.forEach((dm) => {
      activeKeys.add(dm.key);
      forumMapTrails.set(dm.key, { rt: dm.rt, rgb: dm.rgb, kind: dm.mv.kind, seen: now });
    });
    const ghosts = [];
    Array.from(forumMapTrails.entries()).forEach(([k, e]) => {
      if (activeKeys.has(k)) return;
      const age = now - e.seen;
      if (age > 45000 || !forumMapFilter[e.kind] || e.rt.straight) { forumMapTrails.delete(k); return; }
      if (!forumMapSel) ghosts.push({ rt: e.rt, rgb: e.rgb, fade: 1 - age / 45000 });
    });

    // trafic : sert à renforcer les pistes sur les tronçons fréquentés et à compter les déplacements simultanés
    const tr = new Map(), ta = new Map();
    drawn.forEach(({ rt }) => rt.edges.forEach((e) => {
      tr.set(e.ei, (tr.get(e.ei) || 0) + 1); ta.set(e.ei, (ta.get(e.ei) || 0) + 1);
    }));
    ghosts.forEach(({ rt, fade }) => rt.edges.forEach((e) => tr.set(e.ei, (tr.get(e.ei) || 0) + fade * 0.8)));
    if (!forumMapSel) {
      ta.forEach((t, ei) => {
        const e = bg.paths[ei];
        if (e && t >= 3) { const m = e.samples[30]; labels.push({ x: m.x, y: m.y - 12, text: "×" + t, rgb: "217,119,6" }); }
      });
    }

    // pistes de phéromones + traces de pas (plus discrètes quand il y a beaucoup de déplacements)
    const kN = Math.max(0.3, Math.min(1, 1.15 - 0.1 * drawn.length));
    ghosts.forEach((gh) => forumMapDrawTrail(ctx, gh.rt, gh.rt.total, gh.rgb, gh.fade, tr, kN));
    drawn.forEach((dm) => { if (!dm.dim) forumMapDrawTrail(ctx, dm.rt, dm.upto, dm.rgb, 1, tr, forumMapSel ? 1 : kN); });

    // un seul trait fin par déplacement : fait = plein, reste = pointillés ; chevrons seulement sur les mis en avant
    drawn.forEach(({ rt, rgb, leadLen, hl, dim, mine }) => {
      if (rt.straight || rt.total <= 0) return;
      const focus = !dim && (hl || (mine && !forumMapSel));
      ctx.save(); ctx.lineCap = "round"; ctx.lineJoin = "round";
      if (dim) ctx.globalAlpha = 0.22;
      const w = focus ? 2.8 : 2;
      ctx.strokeStyle = `rgba(${rgb},.88)`; ctx.lineWidth = w; forumMapStrokeRoute(ctx, rt, 0, leadLen);
      ctx.setLineDash([4, 6]); ctx.lineDashOffset = -(now / 45);
      ctx.strokeStyle = `rgba(${rgb},.7)`; ctx.lineWidth = w * 0.75; forumMapStrokeRoute(ctx, rt, leadLen, rt.total);
      ctx.setLineDash([]); ctx.lineDashOffset = 0;
      const rem = rt.total - leadLen;
      if (focus && rem > 24) {
        const step = Math.max(16, rem / 40);
        const off = (now / 50) % step;
        ctx.strokeStyle = `rgba(${rgb},.9)`; ctx.lineWidth = 1.5;
        for (let sd = leadLen + 12 + off; sd < rt.total - 8; sd += step) {
          const q = forumMapPointAtLen(rt, sd), a = forumMapHeadingAtLen(rt, sd);
          ctx.save(); ctx.translate(q.x, q.y); ctx.rotate(a);
          ctx.beginPath(); ctx.moveTo(-2.4, -2.6); ctx.lineTo(1.4, 0); ctx.lineTo(-2.4, 2.6); ctx.stroke();
          ctx.restore();
        }
      }
      ctx.restore();
    });

    // poussière + file de fourmis (3 au maximum par déplacement)
    drawn.forEach(({ mv, rt, rgb, ants, tail, head, hl, dim, mine }) => {
      if (!ants.length) return;
      ctx.save();
      if (dim) ctx.globalAlpha = 0.3;
      if (!dim) {
        for (let k = 0; k < 12; k++) {
          const dd = tail.d - 4 - k * 5.5;
          if (dd < 0) break;
          const q = forumMapPointAtLen(rt, dd), a = forumMapHeadingAtLen(rt, dd) + Math.PI / 2;
          const jit = Math.sin(now / 260 + k * 1.7 + (Number(mv.start) || 0) % 7) * 1.7;
          const al = 0.4 * (1 - k / 12);
          ctx.fillStyle = `rgba(222,198,148,${al.toFixed(3)})`;
          ctx.beginPath(); ctx.arc(q.x + Math.cos(a) * jit, q.y + Math.sin(a) * jit - k * 0.25, 1.5 + k * 0.5, 0, Math.PI * 2); ctx.fill();
        }
      }
      const col = mv.kind === "attack" ? "#7f1d1d" : "#1c1712";
      ants.slice().sort((u, v) => v.j - u.j).forEach((an) => {
        const phase = an.bump > 0.6 ? an.j * 0.9 + 0.5 : now / 70 + an.j * 0.9; // pause : les pattes s'arrêtent
        forumMapDrawAnt(ctx, an.x, an.y, an.ang, phase, col, mv.kind === "convoy" ? mv.carry : "", an.sc);
      });
      ctx.restore();
      // compte à rebours : seulement pour mes déplacements ou celui qu'on touche
      if (!dim && (hl || (mine && !forumMapSel))) {
        labels.push({ x: head.x, y: head.y - 15, text: (hl ? `${mv.from.name} → ${mv.to.name} · ` : "") + "⏱ " + forumMapFmtRemaining((mv.end - now) / 1000), rgb });
      }
    });

    // colonies mises en avant par la sélection
    const selNames = new Set();
    if (forumMapSel) {
      if (forumMapSel.kind === "colony") selNames.add(forumMapSel.k);
      else {
        const dm = drawn.find((d) => d.key === forumMapSel.k);
        if (dm) { selNames.add(normalizePseudo(dm.mv.from.name)); selNames.add(normalizePseudo(dm.mv.to.name)); }
      }
    }

    const me = normalizePseudo(getDevUser());
    pts.forEach((p) => {
      const X = px(p.x), Y = py(p.y);
      if (normalizePseudo(p.name) === me) {
        ctx.fillStyle = "rgba(250,204,21,.45)"; ctx.strokeStyle = "#ca8a04"; ctx.lineWidth = 2.5;
        ctx.beginPath(); ctx.arc(X, Y, 14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      if (p.enemy) {
        // ennemi : cercle rouge pulsant + drapeau, plus fort quand une attaque est en route vers lui
        const k = normalizePseudo(p.name);
        const targeted = forumMapData.moves.some((m) => m.kind === "attack" && normalizePseudo(m.to.name) === k);
        const pu = (now % (targeted ? 1100 : 2400)) / (targeted ? 1100 : 2400);
        ctx.fillStyle = "rgba(220,38,38,.28)"; ctx.strokeStyle = "#991b1b"; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(X, Y, 14, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.strokeStyle = `rgba(220,38,38,${((targeted ? 0.85 : 0.45) * (1 - pu)).toFixed(3)})`; ctx.lineWidth = targeted ? 2.6 : 1.6;
        ctx.beginPath(); ctx.arc(X, Y, 14 + pu * (targeted ? 16 : 10), 0, Math.PI * 2); ctx.stroke();
        ctx.font = "18px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
        ctx.fillStyle = "#000";
        ctx.fillText(FORUM_MAP_ICONS.enemy, X, Y);
        forumMapHit.colonies.push({ name: p.name, k, x: X, y: Y });
        if (selNames.has(k)) {
          ctx.strokeStyle = "#fde047"; ctx.lineWidth = 2.6;
          ctx.beginPath(); ctx.arc(X, Y, 18 + Math.sin(now / 300) * 1.5, 0, Math.PI * 2); ctx.stroke();
        }
        ctx.font = "bold 11px sans-serif";
        const lx = Math.max(34, Math.min(W - 34, X)), ly = Y + 20;
        ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.9)";
        ctx.strokeText("🎯 " + p.name, lx, ly);
        ctx.fillStyle = "#991b1b"; ctx.fillText("🎯 " + p.name, lx, ly);
        return;
      }
      ctx.font = "20px sans-serif"; ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillStyle = "#000";
      ctx.fillText(FORUM_MAP_ICONS.colony, X, Y);
      let sd = 0;
      for (let i = 0; i < p.name.length; i++) sd = (sd * 31 + p.name.charCodeAt(i)) % 997;
      for (let k = 0; k < 4; k++) {
        const ph = (now / 2600 + k / 4 + sd / 997) % 1;
        ctx.fillStyle = `rgba(235,235,235,${(0.38 * (1 - ph)).toFixed(3)})`;
        ctx.beginPath(); ctx.arc(X + 4 + ph * 9 + Math.sin(ph * 7 + sd) * 2.5, Y - 7 - ph * 24, 1.6 + ph * 4.2, 0, Math.PI * 2); ctx.fill();
      }
      forumMapHit.colonies.push({ name: p.name, k: normalizePseudo(p.name), x: X, y: Y });
      if (selNames.has(normalizePseudo(p.name))) {
        ctx.strokeStyle = "#fde047"; ctx.lineWidth = 2.6;
        ctx.beginPath(); ctx.arc(X, Y, 17 + Math.sin(now / 300) * 1.5, 0, Math.PI * 2); ctx.stroke();
        ctx.strokeStyle = "rgba(120,80,0,.6)"; ctx.lineWidth = 1;
        ctx.beginPath(); ctx.arc(X, Y, 19.5 + Math.sin(now / 300) * 1.5, 0, Math.PI * 2); ctx.stroke();
      }
      const pres = presenceInfo(p.name);
      if (pres && pres.online) {
        const pu = (now % 1600) / 1600;
        ctx.strokeStyle = `rgba(34,197,94,${(0.7 * (1 - pu)).toFixed(3)})`; ctx.lineWidth = 2;
        ctx.beginPath(); ctx.arc(X + 11, Y - 11, 3.4 + pu * 7, 0, Math.PI * 2); ctx.stroke();
        ctx.fillStyle = "#22c55e"; ctx.strokeStyle = "#fff"; ctx.lineWidth = 1.5;
        ctx.beginPath(); ctx.arc(X + 11, Y - 11, 3.4, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      }
      ctx.font = "bold 11px sans-serif";
      const lx = Math.max(34, Math.min(W - 34, X)), ly = Y + 19;
      ctx.lineJoin = "round"; ctx.lineWidth = 3; ctx.strokeStyle = "rgba(255,255,255,.85)";
      ctx.strokeText(p.name, lx, ly);
      ctx.fillStyle = "#1f2a14"; ctx.fillText(p.name, lx, ly);
    });

    labels.forEach((l) => forumMapPill(ctx, Math.max(46, Math.min(W - 46, l.x)), l.y, l.text, l.rgb));

    // nuages translucides par-dessus (plus discrets la nuit), puis le cadre parchemin
    ctx.fillStyle = `rgba(255,255,255,${(0.08 + 0.2 * dl.light).toFixed(3)})`;
    forumMapClouds.forEach((c) => { forumMapCloudPath(ctx, c, W, H, 0, 0); ctx.fill(); });
    ctx.drawImage(bg.frame, 0, 0, W, H);
  }

  let forumMapPlaceTries = 0;

  function setupForumMap() {
    if (!IS_FORUM || !document.body) return;
    if (document.getElementById("fmz-forum-map")) return;
    let open = true;
    try { open = localStorage.getItem(FORUM_MAP_OPEN_KEY) !== "0"; } catch (e) {}

    const box = document.createElement("div");
    box.id = "fmz-forum-map";
    box.style.cssText = "box-sizing:border-box;max-width:calc(100vw - 16px);margin:10px 8px;border:3px solid #5b3a1e;border-radius:14px;background:#f3e9c6;color:#3b2a14;font:12px sans-serif;overflow:hidden;box-shadow:0 0 0 2px #d9b36a,0 4px 12px rgba(0,0,0,.35)";
    box.innerHTML = `
      <div id="fmz-forum-map-head" style="display:flex;justify-content:space-between;align-items:center;padding:9px 12px;background:linear-gradient(#7a5230,#5b3a1e);color:#fdf3d0;cursor:pointer;font-weight:700;letter-spacing:.3px">
        <span>🗺️ Carte de l'alliance — temps réel</span><span id="fmz-forum-map-arrow" style="padding:3px 10px;border:1px solid #d9b36a;border-radius:8px;background:rgba(0,0,0,.25);font-size:12px;white-space:nowrap">${open ? "Réduire ▴" : "Agrandir ▾"}</span>
      </div>
      <div id="fmz-forum-map-body" style="display:${open ? "block" : "none"}">
        <div style="padding:6px 6px 0"><canvas id="fmz-forum-map-canvas" style="width:100%;height:min(80vh,640px);min-height:440px;display:block;border-radius:8px;border:2px solid #5b3a1e;box-shadow:inset 0 0 0 2px #d9b36a,inset 0 0 14px rgba(0,0,0,.35);box-sizing:border-box"></canvas></div>
        <div id="fmz-forum-map-legend" style="padding:8px 12px 10px;display:flex;gap:6px 10px;flex-wrap:wrap;align-items:center"></div>
      </div>`;

    // Placement : EN DESSOUS du cadre du forum (liste des sujets / messages + formulaire de réponse)
    const own = (e) => e.closest && e.closest("#fmz-forum-map, #fmz-gb-root, #fmz-gb-left-dock, #fmz-gb-auth, #fmz-gb-guide");
    const cands = Array.from(document.querySelectorAll("textarea, a, button, input, span, td, div"))
      .filter((e) => !own(e) && (e.tagName === "TEXTAREA" || (e.children.length === 0 && /^\s*(?:nouveau sujet|r[ée]pondre|g[ée]n[ée]ral|convois|floods|chasse en cours)\s*$/i.test(e.textContent || e.value || ""))));
    if (!cands.length && ++forumMapPlaceTries < 6) return; // forum pas encore chargé : on réessaie au prochain tick
    const first = cands[0] || null;
    const last = cands.reduce((x, y) => (!x || (x.compareDocumentPosition(y) & Node.DOCUMENT_POSITION_FOLLOWING) ? y : x), null);
    let host = null;
    if (first && last && first !== last) {
      // bloc du bas (menu des catégories / formulaire) : le plus grand ancêtre de « last » qui ne contient pas « first »
      host = last;
      while (host.parentElement && !host.parentElement.contains(first)) host = host.parentElement;
    } else if (last) {
      host = last.closest("form") || last.closest("table") || last.parentElement;
    }
    if (host && host.parentNode) host.parentNode.insertBefore(box, host.nextSibling);
    else document.body.appendChild(box);

    const body = box.querySelector("#fmz-forum-map-body");
    const canvas = box.querySelector("#fmz-forum-map-canvas");
    canvas.style.cursor = "pointer";
    canvas.addEventListener("click", (ev) => {
      const r = canvas.getBoundingClientRect();
      const x = ev.clientX - r.left, y = ev.clientY - r.top;
      let best = null, bd = 22;
      forumMapHit.colonies.forEach((c) => {
        const d = Math.hypot(c.x - x, c.y - y);
        if (d < bd) { bd = d; best = { kind: "colony", k: c.k, label: c.name }; }
      });
      if (!best) {
        bd = 11;
        forumMapHit.moves.forEach((m) => {
          for (let i = 1; i < m.pts.length; i++) {
            const a = m.pts[i - 1], b = m.pts[i];
            const vx = b.x - a.x, vy = b.y - a.y, l2 = vx * vx + vy * vy;
            const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / l2)) : 0;
            const d = Math.hypot(a.x + vx * t - x, a.y + vy * t - y);
            if (d < bd) { bd = d; best = { kind: "move", k: m.key, label: m.label }; }
          }
        });
      }
      forumMapSel = best && forumMapSel && forumMapSel.kind === best.kind && forumMapSel.k === best.k ? null : best;
      tick();
    });
    const legend = box.querySelector("#fmz-forum-map-legend");
    let legendSig = "";
    const updateLegend = () => {
      const mv = forumMapData.moves, pl = forumMapData.players;
      const nA = mv.filter((m) => m.kind === "attack").length, nC = mv.filter((m) => m.kind === "convoy").length;
      const me = normalizePseudo(getDevUser());
      const hasMe = pl.some((p) => normalizePseudo(p.name) === me);
      const nOn = pl.filter((p) => !p.enemy && (() => { const pr = presenceInfo(p.name); return pr && pr.online; })()).length;
      const nEn = pl.filter((p) => p.enemy).length;
      const sig = [pl.length, nEn, nA, nC, forumMapData.unlocated, hasMe ? 1 : 0, nOn, forumMapFilter.attack ? 1 : 0, forumMapFilter.convoy ? 1 : 0, forumMapSel ? forumMapSel.kind + forumMapSel.k : ""].join("|");
      if (sig === legendSig) return;
      legendSig = sig;
      const chip = (kind, icon, label, n) => {
        const on = forumMapFilter[kind];
        return `<span data-kind="${kind}" title="Afficher / masquer" style="cursor:pointer;user-select:none;padding:2px 9px;border-radius:11px;border:1px solid #7a5230;background:${on ? "#fdf3d0" : "transparent"};opacity:${on ? 1 : 0.45};${on ? "" : "text-decoration:line-through"}">${icon} ${label} (${n})</span>`;
      };
      legend.innerHTML = `<span>⛰️ colonies (${pl.length - nEn})</span>`
        + (nEn ? `<span style="color:#991b1b;font-weight:700">🏴 ennemis (${nEn})</span>` : "")
        + (nOn ? `<span>🟢 en ligne (${nOn})</span>` : "")
        + chip("attack", "🐜", "attaques", nA) + chip("convoy", "🪵", "convois", nC)
        + (hasMe ? "<span>🟡 moi</span>" : "")
        + (forumMapSel ? `<span style="color:#7a5230">🔎 ${esc(forumMapSel.label)} · toucher le vide pour tout réafficher</span>` : "")
        + (forumMapData.unlocated ? `<span style="color:#9a3412">⚠️ ${forumMapData.unlocated} sans coordonnées</span>` : "");
    };
    legend.addEventListener("click", (ev) => {
      const t = ev.target.closest && ev.target.closest("[data-kind]");
      if (!t) return;
      const k = t.getAttribute("data-kind");
      forumMapFilter[k] = !forumMapFilter[k];
      try { localStorage.setItem(FORUM_MAP_FILTER_KEY, JSON.stringify(forumMapFilter)); } catch (e) {}
      legendSig = "";
      updateLegend();
    });
    const tick = () => {
      if (document.hidden || body.style.display === "none") return;
      if (Date.now() - forumMapData.at > 2000) forumMapCollect();
      updateLegend();
      forumMapDraw(canvas);
    };
    // Animation fluide : requestAnimationFrame, UNIQUEMENT quand la carte est dépliée (réduite = aucun calcul,
    // aucun redessin, aucune mise à jour du DOM : plus de ralentissement en écrivant dans le forum)
    const stopLoop = () => { if (forumMapTimer) { cancelAnimationFrame(forumMapTimer); forumMapTimer = null; } };
    const startLoop = () => {
      stopLoop();
      const loop = () => { tick(); forumMapTimer = requestAnimationFrame(loop); };
      forumMapTimer = requestAnimationFrame(loop);
    };
    box.querySelector("#fmz-forum-map-head").addEventListener("click", () => {
      const nowOpen = body.style.display === "none";
      body.style.display = nowOpen ? "block" : "none";
      box.querySelector("#fmz-forum-map-arrow").textContent = nowOpen ? "Réduire ▴" : "Agrandir ▾";
      try { localStorage.setItem(FORUM_MAP_OPEN_KEY, nowOpen ? "1" : "0"); } catch (e) {}
      if (nowOpen) { forumMapCollect(); tick(); startLoop(); }
      else stopLoop();
    });
    if (open) { forumMapCollect(); tick(); startLoop(); }
  }

  let commerceCalibBound = false;

  // ===== Page Construction / Laboratoire : petite flèche « 5 prochains niveaux et leur prix » =====
  // Chaque niveau coûte 2 × le précédent (coût du niveau n = c1 × 2^(n−1)), sauf la Champignonnière (table ci-dessous).
  // Le jeu affiche le prix du niveau suivant celui déjà atteint ou en construction : niveau T+1, T étant le niveau visé.
  const BLD_PREV_COUNT = 5;
  const BLD_RES_LABEL = { ouv: "👷 Ouvrières", nou: "🍎 Nourriture", mat: "🪵 Matériaux" };
  const BLD_RES_ORDER = ["ouv", "nou", "mat"];
  // Coût du niveau 1 de chaque élément dont la base est connue (table Toolzzz, recoupée avec les prix affichés en jeu)
  const BLD_COST_BASE = {
    "Entrepôt de Matériaux": { mat: 600 },
    "Entrepôt de Nourriture": { mat: 600 },
    "Couveuse": { mat: 600 },
    "Solarium": { mat: 2000 },
    "Laboratoire": { mat: 1400 },
    "Salle d'analyse": { mat: 1400 },
    "Salle de combat": { mat: 300 },
    "Caserne": { mat: 800 },
    "Dôme": { mat: 3500 },
    "Loge Impériale": { mat: 5000 },
    "Technique de ponte": { nou: 120, mat: 120 },
    "Architecture": { nou: 100, mat: 200 },
    "Armes": { ouv: 80, nou: 300, mat: 200 },
    "Bouclier Thoracique": { ouv: 80, nou: 200, mat: 300 },
    "Communication avec les animaux": { ouv: 80, nou: 200, mat: 500 },
    "Vitesse de chasse": { ouv: 50, nou: 4000, mat: 2500 }
  };
  // Base inconnue : on part du prix lu sur la page (ressources dans l'ordre affiché par le jeu) et on double à chaque niveau
  const BLD_COST_ANCHOR_RES = {
    "Etable à cochenilles": ["mat"],
    "Etable à pucerons": ["mat"],
    "Vitesse d'attaque": ["nou", "mat"],
    "Génétique": ["ouv", "nou", "mat"],
    "Acide": ["ouv", "nou", "mat"],
    "Poison": ["ouv", "nou", "mat"]
  };
  const BLD_APPROX = ["Vitesse de chasse"];
  // Champignonnière : matériaux pour passer du niveau n−1 au niveau n (index = n, niveaux 1 à 50)
  const BLD_CHAMPI_COST = [0, 90, 167, 308, 570, 1054, 1950, 3608, 6675, 12349, 22845, 42263, 78186, 144645, 267593,
    495047, 915838, 1694299, 3134454, 5798740, 10727669, 19846187, 36715446, 67923575, 125658613, 232468435,
    430066604, 795623217, 1471902952, 2723020461, 5037587853, 9319537529, 17241144428, 31896117192, 59007816806,
    109164461090, 201954253017, 373615368082, 691188430952, 1278698597261, 2365592404933, 4376345949127,
    8096240005884, 14978044010886, 27709381420139, 51262355627257, 94835357910425, 175445412134287,
    324574012448431, 600461923029597, 1110854557604754];

  // Coût (par ressource) pour passer au niveau n d'un élément dont la base est connue ; null sinon
  function bldCostAt(name, n) {
    if (!Number.isFinite(n) || n < 1) return null;
    if (name === "Champignonnière") return BLD_CHAMPI_COST[n] ? { mat: BLD_CHAMPI_COST[n] } : null;
    const base = BLD_COST_BASE[name];
    if (!base) return null;
    const out = {};
    Object.keys(base).forEach((r) => { out[r] = base[r] * Math.pow(2, n - 1); });
    return out;
  }

  // Nombres du type coût dans un texte (« 36 715 445 », « 157286400 »), dans l'ordre de lecture
  function bldParseCostNumbers(text) {
    const out = [];
    const re = /\d{1,3}(?:[\s\u00a0\u202f]\d{3})+|\d{3,}/g;
    let m;
    while ((m = re.exec(String(text || "")))) {
      const v = parseInt(m[0].replace(/[\s\u00a0\u202f]/g, ""), 10);
      if (Number.isFinite(v)) out.push(v);
    }
    return out;
  }

  // Détermine comment calculer les prix d'un élément : { res, at(n), approx, note } ou { error }
  // T = niveau visé (atteint ou en construction) ; nums = nombres lus dans le bloc de l'élément sur la page
  function bldResolveCosts(name, T, nums) {
    const next = T + 1;
    const big = (nums || []).filter((v) => v >= 100);
    const first = bldCostAt(name, next);
    if (first) {
      const res = BLD_RES_ORDER.filter((r) => first[r] != null);
      const matches = res.every((r) => big.some((v) => Math.abs(v - first[r]) <= Math.max(2, first[r] * 0.001)));
      if (matches || !big.length) {
        return { res, at: (n) => bldCostAt(name, n), approx: BLD_APPROX.includes(name), note: "" };
      }
      if (big.length >= res.length) {
        const vals = big.slice(-res.length);
        const anchor = {};
        res.forEach((r, i) => { anchor[r] = vals[i]; });
        return {
          res,
          at: (n) => { const o = {}; res.forEach((r) => { o[r] = anchor[r] * Math.pow(2, n - next); }); return o; },
          approx: true,
          note: "Le prix lu sur la page ne correspond pas à la table : estimation à partir du prix affiché."
        };
      }
      return { res, at: (n) => bldCostAt(name, n), approx: true, note: "Prix non vérifié avec la page." };
    }
    const aRes = BLD_COST_ANCHOR_RES[name];
    if (!aRes) return { error: "Prix non disponible pour cet élément." };
    if (big.length < aRes.length) return { error: "Prix non lisible sur la page (élément bloqué ?)." };
    const vals = big.slice(-aRes.length);
    const anchor = {};
    aRes.forEach((r, i) => { anchor[r] = vals[i]; });
    return {
      res: aRes,
      at: (n) => { const o = {}; aRes.forEach((r) => { o[r] = anchor[r] * Math.pow(2, n - next); }); return o; },
      approx: true,
      note: aRes.length > 1
        ? "Estimation : prix du jeu doublé à chaque niveau (ressources dans l'ordre affiché par la page)."
        : "Estimation : prix du jeu doublé à chaque niveau."
    };
  }

  function bldFmtNum(v) {
    if (!Number.isFinite(v)) return "?";
    if (v >= 1e15) return v.toExponential(2).replace(".", ",").replace("e+", " e");
    return formatNumber(Math.round(v));
  }

  function bldBuildPanelHtml(name, L, tgtLevel, nums) {
    const T = tgtLevel != null ? tgtLevel : L;
    const r = bldResolveCosts(name, T, nums);
    const title = "";
    if (r.error) return `${title}<div class="fmz-bld-note">${esc(r.error)}</div>`;
    const first = T + 1;
    const rows = [];
    for (let n = first; n < first + BLD_PREV_COUNT; n++) {
      const c = r.at(n);
      if (!c) break;
      rows.push({ n, c });
    }
    if (!rows.length) return `${title}<div class="fmz-bld-note">Niveau maximum connu atteint.</div>`;
    let h = title;
    h += `<div class="fmz-bld-scroll"><table class="fmz-bld-t"><thead><tr><th>Niv.</th>${r.res.map((k) => `<th>${BLD_RES_LABEL[k]}</th>`).join("")}</tr></thead><tbody>`;
    rows.forEach((x) => {
      h += `<tr><td>${x.n}</td>${r.res.map((k) => `<td>${r.approx ? "≈ " : ""}${bldFmtNum(x.c[k])}</td>`).join("")}</tr>`;
    });
    h += `</tbody></table></div>`;
    h += `<div class="fmz-bld-note">${tgtLevel != null ? `En construction : niveau ${L} → ${tgtLevel}. ` : ""}Le jeu affiche le prix du niveau ${first}.${r.note ? " " + esc(r.note) : ""}</div>`;
    return h;
  }

  function ensureBldPrevStyles() {
    if (document.getElementById("fmz-bld-style")) return;
    const st = document.createElement("style");
    st.id = "fmz-bld-style";
    st.textContent = `
      div.fmz-bld-prev { display: block; margin: 6px 0 2px; padding: 3px 6px; border: 1px solid rgba(120,85,30,.35); border-radius: 6px; background: rgba(255,255,255,.35); color: #3b2a10; font: 400 11px/1.4 Arial, sans-serif; font-style: normal; text-align: left; clear: both; }
      div.fmz-bld-prev .fmz-bld-hdr { display: flex; justify-content: space-between; gap: 6px; cursor: pointer; font-weight: 700; }
      div.fmz-bld-prev .fmz-bld-scroll { overflow-x: auto; max-width: 100%; margin-top: 2px; }
      div.fmz-bld-prev table.fmz-bld-t { border-collapse: collapse; width: 100%; background: transparent; }
      div.fmz-bld-prev table.fmz-bld-t th, div.fmz-bld-prev table.fmz-bld-t td { padding: 2px 6px; border: 0; border-bottom: 1px dashed rgba(120,85,30,.3); text-align: right; white-space: nowrap; background: transparent; color: #3b2a10; font: 400 11px/1.4 Arial, sans-serif; }
      div.fmz-bld-prev table.fmz-bld-t th:first-child, div.fmz-bld-prev table.fmz-bld-t td:first-child { text-align: left; }
      div.fmz-bld-prev table.fmz-bld-t th { font-weight: 700; }
      div.fmz-bld-prev table.fmz-bld-t td:first-child { font-weight: 700; }
      div.fmz-bld-prev .fmz-bld-note { margin-top: 3px; font-size: 10px; color: #6b5a3c; }
    `;
    (document.head || document.documentElement).appendChild(st);
  }

  // Texte d'un élément sans l'aperçu que le script y a ajouté
  function bldCleanText(el) {
    const clone = el.cloneNode(true);
    clone.querySelectorAll(".fmz-bld-prev, .fmz-bld-arrow, script, style").forEach((n) => n.remove());
    // Les balises deviennent des espaces : deux cellules voisines ne fusionnent pas leurs nombres
    return String(clone.innerHTML || "")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&#160;/gi, " ")
      .replace(/&gt;/gi, ">")
      .replace(/&lt;/gi, "<")
      .replace(/&amp;/gi, "&")
      .replace(/\s+/g, " ")
      .trim();
  }

  // Encarts « prochains niveaux » : repliés par défaut, un seul réglage pour tous les éléments de la page
  const BLD_PREV_OPEN_KEY = "fmz_bld_prev_open_v1";
  function bldPrevOpen() {
    try { return localStorage.getItem(BLD_PREV_OPEN_KEY) === "1"; } catch (e) { return false; }
  }
  function applyBldPrevOpen(open) {
    document.querySelectorAll(".fmz-bld-prev").forEach((panel) => {
      const body = panel.querySelector(".fmz-bld-body");
      const arrow = panel.querySelector(".fmz-bld-arrowtxt");
      if (!body) return;
      if (open && typeof panel._fmzRender === "function") {
        try { panel._fmzRender(); } catch (e) {}
      }
      body.style.display = open ? "" : "none";
      if (arrow) arrow.textContent = open ? "▾" : "▸";
    });
  }

  let lastBldPrevScan = 0;
  function setupLevelCostPreview() {
    if (!(IS_CONSTRUCTION || IS_LABORATOIRE) || !document.body) return;
    const list = IS_LABORATOIRE ? LAB_NAMES : BUILDING_NAMES;
    const done = document.querySelectorAll("[data-fmz-bld]").length;
    const now = Date.now();
    if (done >= list.length) return;
    if (done > 0 && now - lastBldPrevScan < 1500) return;
    lastBldPrevScan = now;
    ensureBldPrevStyles();
    const folds = list.map((n) => [foldName(n), n]);
    const cands = document.querySelectorAll("a, b, i, em, strong, span, font, u, h1, h2, h3, h4, h5, p, td, th, li, div");
    const found = [];
    cands.forEach((el) => {
      if (el.closest("#fmz-gb-root, #fmz-gb-left-dock, #fmz-prod-box, .fmz-bld-prev") || el.hasAttribute("data-fmz-bld")) return;
      if (el.childElementCount > 3 || !el.getClientRects().length) return;
      const raw = el.textContent || "";
      if (raw.length > 90) return;
      const t = foldName(raw);
      const hit = folds.find(([f]) => t === f || t.startsWith(f + " niveau"));
      if (hit) found.push({ el, name: hit[1] });
    });
    // On garde l'élément le plus profond pour chaque nom (le lien ou le span qui porte le nom)
    const kept = found.filter((x) => !found.some((y) => y !== x && y.name === x.name && x.el.contains(y.el)));
    const seen = new Set();
    kept.forEach(({ el, name }) => {
      if (seen.has(name) || document.querySelector(`[data-fmz-bld="${name.replace(/"/g, "")}"]`)) return;
      // Bloc de l'élément : le plus grand ancêtre qui contient « Nom … niveau N » sans toucher à un autre nom
      const nameTxt = String(el.textContent || "").replace(/\s+/g, " ").trim().replace(/\s+niveau.*$/i, "");
      const levelRe = new RegExp(nameTxt.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "[^0-9]{0,40}?niveau\\s*(\\d+)(?:\\s*(?:->|→|➔|➜)\\s*(\\d+))?", "i");
      let container = null;
      let cur = el;
      for (let i = 0; i < 8 && cur && cur.parentElement; i++) {
        cur = cur.parentElement;
        if (cur === document.body || found.some((y) => y.name !== name && cur.contains(y.el))) break;
        if (levelRe.test(bldCleanText(cur))) container = cur;
      }
      if (!container) return;
      const m = bldCleanText(container).match(levelRe);
      seen.add(name);
      el.setAttribute("data-fmz-bld", name);
      const panel = document.createElement("div");
      panel.className = "fmz-bld-prev";
      const host = el.closest("td") || container;
      panel.innerHTML =
        `<div class="fmz-bld-hdr" title="Replier / déplier"><span>📈 5 prochains niveaux et leur prix</span><span class="fmz-bld-arrowtxt"></span></div>` +
        `<div class="fmz-bld-body"></div>`;
      const body = panel.querySelector(".fmz-bld-body");
      const renderPanel = () => {
        // Niveau et prix relus à l'affichage : la page peut avoir changé depuis l'injection
        const txt = bldCleanText(container);
        const lm = txt.match(levelRe) || m;
        const L = parseInt(lm[1], 10);
        const tgt = lm[2] ? parseInt(lm[2], 10) : null;
        body.innerHTML = bldBuildPanelHtml(name, L, tgt, bldParseCostNumbers(txt.replace(/niveau\s+\d+(?:\s*(?:->|→|➔|➜)\s*\d+)?/i, " ")));
      };
      panel._fmzRender = renderPanel;
      panel.querySelector(".fmz-bld-hdr").addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        const open = !bldPrevOpen();
        try { localStorage.setItem(BLD_PREV_OPEN_KEY, open ? "1" : "0"); } catch (e) {}
        applyBldPrevOpen(open);
      });
      host.appendChild(panel);
      applyBldPrevOpen(bldPrevOpen());
    });
  }

  function runPageTick() {
    if (!document.body) return;
    removeLegacyRessourcesPanel();
    cleanAllianceTdcMap();
    if (!selectedPlayerKey) selectedPlayerKey = normalizePseudo(getDevUser());
    refreshTabScrollHints();
    if (guideStep >= 0) positionGuideRing();
    bindGlobalBubbleEvents();

    if (IS_HUNT_PAGE) reconcileHunts();
    if (IS_RESSOURCES) setupProductionShareBox();
    if (IS_ACQUERIR_TERRAIN) {
      updateAcquerirTerrainPreview();
      setupAcquerirTerrainGuard();
    }
    if (IS_ATTACK_PAGE) reconcileArmeeAttacks();
    if (IS_ENNEMIE) setupAllianceAttackLimitBubble();
    if (IS_COMMERCE) {
      calibrateCarryRatio();
      if (!commerceCalibBound) {
        commerceCalibBound = true;
        ["input", "keyup", "change"].forEach((evName) => {
          document.addEventListener(evName, () => setTimeout(calibrateCarryRatio, 250), true);
        });
      }
      consumePendingCommerceFillIfNeeded();
      reconcileCommerceConvoys();
    }
    if (IS_CONSTRUCTION) scrapeConstructionPage();
    if (IS_LABORATOIRE) scrapeLaboratoirePage();
    if (IS_CONSTRUCTION || IS_LABORATOIRE) {
      try { setupLevelCostPreview(); } catch (e) { console.warn("[fmz] aperçu des niveaux", e); }
    }
    if (IS_REINE) scrapeReinePage();
    if (IS_REINE) { try { setupReineInfo(); } catch (e) { console.warn("[fmz] page Reine", e); } }
    try { scanResourcePanel(); } catch (e) {}
    if (IS_FORUM) {
      scanForumMovements();
      try { setupForumMap(); } catch (e) {}
    }
    scrapeAllianceMembersTdc();
    try { importEnemyTdcFromProfile(); } catch (e) {}
    applyMemberRanks();
    try { applyMemberBubbles(); } catch (e) { console.warn("[fmz] bulles membres", e); }
    try { setupMembersOrdersBox(); } catch (e) {}
    try { applyMembersTheme(); } catch (e) { console.warn("[fmz] thème membres", e); }
    try { recordAllianceHistory(); } catch (e) {}
    renderGlobalBubble();
  }

  function boot() {
    if (window.__FMZ_GLOBAL_BUBBLE_BOOTED__) return;
    window.__FMZ_GLOBAL_BUBBLE_BOOTED__ = true;

    const start = () => {
      try {
        if (localStorage.getItem("fmz_purge_v0630") !== "1") {
          localStorage.removeItem(STORAGE_KEYS.allianceTdc);
          localStorage.removeItem(STORAGE_KEYS.allianceStats);
          localStorage.removeItem("fmz_known_members_v1");
          localStorage.setItem("fmz_purge_v0630", "1");
        }
      } catch (e) {}
      loadRosterFromCache();
      applyRosterToScript();
      if (Date.now() - rosterState.fetchedAt > ROSTER_REFRESH_MS) fetchAllianceRoster(false);
      runPageTick();
      checkScriptUpdate(false);
      // Fourmizzz recharge la page à chaque clic : on ne refait pas une synchro complète à chaque fois.
      // Si la dernière synchro date de moins de 3 min, on s'appuie sur les données locales déjà à jour.
      const savedPull = loadPullState();
      const savedAge = Date.now() - savedPull.at;
      if (savedPull.at && savedAge >= 0 && savedAge < 3 * 60 * 1000) {
        lastPullAt = savedPull.at;
        lastSyncUpdatedAt = savedPull.updatedAt;
        renderGlobalBubble();
        let nextDelay = 60000;
        try { nextDelay = computeSyncDelay(); } catch (e) {}
        schedulePull(Math.max(5000, nextDelay - savedAge));
      } else {
        if (savedPull.updatedAt) lastSyncUpdatedAt = savedPull.updatedAt;
        pullFromWorker(!savedPull.updatedAt).finally(() => {
          renderGlobalBubble();
          schedulePull(computeSyncDelay());
        });
      }
      setTimeout(() => {
        try { flushPendingOrderOps(); } catch (e) {}
      }, 3000);
      setTimeout(maybeAutoOpenAuth, 1200);
      setTimeout(() => refreshMembersInBackground(false), 4000);
      setTimeout(() => refreshOwnProfilePagesInBackground(false), 9000);
      setInterval(() => { if (!document.hidden) refreshMembersInBackground(false); }, 2 * 60 * 1000);
      setInterval(() => { if (!document.hidden) refreshOwnProfilePagesInBackground(false); }, 5 * 60 * 1000);
      setTimeout(() => tryStartGuide(0), 3500);

      ["pointerdown", "keydown", "touchstart", "scroll"].forEach((evName) => {
        window.addEventListener(evName, () => {
          const wasIdle = Date.now() - lastUserActivityAt > IDLE_AFTER_MS;
          lastUserActivityAt = Date.now();
          // Retour après une longue inactivité : une seule synchro immédiate si la dernière est ancienne
          if (wasIdle && Date.now() - lastPullAt > 120000) {
            unchangedStreak = 0;
            schedulePull(1500);
          }
        }, { passive: true, capture: true });
      });

      // Un autre onglet vient d'écrire des données partagées : on rafraîchit sans attendre le prochain tick
      let storageTimer = null;
      window.addEventListener("storage", (ev) => {
        // Variables gardées en mémoire par chaque onglet : on les recharge quand un autre onglet les a modifiées
        if (ev && ev.key === STORAGE_KEYS.convoyOrders) {
          try { convoyOrders = readJsonArray(STORAGE_KEYS.convoyOrders); } catch (e) {}
        }
        if (ev && ev.key === ALLIANCE_CFG_KEY) reloadAllianceCfgFromStorage();
        const watched = [STORAGE_KEYS.allianceTdc, STORAGE_KEYS.allianceStats, STORAGE_KEYS.movements, STORAGE_KEYS.hunts,
          STORAGE_KEYS.attacks, STORAGE_KEYS.convoyOrders, ALLIANCE_CFG_KEY];
        if (!ev || !watched.includes(ev.key) || storageTimer) return;
        storageTimer = setTimeout(() => {
          storageTimer = null;
          try { renderGlobalBubble(); } catch (e) {}
          try { runPageTick(); } catch (e) {}
        }, 300);
      });

      setInterval(runPageTick, 1000);
      document.addEventListener("visibilitychange", () => {
        if (document.hidden) {
          schedulePull(computeSyncDelay());
          return;
        }
        // Retour au premier plan : on se remet à jour tout de suite si la dernière synchro est ancienne
        if (Date.now() - lastPullAt > 120000) {
          unchangedStreak = 0;
          schedulePull(500);
        } else {
          schedulePull(computeSyncDelay());
        }
      });
      setInterval(() => {
        if (!document.hidden) checkScriptUpdate(false);
      }, 15 * 60 * 1000);

      if (document.body && typeof MutationObserver === "function") {
        let obsTimer = null;
        const obs = new MutationObserver(() => {
          if (obsTimer) return;
          obsTimer = setTimeout(() => {
            obsTimer = null;
            runPageTick();
          }, 250);
        });
        obs.observe(document.body, { childList: true, subtree: true });
      }
    };

    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", start, { once: true });
    } else {
      start();
    }
  }

  // ===== Onglet « Position » : liste, calcul de trajet et carte de test =====
  const POS_VA_KEY = "fmz_pos_va_v1"; // vitesses d'attaque saisies à la main (sur cet appareil)
  const POS_GRADES = ["C", "P11", "P10", "P9", "P8", "P7", "P6", "P5", "P4", "P3", "P2", "P1", "G5", "G4", "G3", "G2", "G1"];
  const posState = { from: "", to: "", grades: {} };
  function posReadVa() { try { return JSON.parse(localStorage.getItem(POS_VA_KEY) || "{}") || {}; } catch (e) { return {}; } }
  function posPlayers() {
    const auth = readMembersAuth();
    const names = auth && auth.names && auth.names.length ? auth.names.slice() : DEFAULT_PLAYERS.map((p) => p.name);
    getEnemies().forEach((e) => names.push(e.name));
    const manual = posReadVa(), ranks = readRankMap(), seen = new Set(), out = [];
    names.forEach((n) => {
      const key = normalizePseudo(n);
      if (!key || seen.has(key)) return;
      seen.add(key);
      const known = getPlayerAttackSpeed(n);
      const tag = String((ranks[key] && ranks[key].tag) || "").toUpperCase();
      out.push({ key, name: playerDisplayName(n), c: getPlayerCoordinates(n), known, va: known != null ? known : (manual[key] != null ? manual[key] : null),
        grade: posState.grades[key] !== undefined ? posState.grades[key] : (POS_GRADES.includes(tag) ? tag : ""), enemy: !!getEnemyByName(n) });
    });
    return out.sort((a, b) => a.name.localeCompare(b.name, "fr"));
  }
  // Le TDC va de « from » vers « to » : c'est « to » qui attaque, avec sa vitesse d'attaque.
  function posTravel(from, to) { return estimateAttackTravelSeconds(to.name, from.name, to.va || 0); }
  function posHops(list) {
    const placed = list.filter((p) => p.c && POS_GRADES.includes(p.grade));
    const hops = [];
    placed.forEach((p) => {
      for (let i = POS_GRADES.indexOf(p.grade) + 1; i < POS_GRADES.length; i++) {
        const next = placed.filter((q) => q.grade === POS_GRADES[i]);
        if (!next.length) continue; // grade vide : on passe au suivant
        next.sort((a, b) => Math.hypot(a.c.x - p.c.x, a.c.y - p.c.y) - Math.hypot(b.c.x - p.c.x, b.c.y - p.c.y));
        hops.push({ from: p, to: next[0], t: posTravel(p, next[0]) });
        break;
      }
    });
    return hops.sort((a, b) => POS_GRADES.indexOf(a.from.grade) - POS_GRADES.indexOf(b.from.grade));
  }
  function posTripHtml(list) {
    const a = list.find((p) => p.key === posState.from), b = list.find((p) => p.key === posState.to);
    if (!a || !b || a === b) return "Choisissez deux joueurs différents.";
    const t = posTravel(a, b);
    if (!t) return "Position inconnue pour l'un des deux joueurs.";
    return `Distance <b>${t.distance.toFixed(1)}</b> · <b>${formatDuration(t.seconds)}</b><br><small>${esc(b.name)} attaque ${esc(a.name)} avec VA ${b.va != null ? b.va : "inconnue (calculé à 0)"}</small>`;
  }
  function posMapHtml(list) {
    const pts = list.filter((p) => p.c);
    if (!pts.length) return "Aucune position connue.";
    const hops = posHops(list);
    if (posState.follow === undefined) posState.follow = "";
    const hunters = pts.filter((p) => p.grade === "C");
    const path = [];
    for (let k = posState.follow, h; k && (h = hops.find((o) => o.from.key === k)) && path.length < 30; k = h.to.key) path.push(h);
    const shown = posState.follow ? path : [...new Set(hunters.flatMap((h) => posRoute(hops, h.key)))];
    const inPath = new Set();
    path.forEach((o) => inPath.add(o.from.key).add(o.to.key));
    const W = 360, H = 440;
    const xs = pts.map((p) => p.c.x), ys = pts.map((p) => p.c.y);
    const px = (p) => 28 + (p.c.x - Math.min(...xs)) / (Math.max(...xs) - Math.min(...xs) || 1) * (W - 56);
    const py = (p) => 20 + (p.c.y - Math.min(...ys)) / (Math.max(...ys) - Math.min(...ys) || 1) * (H - 40);
    const color = (g) => g === "C" ? "#fb923c" : g[0] === "P" ? "#38bdf8" : g[0] === "G" ? "#facc15" : "#64748b";
    let svg = `<svg viewBox="0 0 ${W} ${H}" style="width:100%;display:block;background:#0b1220;border-radius:10px"><defs><marker id="fmz-pos-arr" viewBox="0 0 10 10" refX="10" refY="5" markerWidth="8" markerHeight="8" markerUnits="userSpaceOnUse" orient="auto"><path d="M0 0L10 5L0 10z" fill="#4ade80"/></marker></defs>`;
    shown.forEach((o) => {
      const x1 = px(o.from), y1 = py(o.from), dx = px(o.to) - x1, dy = py(o.to) - y1, d = Math.hypot(dx, dy) || 1, r = Math.min(9, d / 3) / d;
      svg += `<line x1="${x1 + dx * r}" y1="${y1 + dy * r}" x2="${x1 + dx * (1 - r)}" y2="${y1 + dy * (1 - r)}" stroke="#4ade80" stroke-width="${posState.follow ? 2.5 : 1.5}" opacity="${posState.follow ? 1 : 0.8}" marker-end="url(#fmz-pos-arr)"/>`;
    });
    const boxes = pts.map((p) => [px(p) - 7, py(p) - 7, 14, 14]);
    const free = (b) => b[0] >= 0 && b[0] + b[2] <= W && b[1] >= 0 && b[1] + b[3] <= H && !boxes.some((q) => b[0] < q[0] + q[2] && q[0] < b[0] + b[2] && b[1] < q[1] + q[3] && q[1] < b[1] + b[3]);
    let labels = "";
    pts.slice().sort((a, b) => inPath.has(b.key) - inPath.has(a.key)).forEach((p) => {
      const x = px(p), y = py(p), on = !posState.follow || inPath.has(p.key);
      svg += `<circle cx="${x}" cy="${y}" r="${on ? 6 : 4}" fill="${color(p.grade)}" opacity="${on ? 1 : 0.35}" data-pos-follow="${esc(p.key)}"/>`;
      if (!on) return; // les autres joueurs restent en points discrets
      const t = p.name.length > 11 ? p.name.slice(0, 10) + "…" : p.name, w = t.length * 6;
      const spots = [[x - w / 2, y - 20], [x - w / 2, y + 8], [x + 9, y - 6], [x - w - 9, y - 6], [x - w / 2, y - 33], [x - w / 2, y + 21]];
      const at = spots.find((c) => free([c[0], c[1], w, 12])) || spots[0];
      boxes.push([at[0], at[1], w, 12]);
      labels += `<text x="${at[0] + w / 2}" y="${at[1] + 10}" font-size="11" fill="#fff" stroke="#0b1220" stroke-width="3" paint-order="stroke" text-anchor="middle">${esc(t)}</text>`;
    });
    if (posState.follow) path.forEach((o, i) => {
      const x = (px(o.from) + px(o.to)) / 2, y = (py(o.from) + py(o.to)) / 2;
      svg += `<circle cx="${x}" cy="${y}" r="8" fill="#166534"/><text x="${x}" y="${y + 4}" font-size="10" fill="#fff" text-anchor="middle">${i + 1}</text>`;
    });
    const total = path.reduce((t, o) => t + (o.t ? o.t.seconds : 0), 0);
    const pick = `<span class="fmz-gb-lbl">Suivre le TDC de</span><select class="fmz-gb-inp" data-pos-trip="follow"><option value="">Tous les chasseurs</option>${pts.map((p) => `<option value="${esc(p.key)}" ${p.key === posState.follow ? "selected" : ""}>${esc(p.name)}</option>`).join("")}</select>`;
    const legend = ["C:Chasseurs", "P:Passeurs", "G:Greniers"].map((l) => `<span style="color:${color(l[0])}">● ${l.slice(2)}</span>`).join(" &nbsp; ");
    const steps = !posState.follow ? hunters.map((h) => { const r = posRoute(hops, h.key); return `<div class="fmz-gb-row"><div class="fmz-gb-row-top"><b>${esc(h.name)}</b><span class="fmz-gb-cd">${formatDuration(posTotal(r))}</span></div><div class="fmz-gb-sub" style="white-space:normal">${esc([h.name, ...r.map((o) => o.to.name)].join(" → "))}</div></div>`; }).join("")
      : path.length ? path.map((o, i) => `<div class="fmz-gb-row">${i + 1}. <b>${esc(o.from.name)}</b> ${o.from.grade} → <b>${esc(o.to.name)}</b> ${o.to.grade} · ${o.t ? formatDuration(o.t.seconds) : "?"}</div>`).join("") + `<p>Total des trajets : <b>${formatDuration(total)}</b></p>`
      : "<p>Aucun déplacement : donnez-lui un grade.</p>";
    return `<div>${pick}</div><div class="fmz-gb-hint" style="margin-top:6px">${legend}</div>${svg}${labels}</svg>${steps}`;
  }

  // Trajet complet du TDC d'un joueur en suivant les grades.
  function posRoute(hops, key) {
    const path = [];
    for (let k = key, h; (h = hops.find((o) => o.from.key === k)) && path.length < 30; k = h.to.key) path.push(h);
    return path;
  }
  const posTotal = (path) => path.reduce((t, o) => t + (o.t ? o.t.seconds : 0), 0);

  // Répartit les passeurs par rang (plusieurs au même rang possible) : total le plus court pour TOUS les chasseurs,
  // chaque passeur devant recevoir le TDC de quelqu'un. Recherche par recuit simulé (hasard à graine fixe).
  function posSolve(hunters, pass, ends, tail) {
    const n = pass.length, dist = (a, b) => Math.hypot(a.c.x - b.c.x, a.c.y - b.c.y);
    const sec = (a, b) => { const t = posTravel(a, b); return t ? t.seconds : 1e12; };
    const H = n + ends.length, nodes = [...pass, ...ends, ...hunters], all = [...pass, ...ends];
    const D = nodes.map((a) => all.map((b) => dist(a, b))), T = nodes.map((a) => all.map((b) => sec(a, b)));
    const endIdx = ends.map((_, i) => n + i);
    const near = (i, group) => group.reduce((best, j) => (D[i][j] < D[i][best] ? j : best), group[0]);
    const cost = (lv) => {
      const groups = [];
      lv.forEach((l, i) => (groups[l] = groups[l] || []).push(i));
      const next = [], used = new Set();
      hunters.forEach((_, h) => { next[H + h] = near(H + h, groups[0]); used.add(next[H + h]); });
      for (let l = 0; l < groups.length; l++) for (const i of groups[l]) {
        const g = l + 1 < groups.length ? groups[l + 1] : endIdx;
        if (g.length) { next[i] = near(i, g); used.add(next[i]); }
      }
      if (pass.some((_, i) => !used.has(i))) return Infinity; // un passeur ne recevrait rien
      let sum = 0;
      hunters.forEach((_, h) => {
        let i = H + h;
        while (next[i] !== undefined) { sum += T[i][next[i]]; i = next[i]; }
        if (i >= n && i < n + ends.length) sum += tail[i - n];
      });
      return sum;
    };
    const pack = (lv) => { const used = [...new Set(lv)].sort((a, b) => a - b); return lv.map((l) => used.indexOf(l)); };
    let seed = 7;
    const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
    // Départ : une file unique, du plus proche au plus proche à partir du premier chasseur
    const start = [], left = new Set(pass.map((_, i) => i));
    for (let at = H, l = 0; left.size; l++) { at = near(at, [...left]); left.delete(at); start[at] = l; }
    let best = start, bestCost = cost(start);
    for (let r = 0; r < 8; r++) {
      let cur = best, c = bestCost, temp = bestCost * 0.08;
      for (let k = 0; k < 20000; k++, temp *= 0.9995) {
        const lv = cur.slice(), i = Math.floor(rnd() * n), move = rnd();
        if (move < 0.4) lv[i] = lv[Math.floor(rnd() * n)];
        else if (move < 0.6) lv[i] = Math.floor(rnd() * (n + 1)) - 0.5;
        else { const j = Math.floor(rnd() * n); [lv[i], lv[j]] = [lv[j], lv[i]]; }
        const next = pack(lv), v = cost(next);
        if (v < c || (v < Infinity && rnd() < Math.exp((c - v) / temp))) { cur = next; c = v; }
        if (c < bestCost) { best = cur; bestCost = c; }
      }
    }
    return best;
  }

  function posOptimize() {
    const list = posPlayers();
    const hunters = list.filter((p) => p.c && p.grade === "C");
    const all = list.filter((p) => /^P\d/.test(p.grade));
    const pass = all.filter((p) => p.c), n = pass.length;
    if (!hunters.length || !n) return "Il faut au moins un chasseur et un passeur avec une position connue.";
    if (n > 11) return `${n} passeurs : l'optimisation est limitée à 11.`;
    let ends = [];
    for (const g of POS_GRADES.filter((x) => x[0] === "G")) {
      ends = list.filter((p) => p.c && p.grade === g);
      if (ends.length) break;
    }
    const beforeHops = posHops(list);
    const tail = ends.map((p) => posTotal(posRoute(beforeHops, p.key)));
    const before = hunters.map((h) => posTotal(posRoute(beforeHops, h.key)));
    const lv = posSolve(hunters, pass, ends, tail), levels = Math.max(...lv) + 1;
    pass.forEach((p, i) => { posState.grades[p.key] = "P" + (levels - lv[i]); });
    posState.follow = "";
    const afterHops = posHops(posPlayers());
    const rows = hunters.map((h, i) => `<div class="fmz-gb-row"><div class="fmz-gb-row-top"><b>${esc(h.name)}</b><span>${formatDuration(before[i])} → <b class="fmz-gb-cd">${formatDuration(posTotal(posRoute(afterHops, h.key)))}</b></span></div></div>`).join("");
    const ranks = Array.from({ length: levels }, (_, l) => `<div class="fmz-gb-row"><b>P${levels - l}</b> : ${esc(pass.filter((_, i) => lv[i] === l).map((p) => p.name).join(", "))}</div>`).join("");
    const noVa = [...pass, ...ends].filter((p) => p.va == null).map((p) => p.name);
    const lost = all.filter((p) => !p.c).map((p) => p.name);
    return `${rows}<div class="fmz-gb-lbl">Rangs proposés (test, le jeu ne change pas)</div>${ranks}`
      + (noVa.length ? `<div class="fmz-gb-hint">VA inconnue, comptée à 0 : ${esc(noVa.join(", "))}.</div>` : "")
      + (lost.length ? `<div class="fmz-gb-hint">Position inconnue, non inclus : ${esc(lost.join(", "))}.</div>` : "");
  }

  function renderPositionPage() {
    let el = document.getElementById("fmz-pos-page");
    if (!el) {
      el = document.createElement("div");
      el.id = "fmz-pos-page";
      el.className = "fmz-gb-card";
      const dock = document.querySelector("#fmz-gb-root > .fmz-gb-dock:last-child");
      const bottom = dock ? Math.max(0, window.innerHeight - dock.getBoundingClientRect().top) : 70;
      el.style.cssText = `position:fixed;left:8px;right:8px;bottom:${bottom + 6}px;max-width:520px;margin-left:auto;max-height:calc(100vh - ${bottom + 70}px);overflow:auto;z-index:10001;font:12px/1.5 system-ui,sans-serif;color:#e2e8f0`;
      el.addEventListener("change", onPositionChange);
      document.body.appendChild(el);
    }
    const scroll = el.scrollTop, list = posPlayers();
    const opts = (sel) => `<option value="">—</option>` + list.map((p) => `<option value="${esc(p.key)}" ${p.key === sel ? "selected" : ""}>${esc(p.name)}</option>`).join("");
    const rows = list.map((p) => `<tr><td>${esc(p.name)}${p.enemy ? " 🎯" : ""}</td><td>${p.c ? p.c.x + ", " + p.c.y : "?"}</td>
      <td><input type="number" min="0" max="100" class="fmz-gb-inp" data-pos-va="${esc(p.key)}" value="${p.va != null ? p.va : ""}" ${p.known != null ? "disabled" : ""} style="width:56px"></td>
      <td><select class="fmz-gb-inp" data-pos-grade="${esc(p.key)}">${["", ...POS_GRADES].map((g) => `<option value="${g}" ${g === p.grade ? "selected" : ""}>${g || "—"}</option>`).join("")}</select></td></tr>`).join("");
    const sec = (title, body, cls) => `<div class="fmz-gb-sec ${cls}"><div class="fmz-gb-sec-title" style="cursor:default;margin-bottom:6px">${title}</div>${body}</div>`;
    el.innerHTML = `<style>#fmz-pos-page *{box-sizing:border-box}#fmz-pos-page .fmz-pos-two{display:flex;gap:8px}#fmz-pos-page .fmz-pos-two>*{flex:1;min-width:0}#fmz-pos-page .fmz-pos-two button{min-height:36px}#fmz-pos-page td,#fmz-pos-page th{padding:3px 4px;border-top:1px solid rgba(148,163,184,.12)}</style><div class="fmz-gb-head"><b>📍 Position</b><div class="fmz-gb-head-actions">${discordHeadBtnHtml()}<button type="button" class="fmz-gb-btn" data-pos-close>Réduire ▾</button></div></div>`
      + sec("🧭 Calculer un trajet", `<div class="fmz-pos-two"><label class="fmz-gb-lbl">TDC de<select class="fmz-gb-inp" data-pos-trip="from">${opts(posState.from)}</select></label><label class="fmz-gb-lbl">vers<select class="fmz-gb-inp" data-pos-trip="to">${opts(posState.to)}</select></label></div><div class="fmz-gb-sub" style="margin-top:6px;white-space:normal">${posTripHtml(list)}</div>`, "out")
      + sec("⚡ Optimisation", `<div class="fmz-pos-two"><button type="button" class="fmz-gb-btn primary" data-pos-optimize>Optimiser la chaîne TDC</button><button type="button" class="fmz-gb-btn" data-pos-reset>Grades réels</button></div>${posState.note || ""}`, "in")
      + sec("🗺️ Carte de test", posMapHtml(list), "hunt")
      + sec("👥 Joueurs", `<table style="width:100%;border-collapse:collapse;text-align:left"><tr><th>Pseudo</th><th>x, y</th><th>VA</th><th>Grade test</th></tr>${rows}</table>`, "");
    el.scrollTop = scroll;
  }
  function onPositionChange(e) {
    const t = e.target;
    posState.note = "";
    if (t.dataset.posTrip) posState[t.dataset.posTrip] = t.value;
    else if (t.dataset.posGrade) posState.grades[t.dataset.posGrade] = t.value;
    else if (t.dataset.posVa) {
      const all = posReadVa();
      if (t.value === "" || !(Number(t.value) >= 0)) delete all[t.dataset.posVa];
      else all[t.dataset.posVa] = Math.floor(Number(t.value));
      try { localStorage.setItem(POS_VA_KEY, JSON.stringify(all)); } catch (err) {}
    }
    renderPositionPage();
  }
  document.addEventListener("click", (e) => {
    const t = e.target && e.target.closest ? e.target : null;
    if (!t) return;
    const close = () => {
      const el = document.getElementById("fmz-pos-page");
      if (el) el.remove();
      const fab = document.getElementById("fmz-gb-pos-fab");
      if (fab) fab.classList.remove("active");
    };
    const dot = t.closest("[data-pos-follow]");
    if (t.closest("#fmz-gb-pos-fab")) {
      e.preventDefault(); e.stopPropagation();
      if (document.getElementById("fmz-pos-page")) return close();
      [setEnemiesBubbleOpen, setPlayersBubbleOpen, setStatsBubbleOpen, setGlobalBubbleOpen, setConvoyBubbleOpen, setAllianceBubbleOpen].forEach((f) => f(false));
      scriptPanelOpen = false;
      allianceStatsPageOpen = false;
      accountDrawerOpen = false;
      renderGlobalBubble(true);
      renderPositionPage();
      const fab = document.getElementById("fmz-gb-pos-fab");
      if (fab) fab.classList.add("active");
    }
    // « Réduire », un autre bouton de la barre (gauche ou droite) ou un clic à côté : on ferme
    else if (t.closest("[data-pos-close], .fmz-gb-fab") || !t.closest("#fmz-pos-page, #fmz-gb-auth, #fmz-gb-guide")) close();
    else if (t.closest("[data-pos-reset]")) { posState.grades = {}; posState.note = ""; renderPositionPage(); }
    else if (t.closest("[data-pos-optimize]")) { posState.note = posOptimize(); renderPositionPage(); }
    else if (dot) { posState.follow = dot.getAttribute("data-pos-follow"); posState.note = ""; renderPositionPage(); }
  }, true);

  // Menus ancrés en bas : leur haut reste sous la barre du jeu (64 px, comme la page Joueur).
  function fitMenuCards() {
    const el = document.querySelector("#fmz-pos-page, #fmz-gb-card:not(.fmz-player-page)");
    if (!el) return;
    const max = Math.floor(el.getBoundingClientRect().bottom - 64);
    if (max > 200) document.documentElement.style.setProperty("--fmz-cardmax", max + "px");
  }
  const fitStyle = document.createElement("style");
  fitStyle.textContent = "#fmz-pos-page, #fmz-gb-root #fmz-gb-card:not(.fmz-player-page), #fmz-gb-left-dock #fmz-gb-card:not(.fmz-player-page) { max-height: var(--fmz-cardmax, calc(100vh - 190px)) !important; box-sizing: border-box; }";
  document.documentElement.appendChild(fitStyle);
  new MutationObserver(fitMenuCards).observe(document.documentElement, { childList: true, subtree: true });
  window.addEventListener("resize", fitMenuCards);

  boot();
})();
