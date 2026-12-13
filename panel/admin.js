// Panel sterowania czatu Ilona — jeden panel pod adresem …github.io/Ilona/panel/.
// Logowanie tokenem GitHub: ustawienia czyta i zapisuje w pliku settings.json w repozytorium
// (GitHub API); każdy zapis to commit, po którym GitHub Actions testuje i publikuje czat.
// Na komputerze programisty (npm run panel) dostępne są też: serwer panelu (Cloudflare Worker),
// plik na dysku i tryb lokalny (localStorage) — schowane pod „Dla programisty”.
// Cały tekst z ustawień i rozmów wstawiamy przez textContent — nigdy innerHTML.
import { LOG_LEVELS, DEFAULT_CONFIG, LIMITS, sanitizeConfig, isSafeUrl, wrapSettings, unwrapSettings } from '../chat/settings/schema.js';
import { LOCAL_CONFIG_KEY, LOCAL_LOGS_KEY, SOURCE_KEY, SETTINGS_FILE_URL, setPanelConfig } from '../chat/settings/client.js';
import { INTENT_LABELS, SOURCE_LABELS, intentLabel, isUnanswered } from './labels.js';
import { INTENTS, defaultAnswer, SITE } from '../chat/core/knowledge.js';
import { TEXTS, CASE_LABELS } from '../chat/core/texts.js';
import { SERVICES, BUTTONS, CASE_BUTTONS, resolveButton, setDesignOverrides, PALETTE, DEFAULT_TILES, orderTiles, DEFAULT_SITE, DEFAULT_PAGES, DEFAULT_KEYWORDS, DEFAULT_EXTRAS, EXTRAS_CASES } from '../chat/core/knowledge.js';
import { DEFAULT_ALARM_PHRASES } from '../chat/core/safety.js';
import { SITE_FIELDS, IMAGE_MAX_CHARS, cleanKeyword, cleanAlarmPhrase, cleanTiles, TILE_PADDING_MAX, TILE_FONT_MIN, TILE_FONT_MAX, TILE_ICON_MIN, TILE_ICON_MAX, TILE_ICON_GAP_MAX, CRISIS_LIMIT_MAX, DEFAULT_SAFETY } from '../chat/settings/schema.js';
import { botEngine } from '../chat/engine/bot-engine.js';
import { contrastWithWhite, applyTileStyle, layoutTiles, mountWidget, tileIcon } from '../chat/ui/widget.js';
import { respond } from '../chat/core/pipeline.js';
import { normalize } from '../chat/core/text.js';

const $ = (sel) => document.querySelector(sel);
const ENDPOINT_KEY = 'lt-admin:endpoint';
const PASSWORD_KEY = 'lt-admin:password';
const MODE_KEY = 'lt-admin:mode';
const SITE_CHECK_KEY = 'lt-admin:sitecheck';
const GH_REPO_KEY = 'lt-admin:gh-repo';
const GH_TOKEN_KEY = 'lt-admin:gh-token';
const GH_BRANCH = 'main';
// Repozytorium podpowiadane w logowaniu: z adresu GitHub Pages (właściciel.github.io/repo/panel/).
const GH_DEFAULT_REPO = (() => {
  const m = /^([a-z0-9-]+)\.github\.io$/i.exec(location.hostname);
  const repo = location.pathname.split('/').filter(Boolean)[0];
  return m && repo && repo !== 'panel' ? `${m[1]}/${repo}` : 'Lexsalus/Ilona';
})();
// Panel otwarty z Twojego komputera (npm run panel)? Na publicznej stronie działa tylko demo.
const IS_LOCAL_HOST = ['localhost', '127.0.0.1'].includes(location.hostname);

const LEVEL_HINTS = {
  0: 'Nic nie jest wysyłane ani zapisywane. Najbezpieczniej, ale nie widać, o co pytają pacjenci.',
  1: 'Dobry start: widzisz popularne tematy i pytania bez odpowiedzi, bez danych o zdrowiu konkretnych osób.',
  2: 'Treść pytań pomaga uczyć asystentkę. Wymaga zgody pacjenta i zapisu w polityce prywatności.',
  3: 'Najwięcej danych — także odpowiedzi asystentki. Przydatne przy kontroli jakości; najwięcej obowiązków RODO.',
};

const state = {
  api: null,
  saved: sanitizeConfig(DEFAULT_CONFIG),
  draft: sanitizeConfig(DEFAULT_CONFIG),
  logs: [],
  siteReport: null,
  selectedRule: null,
  tab: 'mode',
};

// =============================================================================
// Dostęp do danych: serwer panelu albo tryb lokalny
// =============================================================================

function remoteApi(endpoint, password) {
  const base = endpoint.replace(/\/+$/, '');
  async function call(method, path, body) {
    const res = await fetch(base + path, {
      method,
      headers: { Authorization: `Bearer ${password}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401) throw new Error('Nieprawidłowe hasło.');
    if (res.status === 429) throw new Error('Zbyt wiele prób — spróbuj ponownie za 15 minut.');
    if (res.status === 404) throw new Error('Serwer nie odpowiada na tym adresie (albo Twój adres IP nie ma dostępu).');
    if (!res.ok) throw new Error(`Błąd serwera (${res.status}).`);
    return res.json();
  }
  return {
    kind: 'remote',
    label: new URL(base).host,
    getConfig: () => call('GET', '/admin/config'),
    putConfig: (cfg) => call('PUT', '/admin/config', cfg),
    getLogs: async (days) => (await call('GET', `/admin/logs?days=${days}`)).logs,
    deleteLogs: () => call('DELETE', '/admin/logs'),
    getSiteCheck: () => call('GET', '/admin/site-check'),
    runSiteCheck: () => call('POST', '/admin/site-check'),
  };
}

function readStore(key, fallback) {
  try {
    return JSON.parse(localStorage.getItem(key)) ?? fallback;
  } catch {
    return fallback;
  }
}

// Kontrola strony bez serwera panelu: stronę kliniki pobiera lokalny serwer (npm run panel),
// bo przeglądarka sama nie może (CORS). Ostatni wynik pamiętamy w tej przeglądarce.
const localSiteCheck = {
  getSiteCheck: async () => readStore(SITE_CHECK_KEY, null),
  runSiteCheck: async (config) => {
    const res = await fetch('/api/site-check', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ config, previous: readStore(SITE_CHECK_KEY, null) }),
    }).catch(() => null);
    if (!res?.ok) throw new Error('Kontrola działa tylko w panelu uruchomionym na Twoim komputerze poleceniem npm run panel.');
    const report = await res.json();
    localStorage.setItem(SITE_CHECK_KEY, JSON.stringify(report));
    return report;
  },
};

// Źródło „plik”: settings.json. Z lokalnym serwerem (npm run panel) — odczyt i zapis
// na dysku; bez niego (np. publiczny podgląd) — tylko odczyt, zmiany przez „Eksport”.
async function fileApi() {
  const writable = IS_LOCAL_HOST && (await fetch('/api/settings').then((r) => r.ok).catch(() => false));
  return {
    kind: 'file',
    label: 'plik settings.json',
    readOnly: !writable,
    getConfig: async () => {
      const res = await fetch(writable ? '/api/settings' : SETTINGS_FILE_URL, { cache: 'no-cache' });
      if (res.status === 404) return sanitizeConfig(DEFAULT_CONFIG);
      if (!res.ok) throw new Error(`Nie można odczytać pliku ustawień (${res.status}).`);
      return unwrapSettings(await res.json());
    },
    putConfig: async (cfg) => {
      if (!writable) throw new Error('Plik jest tylko do odczytu — użyj „Eksport” i podmień plik settings.json na hostingu.');
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(wrapSettings(cfg)),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || `Błąd zapisu (${res.status}).`);
      return unwrapSettings(data);
    },
    getLogs: async () => [],
    deleteLogs: async () => {},
    ...localSiteCheck,
  };
}

// Źródło „GitHub”: settings.json w repozytorium, przez GitHub API (token z uprawnieniem Contents).
// Zapis = commit na gałęzi main; GitHub Actions uruchamia testy i publikuje czat (ok. 1–2 min).
// „sha” pilnuje, żeby nie nadpisać zmian zapisanych w międzyczasie z innego komputera.
const b64encodeUtf8 = (text) => {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
};
const b64decodeUtf8 = (b64) => new TextDecoder().decode(Uint8Array.from(atob(String(b64).replace(/\s/g, '')), (c) => c.charCodeAt(0)));

function githubApi(repo, token) {
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new Error('Repozytorium wpisz jako właściciel/nazwa, np. Lexsalus/Ilona.');
  const url = `https://api.github.com/repos/${repo}/contents/settings.json`;
  const headers = { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  let sha = null;
  const fail = async (res) => {
    const msg = (await res.json().catch(() => ({}))).message || '';
    if (res.status === 401) return new Error('Nieprawidłowy albo wygasły token GitHub.');
    if (res.status === 403) return new Error(/rate limit/i.test(msg) ? 'GitHub chwilowo ogranicza liczbę zapytań — spróbuj za kilka minut.' : 'Token nie ma uprawnienia do zapisu (potrzebne „Contents: Read and write” dla tego repozytorium).');
    if (res.status === 404) return new Error('Nie znaleziono repozytorium albo token nie ma do niego dostępu.');
    if (res.status === 409 || (res.status === 422 && /sha/i.test(msg))) return new Error('Plik ustawień na GitHubie zmienił się w międzyczasie (inny komputer albo osoba). Odśwież panel — Twoje niezapisane zmiany trzeba będzie wprowadzić ponownie.');
    return new Error(`Błąd GitHub (${res.status})${msg ? `: ${msg}` : ''}.`);
  };
  return {
    kind: 'github',
    label: repo,
    getConfig: async () => {
      const res = await fetch(`${url}?ref=${GH_BRANCH}`, { headers, cache: 'no-store' });
      if (res.status === 404) {
        // Brak pliku (pierwszy zapis go utworzy) — o ile samo repozytorium jest dostępne.
        const repoRes = await fetch(`https://api.github.com/repos/${repo}`, { headers, cache: 'no-store' });
        if (!repoRes.ok) throw await fail(repoRes);
        return sanitizeConfig(DEFAULT_CONFIG);
      }
      if (!res.ok) throw await fail(res);
      const data = await res.json();
      sha = data.sha;
      return unwrapSettings(JSON.parse(b64decodeUtf8(data.content)));
    },
    putConfig: async (cfg) => {
      const text = JSON.stringify(wrapSettings(cfg), null, 2) + '\n';
      const res = await fetch(url, {
        method: 'PUT',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Ustawienia czatu — zapis z panelu',
          content: b64encodeUtf8(text),
          branch: GH_BRANCH,
          ...(sha ? { sha } : {}),
        }),
      });
      if (!res.ok) throw await fail(res);
      sha = (await res.json()).content?.sha || sha;
      return unwrapSettings(JSON.parse(text));
    },
    getLogs: async () => [],
    deleteLogs: async () => {},
    getSiteCheck: async () => readStore(SITE_CHECK_KEY, null),
    runSiteCheck: async () => {
      throw new Error('Kontrolę strony kliniki wykonuje automatycznie GitHub — codziennie rano (przy błędzie przychodzi e-mail). Ręcznie: zakładka Actions → „Kontrola strony kliniki” → Run workflow.');
    },
  };
}

function localApi() {
  const read = readStore;
  return {
    kind: 'local',
    label: 'tryb lokalny',
    getConfig: async () => sanitizeConfig(read(LOCAL_CONFIG_KEY, DEFAULT_CONFIG)),
    putConfig: async (cfg) => {
      const clean = sanitizeConfig({ ...cfg, updatedAt: new Date().toISOString() });
      localStorage.setItem(LOCAL_CONFIG_KEY, JSON.stringify(clean));
      return clean;
    },
    getLogs: async (days) => {
      // Przy każdym odczycie usuwamy z pamięci wpisy starsze niż czas przechowywania z ustawień
      // (nie tylko przy kolejnym zapisie) i nie pokazujemy starszych, niż pozwala ten czas.
      const retention = sanitizeConfig(read(LOCAL_CONFIG_KEY, DEFAULT_CONFIG)).logging.retentionDays;
      const keepTs = Date.now() - retention * 86400000;
      const all = read(LOCAL_LOGS_KEY, []);
      const kept = all.filter((l) => l.ts >= keepTs);
      if (kept.length !== all.length) localStorage.setItem(LOCAL_LOGS_KEY, JSON.stringify(kept));
      const minTs = Date.now() - Math.min(days, retention) * 86400000;
      return kept.filter((l) => l.ts >= minTs).sort((a, b) => b.ts - a.ts);
    },
    deleteLogs: async () => localStorage.removeItem(LOCAL_LOGS_KEY),
    ...localSiteCheck,
  };
}

// =============================================================================
// Logowanie
// =============================================================================

function showLogin(error) {
  $('#app').hidden = true;
  $('#login').hidden = false;
  $('#local-origin').textContent = location.origin;
  // Jeden panel: logowanie przez GitHub. Inne tryby tylko na komputerze programisty.
  $('#dev-login').hidden = !IS_LOCAL_HOST;
  $('#gh-repo').value = localStorage.getItem(GH_REPO_KEY) || GH_DEFAULT_REPO;
  $('#gh-remember').checked = Boolean(localStorage.getItem(GH_TOKEN_KEY));
  const ghErr = $('#gh-error');
  ghErr.hidden = !error;
  ghErr.textContent = error || '';
  $('#file-desc').textContent = IS_LOCAL_HOST
    ? 'Odczyt i zapis pliku settings.json na Twoim dysku (przed każdym zapisem robiona jest kopia w panel/backups/). Plik wgrywasz potem na hosting razem z czatem.'
    : 'Podgląd opublikowanego pliku settings.json — tylko odczyt. Zmiany możesz wyeksportować do pliku.';
  $('#login-endpoint').value = localStorage.getItem(ENDPOINT_KEY) || '';
}

async function connect(api) {
  state.api = api;
  const cfg = sanitizeConfig(await api.getConfig());
  state.saved = cfg;
  state.draft = structuredClone(cfg);
  $('#login').hidden = true;
  $('#app').hidden = false;
  $('#conn').textContent = {
    remote: `Serwer (baza): ${api.label}`,
    github: `GitHub: ${api.label}`,
    file: api.readOnly ? 'Plik settings.json — tylko odczyt' : 'Plik: settings.json',
    local: IS_LOCAL_HOST ? 'Tryb lokalny — tylko ta przeglądarka' : 'Podgląd demo — zmiany tylko w tej przeglądarce',
  }[api.kind];
  $('#conn').classList.toggle('local', !['remote', 'github'].includes(api.kind));
  // Czat w tej przeglądarce (np. podgląd czatów) korzysta z tego samego źródła.
  localStorage.setItem(SOURCE_KEY, JSON.stringify({ remote: 'server', file: 'file', github: 'file', local: 'local' }[api.kind]));
  renderAll();
  applyPendingReset();
  setPreviewOn(previewOn);
  loadLogs();
  loadSiteCheck();
}

$('#login-remote').addEventListener('submit', async (e) => {
  e.preventDefault();
  const endpoint = $('#login-endpoint').value.trim();
  const password = $('#login-password').value;
  try {
    await connect(remoteApi(endpoint, password));
    localStorage.setItem(ENDPOINT_KEY, endpoint);
    localStorage.setItem(MODE_KEY, 'remote');
    sessionStorage.setItem(PASSWORD_KEY, password); // hasło tylko do zamknięcia karty
  } catch (err) {
    showLogin(err.message.includes('fetch') ? 'Nie można połączyć się z serwerem. Sprawdź adres.' : err.message);
  }
});

$('#login-github').addEventListener('submit', async (e) => {
  e.preventDefault();
  const repo = $('#gh-repo').value.trim();
  const token = $('#gh-token').value.trim();
  const remember = $('#gh-remember').checked;
  try {
    await connect(githubApi(repo, token));
    localStorage.setItem(GH_REPO_KEY, repo);
    localStorage.setItem(MODE_KEY, 'github');
    // Token: domyślnie tylko do zamknięcia karty; „Zapamiętaj” — na tym komputerze.
    sessionStorage.setItem(GH_TOKEN_KEY, token);
    if (remember) localStorage.setItem(GH_TOKEN_KEY, token);
    else localStorage.removeItem(GH_TOKEN_KEY);
    $('#gh-token').value = '';
  } catch (err) {
    showLogin(/fetch/i.test(err.message) ? 'Nie można połączyć się z GitHubem. Sprawdź internet.' : err.message);
  }
});

$('#login-local').addEventListener('click', () => {
  localStorage.setItem(MODE_KEY, 'local');
  connect(localApi());
});

$('#login-file').addEventListener('click', async () => {
  try {
    await connect(await fileApi());
    localStorage.setItem(MODE_KEY, 'file');
  } catch (err) {
    showLogin(err.message);
  }
});

$('#logout').addEventListener('click', () => {
  if (isDirty() && !confirm('Masz niezapisane zmiany. Wylogować mimo to?')) return;
  sessionStorage.removeItem(PASSWORD_KEY);
  sessionStorage.removeItem(GH_TOKEN_KEY);
  localStorage.removeItem(GH_TOKEN_KEY);
  localStorage.removeItem(MODE_KEY);
  $('#login-password').value = '';
  destroyPreview();
  showLogin();
});

// =============================================================================
// Zapis i stan „niezapisane zmiany”
// =============================================================================

function isDirty() {
  return JSON.stringify(sanitizeConfig(state.draft)) !== JSON.stringify(sanitizeConfig(state.saved));
}

function changed() {
  schedulePreview();
  const dirty = isDirty();
  const readOnly = Boolean(state.api?.readOnly);
  $('#dirty').hidden = !dirty;
  $('#dirty').textContent = readOnly ? 'Niezapisane — użyj „Eksport”' : 'Niezapisane zmiany';
  $('#discard').hidden = !dirty;
  $('#save').disabled = !dirty || readOnly;
  $('#save').title = readOnly
    ? 'Plik jest tylko do odczytu. Użyj „Eksport” i podmień plik settings.json na hostingu.'
    : 'Zapisuje wszystkie zakładki naraz.';
  $('#rules-count').textContent = state.draft.rules.length || '';
  $('#ovr-count').textContent = Object.keys(state.draft.overrides).length || '';
  $('#design-count').textContent = Object.keys(state.draft.services).length + Object.keys(state.draft.buttons).length || '';
  $('#topics-count').textContent = new Set([...Object.keys(state.draft.keywords), ...Object.keys(state.draft.topics)]).size + Object.keys(state.draft.alarms || {}).length || '';
  $('#notices-count').textContent = state.draft.notices.filter((n) => noticeState(n)[0] === 'widoczny teraz').length || '';
  $('#sitecfg-count').textContent = Object.keys(state.draft.site).length + Object.keys(state.draft.pages).length || '';
}

$('#save').addEventListener('click', async () => {
  const btn = $('#save');
  btn.disabled = true;
  btn.textContent = 'Zapisywanie…';
  try {
    const cfg = sanitizeConfig(await state.api.putConfig(sanitizeConfig(state.draft)));
    state.saved = cfg;
    state.draft = structuredClone(cfg);
    toast(
      {
        remote: 'Zapisano. Na stronie zmiany będą widoczne w ciągu ok. minuty.',
        github: 'Zapisano na GitHubie. Czat na stronie zaktualizuje się za ok. 1–2 minuty (po testach); przeglądarki mogą jeszcze do 10 minut pokazywać poprzednią wersję.',
        file: 'Zapisano do settings.json (poprzednia wersja w panel/backups/). Wgraj plik na hosting, żeby zmiany trafiły na stronę.',
        local: 'Zapisano lokalnie.',
      }[state.api.kind],
    );
    renderAll();
  } catch (err) {
    toast(`Nie zapisano: ${err.message}`, true);
  } finally {
    btn.textContent = 'Zapisz zmiany';
    changed();
  }
});

$('#discard').addEventListener('click', () => {
  state.draft = structuredClone(state.saved);
  state.selectedRule = null;
  renderAll();
});

window.addEventListener('beforeunload', (e) => {
  if (state.api && isDirty()) e.preventDefault();
});

// =============================================================================
// Eksport i import ustawień
// =============================================================================

$('#export').addEventListener('click', () => {
  const data = wrapSettings(state.draft);
  download(`ustawienia-asystentki-${dateStamp()}.json`, JSON.stringify(data, null, 2) + '\n', 'application/json');
  toast(isDirty() ? 'Wyeksportowano bieżące ustawienia (razem z niezapisanymi zmianami).' : 'Wyeksportowano ustawienia.');
});

$('#import').addEventListener('click', () => $('#import-file').click());

$('#import-file').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  try {
    if (file.size > 1_000_000) throw new Error('Plik jest za duży (maks. 1 MB).');
    const cfg = unwrapSettings(JSON.parse(await file.text()));
    state.draft = structuredClone(cfg);
    state.selectedRule = null;
    renderAll();
    toast(
      `Wczytano „${file.name}”: własne odpowiedzi: ${cfg.rules.length}, zmienione wbudowane: ${Object.keys(cfg.overrides).length}. ` +
        (state.api.readOnly ? 'Sprawdź i użyj „Eksport”.' : 'Sprawdź i kliknij „Zapisz zmiany”.'),
    );
  } catch (err) {
    toast(`Nie wczytano pliku: ${err instanceof SyntaxError ? 'to nie jest poprawny plik JSON.' : err.message}`, true);
  }
});

// =============================================================================
// Zakładki
// =============================================================================

document.querySelectorAll('[role="tab"]').forEach((tab) =>
  tab.addEventListener('click', () => selectTab(tab.dataset.tab)),
);

function selectTab(name) {
  state.tab = name;
  document.querySelectorAll('[role="tab"]').forEach((t) => t.setAttribute('aria-selected', String(t.dataset.tab === name)));
  // Kolor grupy zakładki (działanie / odpowiedzi / wygląd / analiza) także na tytule sekcji.
  const group = [...(document.querySelector(`[data-tab="${name}"]`)?.closest('.tab-group')?.classList || [])].find((c) => c.startsWith('g-'));
  const main = document.querySelector('.workspace > main');
  if (main) main.className = group || '';
  document.querySelectorAll('.tab').forEach((s) => (s.hidden = s.id !== `tab-${name}`));
  if (name === 'logs') loadLogs();
  if (name === 'site') renderSite();
}

// =============================================================================
// Podgląd czatu na żywo — to samo okno co na stronie z czatami, z bieżącymi
// (także niezapisanymi) ustawieniami. Rozmowa w podglądzie nie jest nigdzie zapisywana.
// =============================================================================

const PREVIEW_KEY = 'lt-admin:preview';
const PREVIEW_STORE = 'lt-chat:admin-preview';
let previewWidget = null;
let previewTimer = 0;
let previewOn = (() => {
  try {
    return localStorage.getItem(PREVIEW_KEY) !== 'off';
  } catch {
    return true;
  }
})();

function setPreviewOn(on) {
  previewOn = on;
  try {
    localStorage.setItem(PREVIEW_KEY, on ? 'on' : 'off');
  } catch { /* pomijamy */ }
  $('#preview-toggle').setAttribute('aria-pressed', String(on));
  document.querySelector('.workspace').classList.toggle('with-preview', on);
  if (on) refreshPreview();
  else destroyPreview();
}

function destroyPreview() {
  previewWidget?.destroy();
  previewWidget = null;
}

// Po zmianie ustawień odświeżamy podgląd z małym opóźnieniem (np. przy przesuwaniu suwaka).
function schedulePreview() {
  if (!previewOn || !state.draft) return;
  clearTimeout(previewTimer);
  previewTimer = setTimeout(refreshPreview, 350);
}

async function refreshPreview() {
  if (!previewOn || !state.draft) return;
  setPanelConfig(state.draft); // podgląd z niezapisanymi zmianami
  destroyPreview();
  try {
    sessionStorage.removeItem(PREVIEW_STORE);
  } catch { /* pomijamy */ }
  previewWidget = mountWidget({
    engine: botEngine,
    cssUrl: new URL('../chat/ui/widget.css', import.meta.url).href,
    container: $('#lp-chat'),
    storeKey: PREVIEW_STORE,
    autoStartName: 'Anna',
    fill: true,
  });
}

// Podgląd jest „przyklejony” tuż pod górnym paskiem (pasek może mieć różną wysokość).
new ResizeObserver(([e]) => document.documentElement.style.setProperty('--topbar-h', `${Math.ceil(e.target.getBoundingClientRect().height)}px`)).observe(document.querySelector('.topbar'));
$('#preview-toggle').addEventListener('click', () => setPreviewOn(!previewOn));
$('#lp-reset').addEventListener('click', refreshPreview);

function renderAll() {
  renderMode();
  renderDesign();
  renderTopics();
  renderNotices();
  renderSiteCfg();
  renderLogging();
  renderRules();
  renderBuiltin();
  renderLogs();
  changed();
}

// =============================================================================
// 1. Bezpieczeństwo — telefon wsparcia w komunikacie B i tryb kryzysowy
// =============================================================================

function renderMode() {
  $('#support-line').checked = Boolean(state.draft.safety?.supportLine);
  renderCrisisCfg();
}

$('#support-line').addEventListener('change', (e) => {
  state.draft.safety = { ...(state.draft.safety || {}), supportLine: e.target.checked };
  changed();
});

// Tryb kryzysowy po B — co powtarza komunikat B, ile razy, czy konkretne pytanie go kończy.
function renderCrisisCfg() {
  const s = { ...DEFAULT_SAFETY, ...(state.draft.safety || {}) };
  const limitSel = $('#crisis-limit');
  $('#crisis-followup').value = s.crisisFollowup;
  if (document.activeElement !== limitSel) limitSel.value = String(s.crisisLimit);
  $('#crisis-end-topic').checked = Boolean(s.crisisEndOnTopic);
  const off = s.crisisFollowup === 'off';
  limitSel.disabled = off;
  $('#crisis-end-topic').disabled = off;
}

function setSafety(patch) {
  state.draft.safety = { ...(state.draft.safety || {}), ...patch };
  renderCrisisCfg();
  changed();
}
$('#crisis-followup').addEventListener('change', (e) => setSafety({ crisisFollowup: e.target.value }));
// Liczba wpisywana ręcznie: 0–50, puste lub błędne = 0 (bez limitu).
function crisisLimitValue(v) {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.min(CRISIS_LIMIT_MAX, Math.max(0, n)) : 0;
}
$('#crisis-limit').addEventListener('input', (e) => setSafety({ crisisLimit: crisisLimitValue(e.target.value) }));
$('#crisis-limit').addEventListener('change', (e) => { e.target.value = String(crisisLimitValue(e.target.value)); });
$('#crisis-end-topic').addEventListener('change', (e) => setSafety({ crisisEndOnTopic: e.target.checked }));

// =============================================================================
// 2. Rejestracja rozmów
// =============================================================================

function renderLogging() {
  const lg = state.draft.logging;
  const box = $('#log-levels');
  box.textContent = '';
  for (const level of LOG_LEVELS) {
    box.append(
      choiceCard({
        name: 'level',
        checked: lg.level === level.id,
        title: `${level.id}. ${level.name}`,
        text: level.short,
        recommended: level.id === 1,
        hint: LEVEL_HINTS[level.id],
        onPick: () => {
          state.draft.logging.level = level.id;
          renderLogging();
          changed();
        },
      }),
    );
  }

  const ret = $('#retention');
  ret.value = lg.retentionDays;
  ret.disabled = lg.level === 0;
  ret.oninput = () => {
    state.draft.logging.retentionDays = Number(ret.value) || 1;
    renderConsentPreview();
    changed();
  };
  ret.onchange = () => {
    state.draft = sanitizeConfig(state.draft);
    ret.value = state.draft.logging.retentionDays;
    changed();
  };
  renderConsentPreview();

  const note = $('#rodo-note');
  note.textContent = '';
  if (state.api?.kind === 'file') {
    note.classList.add('warn');
    note.append(
      el('strong', '', 'Źródło „plik”: rozmowy nie są zapisywane. '),
      el('span', '', 'Rejestr wymaga serwera panelu (bazy), który odbiera wpisy od czatów pacjentów. Ustawienie poziomu zostanie zapisane w pliku i zadziała po przejściu na serwer panelu.'),
    );
    return;
  }
  if (lg.level === 0) {
    note.append(el('p', '', 'Rejestracja wyłączona — nic nie jest zapisywane ani wysyłane.'));
  } else if (lg.level === 1) {
    note.append(el('p', '', 'Statystyki nie zawierają treści rozmów ani danych pacjenta (tylko temat, godzinę i losowy identyfikator rozmowy). Wystarczy wzmianka w polityce prywatności.'));
  } else {
    note.classList.add('warn');
    note.append(
      el('strong', '', 'RODO: treść pytań o zdrowie to dane szczególnej kategorii (art. 9). '),
      el('span', '', 'Przed włączeniem: zapis o rejestrze w polityce prywatności, umowa powierzenia z Cloudflare, ustalony czas przechowywania i dostęp tylko dla upoważnionych osób. Pacjent bez zgody trafia do rejestru tylko jako statystyka.'),
    );
  }
  if (lg.level < 2) note.classList.remove('warn');
}

function renderConsentPreview() {
  const box = $('#consent-preview');
  box.textContent = '';
  if (state.draft.logging.level < 2) {
    box.append(el('p', 'muted small', 'Przy poziomie 2 i 3 pacjent zobaczy na ekranie powitalnym pole zgody.'));
    return;
  }
  box.append(el('span', 'label', 'Pacjent zobaczy:'));
  const p = el('p', 'consent-sample');
  p.append(
    el('span', 'box'),
    el('span', '', `Zgadzam się na zapisanie treści tej rozmowy (bez mojego imienia, numerów i adresów e-mail) w celu ulepszania asystentki. Zapis jest usuwany po ${state.draft.logging.retentionDays || '…'} dniach. Zgoda jest dobrowolna — czat działa także bez niej.`),
  );
  box.append(p);
}

// =============================================================================
// 3. Własne odpowiedzi
// =============================================================================

function renderRules() {
  const list = $('#rules-list');
  const q = $('#rules-search').value.trim().toLowerCase();
  list.textContent = '';
  const rules = state.draft.rules.filter(
    (r) => !q || [r.name, r.text, ...r.phrases].join(' ').toLowerCase().includes(q),
  );
  if (!state.draft.rules.length) {
    list.append(el('li', 'empty', 'Brak własnych odpowiedzi. Kliknij „+ Nowa”.'));
  }
  for (const r of rules) {
    const li = el('li', `item${r.id === state.selectedRule ? ' active' : ''}${r.active ? '' : ' off'}`);
    li.tabIndex = 0;
    li.append(el('strong', '', r.name || r.phrases[0] || '(bez frazy)'), el('span', 'muted small', r.phrases.slice(0, 4).join(' · ')));
    if (!r.active) li.append(el('span', 'pill', 'wyłączona'));
    const pick = () => {
      state.selectedRule = r.id;
      renderRules();
    };
    li.addEventListener('click', pick);
    li.addEventListener('keydown', (e) => e.key === 'Enter' && pick());
    list.append(li);
  }
  renderRuleEditor();
}

$('#rules-search').addEventListener('input', renderRules);

$('#rule-add').addEventListener('click', () => addRule());

function addRule(phrase = '') {
  if (state.draft.rules.length >= LIMITS.rules) return toast(`Maksymalnie ${LIMITS.rules} reguł.`, true);
  const id = `r${Date.now().toString(36)}`;
  state.draft.rules.unshift({ id, name: '', phrases: phrase ? [phrase] : [], text: '', links: [], active: true });
  state.selectedRule = id;
  selectTab('rules');
  renderRules();
  changed();
  setTimeout(() => $(phrase ? '#rule-text' : '#rule-phrases')?.focus(), 30);
}

function renderRuleEditor() {
  const box = $('#rule-editor');
  box.textContent = '';
  const rule = state.draft.rules.find((r) => r.id === state.selectedRule);
  if (!rule) {
    box.append(el('p', 'muted center', 'Wybierz odpowiedź z listy albo dodaj nową.'));
    return;
  }
  const update = () => {
    renderRulesListOnly();
    changed();
  };

  const name = textField('Nazwa (dla Ciebie, opcjonalnie)', rule.name, (v) => ((rule.name = v), update()), 'Widzisz ją tylko Ty — na liście reguł i w raportach. Pacjent jej nie zobaczy.');
  const phrases = textArea(
    'Frazy — jedna w wierszu',
    rule.phrases.join('\n'),
    (v) => ((rule.phrases = v.split('\n').map((s) => s.trim()).filter(Boolean)), update()),
    {
      id: 'rule-phrases',
      rows: 4,
      placeholder: 'np.\nsobot*\nw weekend\ngodziny otwarcia',
      hint: 'Jedna fraza w wierszu, co najmniej 3 znaki (krótsze, np. „a”, pasowałyby do prawie każdego pytania i są pomijane). Wystarczy, że pytanie pacjenta ją zawiera. Polskie znaki i wielkość liter nie mają znaczenia. Gwiazdka na końcu = dowolna końcówka (sobot* → sobota, sobotę).',
    },
  );
  const text = textArea('Odpowiedź asystentki', rule.text, (v) => ((rule.text = v), update()), {
    id: 'rule-text',
    rows: 5,
    max: LIMITS.textLength,
    placeholder: `np. W soboty i niedziele infolinia działa w godz. 9:00–18:00: ${SITE.phone}.`,
    hint: 'Tekst, który zobaczy pacjent. Pisz krótko i konkretnie. Nie wpisuj porad medycznych ani diagnoz — kieruj do zakładki lub lekarza.',
  });
  const links = linksField(rule.links, (v) => ((rule.links = v), update()));

  const active = el('label', 'check');
  const cb = el('input');
  cb.type = 'checkbox';
  cb.checked = rule.active;
  cb.addEventListener('change', () => ((rule.active = cb.checked), update()));
  active.append(cb, el('span', '', 'Aktywna'), tip('Wyłączona odpowiedź zostaje zapisana, ale asystentka jej nie używa. Wygodne na czas próby.'));

  const actions = el('div', 'row');
  const del = el('button', 'btn danger', 'Usuń odpowiedź');
  del.type = 'button';
  del.addEventListener('click', () => {
    state.draft.rules = state.draft.rules.filter((r) => r.id !== rule.id);
    state.selectedRule = null;
    renderRules();
    changed();
  });
  const test = el('button', 'btn ghost', 'Sprawdź na pierwszej frazie');
  test.type = 'button';
  test.addEventListener('click', () => {
    $('#test-input').value = (rule.phrases[0] || '').replace(/\*$/, '');
    runTest();
  });
  actions.append(active, el('span', 'spacer'), test, del);

  const warn = el('p', 'error small rule-warn');
  if (!rule.phrases.length || !rule.text.trim()) warn.textContent = 'Reguła bez frazy lub bez odpowiedzi nie zostanie zapisana.';

  box.append(name, phrases, text, links, warn, actions);
}

// Odświeża tylko listę (bez przerysowania edytora, żeby nie gubić kursora).
function renderRulesListOnly() {
  const editor = $('#rule-editor');
  const list = $('#rules-list');
  const q = $('#rules-search').value.trim().toLowerCase();
  list.textContent = '';
  for (const r of state.draft.rules.filter((r) => !q || [r.name, r.text, ...r.phrases].join(' ').toLowerCase().includes(q))) {
    const li = el('li', `item${r.id === state.selectedRule ? ' active' : ''}${r.active ? '' : ' off'}`);
    li.append(el('strong', '', r.name || r.phrases[0] || '(bez frazy)'), el('span', 'muted small', r.phrases.slice(0, 4).join(' · ')));
    if (!r.active) li.append(el('span', 'pill', 'wyłączona'));
    li.addEventListener('click', () => {
      state.selectedRule = r.id;
      renderRules();
    });
    list.append(li);
  }
  const rule = state.draft.rules.find((r) => r.id === state.selectedRule);
  const warn = editor.querySelector('.rule-warn');
  if (warn) warn.textContent = rule && (!rule.phrases.length || !rule.text.trim()) ? 'Reguła bez frazy lub bez odpowiedzi nie zostanie zapisana.' : '';
}

// --- Tester -----------------------------------------------------------------------

$('#test-form').addEventListener('submit', (e) => {
  e.preventDefault();
  runTest();
});

async function runTest() {
  const q = $('#test-input').value.trim();
  const box = $('#test-result');
  box.textContent = '';
  if (!q) return;
  box.append(el('p', 'muted', 'Sprawdzam…'));
  // Stosujemy bieżące (niezapisane) ustawienia tylko w tej karcie przeglądarki.
  setPanelConfig(state.draft);
  const r = await respond(botEngine, q);
  box.textContent = '';
  const meta = el('div', 'test-meta');
  meta.append(
    pill(SOURCE_LABELS[r.source] || r.source, r.source),
    pill(intentLabel(r.intent, state.draft.rules)),
  );
  if (r.matched) meta.append(pill(`fraza: ${r.matched}`));
  const bubble = el('div', `test-bubble${r.emergency ? ' emergency' : ''}`, r.text);
  box.append(meta, bubble);
  if (r.links?.length) {
    const links = el('div', 'test-links');
    for (const l of r.links) {
      const a = el('a', '', l.label);
      a.href = l.url;
      a.target = '_blank';
      a.rel = 'noopener';
      links.append(a);
    }
    box.append(links);
  }
  if (r.intent === 'fallback') {
    const b = el('button', 'btn ghost', '+ Dodaj własną odpowiedź na to pytanie');
    b.type = 'button';
    b.addEventListener('click', () => addRule(q));
    box.append(b);
  }
}

// =============================================================================
// 4. Odpowiedzi wbudowane
// =============================================================================

$('#builtin-search').addEventListener('input', renderBuiltin);
$('#builtin-only').addEventListener('change', renderBuiltin);

function renderBuiltin() {
  const box = $('#builtin-list');
  box.textContent = '';
  const q = $('#builtin-search').value.trim().toLowerCase();
  const only = $('#builtin-only').checked;
  // Grupy według przypadków ze specyfikacji czatu (A–M), w kolejności sprawdzania.
  const keys = Object.keys(TEXTS);
  const groups = ['A', 'B', 'I', 'C', 'F', 'E', 'G', 'H', 'J', 'K', 'M', 'D', 'L']
    .map((c) => [CASE_LABELS[c], keys.filter((k) => TEXTS[k].case === c)])
    .filter(([, ids]) => ids.length);
  for (const [title, ids] of groups) {
    const cards = ids
      .map((id) => builtinCard(id))
      .filter(({ id, haystack }) => (!q || haystack.includes(q)) && (!only || state.draft.overrides[id]))
      .map(({ node }) => node);
    if (!cards.length) continue;
    box.append(el('h3', 'group', title), ...cards);
  }
  if (!box.children.length) box.append(el('p', 'muted center', 'Nic nie pasuje do wyszukiwania.'));
}

function builtinCard(id) {
  const def = defaultAnswer(id);
  const ovr = def.locked ? null : state.draft.overrides[id];
  const card = el('article', `card builtin${ovr ? ' changed' : ''}`);
  const head = el('div', 'row');
  head.append(el('strong', '', def.label), el('code', 'muted small', id));
  const usedBy = INTENTS.filter((i) => i.text === id).map((i) => INTENT_LABELS[i.id] || i.id);
  if (usedBy.length > 1) head.append(tip(`Ten tekst pokazują tematy: ${usedBy.join(', ')}. Przyciski pod odpowiedzią zależą od tematu.`));
  if (def.locked) {
    head.append(pill('zablokowany'), tip('Tekst alarmowy (112, kryzys) zmienia tylko programista w chat/core/texts.js — po zatwierdzeniu przez lekarza kierującego serwisem.'));
    const box = el('details');
    box.append(el('summary', '', def.text));
    if (def.links?.length) box.append(el('p', 'muted small', def.links.map((l) => l.label).join('  ·  ')));
    card.append(head, box);
    return { id, node: card, haystack: [id, def.label, def.text].join(' ').toLowerCase() };
  }
  if (ovr) head.append(pill('zmieniona', 'ok'));
  head.append(el('span', 'spacer'));
  if (ovr) {
    const reset = el('button', 'btn ghost small', 'Przywróć domyślną');
    reset.type = 'button';
    reset.addEventListener('click', () => {
      delete state.draft.overrides[id];
      renderBuiltin();
      changed();
    });
    head.append(reset);
  }

  const details = el('details');
  details.open = Boolean(ovr);
  const summary = el('summary', '', ovr ? ovr.text : def.text);
  details.append(summary);

  const defBox = el('div', 'default');
  defBox.append(el('span', 'label', 'Domyślnie:'), el('p', '', def.text));
  if (def.links?.length) defBox.append(el('p', 'muted small', def.links.map((l) => (l.url ? `${l.label} → ${l.url}` : `${l.label} (pytanie w czacie)`)).join('  ·  ')));
  if (/\{\w+\}/.test(TEXTS[id].text)) defBox.append(el('p', 'muted small', 'Pola w nawiasach klamrowych, np. {cena}, {telefon}, {imie}, asystentka uzupełnia sama — zostaw je w tekście.'));

  const ta = textArea('Twoja wersja (puste = domyślna)', ovr?.text || '', (v) => {
    if (v.trim()) state.draft.overrides[id] = { ...(state.draft.overrides[id] || {}), text: v };
    else delete state.draft.overrides[id];
    card.classList.toggle('changed', Boolean(state.draft.overrides[id]));
    summary.textContent = v.trim() || def.text;
    changed();
  }, { rows: 3, placeholder: def.text, max: LIMITS.textLength, hint: 'Wpisz nowy tekst odpowiedzi (najlepiej 3–4 zdania, bez diagnoz i dawek). Zostaw puste, żeby używać tekstu domyślnego. Zmiana działa w bocie i naszym modelu.' });

  // Stare nadpisanie linków (sprzed zakładki „Usługi i przyciski”) — można je tylko usunąć.
  const legacy = el('div');
  if (Array.isArray(ovr?.links)) {
    const drop = el('button', 'btn ghost small', 'Usuń stare własne linki — użyj przycisków z zakładki „Usługi i przyciski”');
    drop.type = 'button';
    drop.addEventListener('click', () => {
      delete state.draft.overrides[id].links;
      renderBuiltin();
      changed();
    });
    legacy.append(el('p', 'muted small', `Ta odpowiedź ma własne linki: ${ovr.links.map((l) => l.label).join(', ')}.`), drop);
  }
  const btnNote = el('p', 'muted small', 'Przyciski pod tą odpowiedzią (kolory, ceny, kolejność) zmieniasz w zakładce „Usługi i przyciski”.');

  details.append(defBox, ta, btnNote, legacy);
  card.append(head, details);
  const haystack = [id, def.label, def.text, ovr?.text].join(' ').toLowerCase();
  return { id, node: card, haystack };
}


// =============================================================================
// Usługi i przyciski — nazwy, ceny, kolory, obrys, nazwa w formularzu oraz przyciski
// pod każdą odpowiedzią. Domyślnie wartości ze specyfikacji czatu v1.1; w ustawieniach
// zapisujemy tylko zmiany (services, buttons).
// =============================================================================

const SERVICE_FIELDS = [
  ['label', 'Nazwa na przycisku', 'text', 60],
  ['price', 'Cena', 'text', 20],
  ['service', 'Usługa w formularzu (?service=)', 'text', 80],
  ['priceName', 'Początek zdania z ceną (odpowiedź „Cennik”)', 'text', 80],
];

function svcValue(id, key) {
  const o = state.draft.services[id];
  return o && key in o ? o[key] : SERVICES[id][key];
}

function setSvc(id, key, value) {
  const def = SERVICES[id][key] ?? (key === 'outline' ? false : '');
  const o = { ...(state.draft.services[id] || {}) };
  if (value === def || (key === 'outline' && Boolean(value) === Boolean(def))) delete o[key];
  else o[key] = value;
  if (Object.keys(o).length) state.draft.services[id] = o;
  else delete state.draft.services[id];
  setDesignOverrides({ services: state.draft.services, buttons: state.draft.buttons });
  changed();
}

// Podgląd przycisku tak, jak w czacie (te same klasy co widżet, style w admin.css).
function previewButton(entry) {
  const b = resolveButton(entry);
  if (!b) return el('span', 'muted small', `? ${entry}`);
  const [name, price] = b.label.split(' · ');
  const node = el('span', b.tile ? `pv-tile${b.outline ? ' outline' : ''}` : 'pv-link');
  node.style.setProperty('--k', b.color);
  if (b.tile && !b.outline && contrastWithWhite(b.color) < 3) node.style.setProperty('--k-ink', '#1d1d1f');
  if (b.tile && b.id !== 'umow_wizyte') node.append(tileIcon(b.svc));
  node.append(el('span', 'pv-name', name));
  if (price) {
    const pr = el('span', 'pv-price', price);
    if (b.priceColor) {
      pr.style.background = b.priceColor;
      pr.style.color = contrastWithWhite(b.priceColor) < 3 ? '#1d1d1f' : '#fff';
    }
    node.append(pr);
  }
  return node;
}

function renderDesign() {
  setDesignOverrides({ services: state.draft.services, buttons: state.draft.buttons });
  renderTilesCfg();
  renderServices();
  renderCaseButtons();
}

function renderServices() {
  const box = $('#svc-list');
  box.textContent = '';
  for (const id of Object.keys(SERVICES)) {
    const changedSvc = Boolean(state.draft.services[id]);
    const card = el('article', `card svc${changedSvc ? ' changed' : ''}`);
    const head = el('div', 'row');
    const pv = el('span', 'pv-slot');
    pv.append(previewButton(id === 'psycholog' ? 'psycholog' : id === 'wizyta' ? 'wizyta' : Object.keys(BUTTONS).find((k) => BUTTONS[k].svc === id && !BUTTONS[k].label) || id));
    head.append(pv, el('code', 'muted small', id), el('span', 'spacer'));
    if (changedSvc) {
      head.append(pill('zmieniona', 'ok'));
      const reset = el('button', 'btn ghost small', 'Przywróć domyślne');
      reset.type = 'button';
      reset.addEventListener('click', () => {
        delete state.draft.services[id];
        renderDesign();
        changed();
      });
      head.append(reset);
    }
    const grid = el('div', 'svc-grid');
    for (const [key, label, , max] of SERVICE_FIELDS) {
      const f = el('label', 'field');
      const input = el('input');
      input.type = 'text';
      input.maxLength = max;
      input.value = svcValue(id, key) || '';
      input.placeholder = SERVICES[id][key] || (key === 'service' ? '(puste = formularz bez wybranej usługi)' : '');
      input.addEventListener('change', () => {
        setSvc(id, key, input.value.trim());
        renderDesign();
      });
      f.append(el('span', '', label), input);
      grid.append(f);
    }
    // Kolor + obrys + kontrast.
    const cf = el('div', 'field');
    cf.append(labelSpan('Kolor', 'Kolor przycisku tej usługi. Czerwony jest zarezerwowany dla 112. Sąsiednie przyciski w jednej odpowiedzi nie powinny mieć tego samego koloru.'));
    const crow = el('div', 'row');
    const color = el('input');
    color.type = 'color';
    color.value = svcValue(id, 'color');
    const hex = el('code', 'small', svcValue(id, 'color'));
    color.addEventListener('input', () => (hex.textContent = color.value.toUpperCase()));
    color.addEventListener('change', () => {
      setSvc(id, 'color', color.value.toUpperCase());
      renderDesign();
    });
    const outline = el('label', 'check');
    const ocb = el('input');
    ocb.type = 'checkbox';
    ocb.checked = Boolean(svcValue(id, 'outline'));
    ocb.addEventListener('change', () => {
      setSvc(id, 'outline', ocb.checked);
      renderDesign();
    });
    outline.append(ocb, el('span', '', 'sam obrys'), tip('Obrys oznacza wariant lub uzupełnienie tej samej grupy (np. Kontynuacja leczenia przy recepcie, Terapeuta przy psychologu).'));
    crow.append(color, hex, outline);
    cf.append(swatches(svcValue(id, 'color'), (v) => setSvc(id, 'color', v)));
    const c = svcValue(id, 'color');
    const ratio = contrastWithWhite(c);
    if (/^#c0392b$/i.test(c)) crow.append(pill('czerwony jest tylko dla 112', 'warn'));
    else if (!ocb.checked && ratio < 4.5) crow.append(pill(`słaby kontrast z białym (${ratio.toFixed(1)}:1)${ratio < 3 ? ' — napis będzie ciemny' : ''}`, 'warn'));
    cf.append(crow);
    grid.append(cf);

    // Kolor plakietki z ceną: auto (odcień koloru kafelka) albo z palety / własny.
    const pf = el('div', 'field');
    pf.append(labelSpan('Kolor plakietki z ceną', '„Auto” — półprzezroczysty odcień koloru kafelka (domyślnie). Możesz też wybrać kolor z palety albo własny, np. jasną plakietkę na ciemnym kafelku.'));
    const pc = svcValue(id, 'priceColor') || '';
    const prow = el('div', 'row');
    const auto = el('button', `btn small${pc ? ' ghost' : ''}`, 'Auto');
    auto.type = 'button';
    auto.setAttribute('aria-pressed', String(!pc));
    auto.addEventListener('click', () => {
      setSvc(id, 'priceColor', '');
      renderDesign();
    });
    const pcol = el('input');
    pcol.type = 'color';
    pcol.value = pc || '#ffffff';
    pcol.title = 'Własny kolor plakietki';
    pcol.addEventListener('change', () => {
      setSvc(id, 'priceColor', pcol.value.toUpperCase());
      renderDesign();
    });
    prow.append(auto, pcol, el('code', 'small', pc || 'auto'));
    pf.append(prow, swatches(pc, (v) => setSvc(id, 'priceColor', v)));
    grid.append(pf);
    card.append(head, grid);
    box.append(card);
  }
}

// --- Wygląd kafelków: dopasowanie wysokości, bez przenoszenia liter, marginesy z symetrią ---
const SIDES = [['t', 'Góra'], ['b', 'Dół'], ['l', 'Lewo'], ['r', 'Prawo']];
const SYM_LABELS = { none: 'Bez symetrii', vertical: 'Pionowa (góra = dół)', horizontal: 'Pozioma (lewo = prawo)', both: 'Pełna (wszystkie równe)' };

function tilesNow() {
  const t = { ...DEFAULT_TILES, ...state.draft.tiles };
  t.padding = { ...DEFAULT_TILES.padding, ...(state.draft.tiles.padding || {}) };
  return t;
}

function setTiles(next) {
  state.draft.tiles = cleanTiles(next);
  renderTilesCfg();
  changed();
}

function renderTilesCfg() {
  const box = $('#tiles-cfg');
  box.textContent = '';
  const t = tilesNow();
  const head = el('div', 'row');
  head.append(el('span', 'muted small', 'Ustawienia dotyczą wszystkich kafelków w czacie. Podgląd obok pokazuje przykładowe kafelki w szerokości okna czatu.'), el('span', 'spacer'));
  if (Object.keys(state.draft.tiles).length) {
    const reset = el('button', 'btn ghost small', 'Przywróć domyślne');
    reset.type = 'button';
    reset.addEventListener('click', () => setTiles({}));
    head.append(pill('zmienione', 'ok'), reset);
  }
  const cols = el('div', 'tiles-cols');
  const form = el('div');
  const toggle = (key, label, hint) => {
    const l = el('label', 'check');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = Boolean(t[key]);
    cb.addEventListener('change', () => setTiles({ ...t, [key]: cb.checked }));
    l.append(cb, el('span', '', label), tip(hint));
    return l;
  };
  const checks = el('div', 'checks-col');
  form.append(checks);
  checks.append(
    toggle('fit', 'Dopasuj wysokość do zawartości', 'Kafelek bez ceny albo z krótkim tekstem jest niższy — czat zajmuje mniej miejsca w pionie. Wyłączone: wszystkie kafelki w rzędzie mają równą wysokość.'),
    toggle('singleFit', 'Pojedynczy kafelek dopasowany do treści', 'Gdy w odpowiedzi jest tylko jeden kafelek, nie jest wciśnięty w jedną trzecią szerokości: napis mieści się w jednej linii, a wysokość dopasowuje się do napisu i ceny (bez pustego miejsca). Przy kilku kafelkach decydują pozostałe ustawienia. Domyślnie włączone.'),
    toggle('shadow', 'Cienie pod kafelkami', 'Miękki cień w kolorze usługi pod każdym kafelkiem — kafelki „unoszą się” nad tłem. Wyłączone: kafelki płaskie. Domyślnie włączone.'),
    toggle('centerH', 'Wyśrodkuj w poziomie', 'Nazwa usługi i cena na środku szerokości kafelka. Wyłączone: do lewej.'),
    toggle('centerV', 'Wyśrodkuj w pionie', 'Nazwa usługi i cena na środku wysokości kafelka (widać, gdy kafelek jest wyższy niż jego treść). Wyłączone: nazwa u góry, cena na dole.'),
    toggle('pack', 'Równe odstępy w pionie', 'Kafelki są dosunięte do siebie w kolumnach — odstęp między nimi w pionie jest zawsze taki sam, bez pustych miejsc pod niższymi kafelkami. Najlepiej razem z „Dopasuj wysokość do zawartości”. Nie działa razem z „szerokością dopasowaną do tekstu” (tam odstępy są równe same z siebie).'),
    toggle('autoWidth', 'Szerokość dopasowana do tekstu', 'Kafelek jest tak szeroki jak jego napis — krótkie usługi („L4 online”) zajmują mniej miejsca i więcej mieści się w jednym rzędzie. Wyłączone: 3 równe kolumny.'),
    toggle('nobreak', 'Bez przenoszenia pojedynczych liter', 'Wyraz nie jest łamany w środku (np. „lekarsk-a”) — przechodzi w całości do nowej linii, a linie są wyrównane. Gdy najdłuższy wyraz się nie mieści, napis robi się odrobinę mniejszy.'),
  );
  // Symetria marginesów.
  const symF = el('label', 'field');
  const sym = el('select');
  for (const [k, v] of Object.entries(SYM_LABELS)) sym.append(option(k, v));
  sym.value = t.sym;
  sym.addEventListener('change', () => setTiles({ ...t, sym: sym.value }));
  symF.append(labelSpan('Symetria marginesów', 'Przy symetrii zmiana jednego suwaka ustawia też przeciwny (pionowa: góra i dół; pozioma: lewo i prawo; pełna: wszystkie cztery).'), sym);
  // Wielkość czcionki na kafelkach.
  const fsF = el('label', 'field');
  const fs = el('input');
  fs.type = 'range';
  fs.min = String(TILE_FONT_MIN);
  fs.max = String(TILE_FONT_MAX);
  fs.step = '0.5';
  fs.value = String(t.fontSize);
  const fsVal = el('code', 'small', `${t.fontSize} px`);
  fs.addEventListener('input', () => {
    fsVal.textContent = `${fs.value} px`;
    applyPreview({ ...t, fontSize: Number(fs.value) });
  });
  fs.addEventListener('change', () => setTiles({ ...t, fontSize: Number(fs.value) }));
  const fsLab = labelSpan('Wielkość czcionki ', `Wielkość nazwy usługi na kafelku (${TILE_FONT_MIN}–${TILE_FONT_MAX} px, domyślnie ${DEFAULT_TILES.fontSize} px). Cena jest proporcjonalnie mniejsza.`);
  fsLab.append(fsVal);
  fsF.append(fsLab, fs);
  form.append(fsF);
  // Wielkość ikon na kafelkach (domyślna = największa).
  const icF = el('label', 'field');
  const ic = el('input');
  ic.type = 'range';
  ic.min = String(TILE_ICON_MIN);
  ic.max = String(TILE_ICON_MAX);
  ic.step = '1';
  ic.value = String(t.iconSize);
  const icVal = el('code', 'small', `${t.iconSize} px`);
  ic.addEventListener('input', () => {
    icVal.textContent = `${ic.value} px`;
    applyPreview({ ...t, iconSize: Number(ic.value) });
  });
  ic.addEventListener('change', () => setTiles({ ...t, iconSize: Number(ic.value) }));
  const icLab = labelSpan('Wielkość ikon ', `Wielkość kwadracika z ikoną usługi (${TILE_ICON_MIN}–${TILE_ICON_MAX} px, domyślnie ${DEFAULT_TILES.iconSize} px). Ikona w środku zmienia się proporcjonalnie.`);
  icLab.append(icVal);
  icF.append(icLab, ic);
  form.append(icF);
  // Odległość ikony od nazwy usługi: automatycznie (nazwa i cena przy dolnej krawędzi) albo stała.
  const igF = el('div', 'field');
  const igAuto = el('label', 'check');
  const igAutoCb = el('input');
  igAutoCb.type = 'checkbox';
  igAutoCb.checked = !Number.isFinite(t.iconGap);
  igAuto.append(igAutoCb, el('span', '', 'automatycznie'));
  const ig = el('input');
  ig.type = 'range';
  ig.min = '0';
  ig.max = String(TILE_ICON_GAP_MAX);
  ig.step = '1';
  ig.value = String(Number.isFinite(t.iconGap) ? t.iconGap : 7);
  ig.disabled = igAutoCb.checked;
  const igVal = el('code', 'small', igAutoCb.checked ? 'auto' : `${ig.value} px`);
  ig.addEventListener('input', () => {
    igVal.textContent = `${ig.value} px`;
    applyPreview({ ...t, iconGap: Number(ig.value) });
  });
  ig.addEventListener('change', () => setTiles({ ...t, iconGap: Number(ig.value) }));
  igAutoCb.addEventListener('change', () => setTiles({ ...t, iconGap: igAutoCb.checked ? null : Number(ig.value) }));
  const igLab = labelSpan('Odległość ikony od napisu ', `Odstęp między ikoną a nazwą usługi pod nią (0–${TILE_ICON_GAP_MAX} px). „Automatycznie” (domyślnie): nazwa i cena są przy dolnej krawędzi kafelka, a odstęp wypełnia wolne miejsce. Stała odległość: nazwa tuż pod ikoną, cena na dole.`);
  igLab.append(igVal);
  igF.append(igLab, igAuto, ig);
  form.append(igF);
  form.append(symF);
  // Kolejność kafelków.
  const ordF = el('label', 'field');
  const ord = el('select');
  for (const [k, v] of Object.entries({ default: 'Domyślna (jak w ustawieniach przycisków)', priced: 'Najpierw kafelki z ceną', cheap: 'Od najtańszej usługi', expensive: 'Od najdroższej usługi' })) ord.append(option(k, v));
  ord.value = t.order || 'default';
  ord.addEventListener('change', () => setTiles({ ...t, order: ord.value }));
  ordF.append(labelSpan('Kolejność kafelków', 'Dotyczy kafelków usług w każdej odpowiedzi. Kafelki bez ceny (np. „Umów wizytę”) przy sortowaniu trafiają na koniec. Szare podpowiedzi („Jaki specjalista?”, „Cennik”, „Kontakt”) są zawsze na samym dole, pod kafelkami.'), ord);
  form.append(ordF);
  // Suwaki marginesów.
  const linked = (k) => {
    if (t.sym === 'both') return ['t', 'r', 'b', 'l'];
    if (t.sym === 'vertical' && (k === 't' || k === 'b')) return ['t', 'b'];
    if (t.sym === 'horizontal' && (k === 'l' || k === 'r')) return ['l', 'r'];
    return [k];
  };
  const sliders = el('div', 'pad-grid');
  for (const [k, label] of SIDES) {
    const f = el('label', 'field');
    const r = el('input');
    r.type = 'range';
    r.min = '0';
    r.max = String(TILE_PADDING_MAX);
    r.value = String(t.padding[k]);
    const val = el('code', 'small', `${t.padding[k]} px`);
    r.addEventListener('input', () => {
      val.textContent = `${r.value} px`;
      const p = { ...t.padding };
      for (const s of linked(k)) p[s] = Number(r.value);
      applyPreview({ ...t, padding: p });
    });
    r.addEventListener('change', () => {
      const p = { ...t.padding };
      for (const s of linked(k)) p[s] = Number(r.value);
      setTiles({ ...t, padding: p });
    });
    const lab = el('span', '', `${label} `);
    lab.append(val);
    f.append(lab, r);
    sliders.append(f);
  }
  form.append(sliders);

  // Podgląd — te same klasy i zmienne co w czacie.
  const preview = el('div', 'tile-preview');
  const sample = ['wizyta_umow', 'recepta', 'kontynuacja', 'umow_wizyte', 'l4', 'psycholog_terapeuta', 'skierowanie', 'trt', 'leki_psych'];
  for (const b of orderTiles(sample.map((id) => resolveButton(id)), t.order)) preview.append(previewButton(b.id));
  const applyPreview = (tt) => {
    applyTileStyle(preview, tt);
    requestAnimationFrame(() => layoutTiles(preview, tt));
  };
  applyPreview(t);
  cols.append(form, preview);
  box.append(head, cols);
}

// Paleta kolorów: kliknięcie próbki ustawia kolor (zaznaczona = bieżący).
function swatches(current, onPick) {
  const row = el('div', 'swatches');
  for (const c of PALETTE) {
    const b = el('button', `swatch${String(current).toUpperCase() === c ? ' on' : ''}`);
    b.type = 'button';
    b.title = c;
    b.setAttribute('aria-label', `Kolor ${c}`);
    b.style.background = c;
    b.addEventListener('click', () => {
      onPick(c);
      renderDesign();
    });
    row.append(b);
  }
  return row;
}

function renderCaseButtons() {
  const box = $('#btn-cases');
  box.textContent = '';
  const keys = Object.keys(CASE_BUTTONS).filter((k) => !TEXTS[k]?.locked);
  const choices = Object.keys(BUTTONS);
  for (const key of keys) {
    const list = state.draft.buttons[key] ? [...state.draft.buttons[key]] : [...CASE_BUTTONS[key]];
    const isChanged = Boolean(state.draft.buttons[key]);
    const card = el('article', `card${isChanged ? ' changed' : ''}`);
    const head = el('div', 'row');
    head.append(el('strong', '', TEXTS[key]?.label || key), el('code', 'muted small', key), el('span', 'spacer'));
    const save = (next) => {
      if (JSON.stringify(next) === JSON.stringify(CASE_BUTTONS[key])) delete state.draft.buttons[key];
      else state.draft.buttons[key] = next;
      renderDesign();
      changed();
    };
    if (isChanged) {
      head.append(pill('zmienione', 'ok'));
      const reset = el('button', 'btn ghost small', 'Przywróć domyślne');
      reset.type = 'button';
      reset.addEventListener('click', () => save([...CASE_BUTTONS[key]]));
      head.append(reset);
    }
    const preview = el('div', 'pv-row');
    list.forEach((e) => preview.append(previewButton(e)));
    // Ostrzeżenie: sąsiednie kafelki w tym samym kolorze.
    const tilesR = list.map((e) => resolveButton(e)).filter((b) => b?.tile);
    const clash = tilesR.some((b, i) => i && b.color === tilesR[i - 1].color && !b.outline && !tilesR[i - 1].outline);
    const rows = el('div', 'btn-rows');
    list.forEach((entry, i) => {
      const [id, custom] = entry.split('|');
      const r = el('div', 'row btn-row');
      const sel = el('select');
      for (const c of choices) sel.append(option(c, buttonName(c)));
      sel.value = id;
      sel.addEventListener('change', () => save(list.map((x, j) => (j === i ? (custom ? `${sel.value}|${custom}` : sel.value) : x))));
      const lab = el('input');
      lab.type = 'text';
      lab.maxLength = 60;
      lab.placeholder = 'własna etykieta (opcjonalnie)';
      lab.value = custom || '';
      lab.addEventListener('change', () => save(list.map((x, j) => (j === i ? (lab.value.trim() ? `${id}|${lab.value.trim().replace(/\|/g, '')}` : id) : x))));
      const mk = (txt, title, fn, dis) => {
        const b = el('button', 'btn ghost small', txt);
        b.type = 'button';
        b.title = title;
        b.disabled = dis;
        b.addEventListener('click', fn);
        return b;
      };
      const swap = (a, b) => {
        const n = [...list];
        [n[a], n[b]] = [n[b], n[a]];
        save(n);
      };
      r.append(sel, lab, mk('↑', 'Wyżej', () => swap(i, i - 1), i === 0), mk('↓', 'Niżej', () => swap(i, i + 1), i === list.length - 1), mk('✕', 'Usuń', () => save(list.filter((_, j) => j !== i)), list.length <= 1));
      rows.append(r);
    });
    const add = el('select');
    add.append(option('', '+ Dodaj przycisk…'));
    for (const c of choices) add.append(option(c, buttonName(c)));
    add.addEventListener('change', () => add.value && save([...list, add.value]));
    const details = el('details');
    details.open = isChanged;
    details.append(el('summary', '', 'Zmień przyciski'), rows, add);
    card.append(head, preview);
    if (clash) card.append(el('p', 'warn-text small', 'Sąsiednie kafelki mają ten sam kolor — zmień kolejność albo kolor usługi.'));
    card.append(details);
    box.append(card);
  }
}

function buttonName(id) {
  const b = BUTTONS[id];
  if (b.svc) return `Usługa: ${b.label || SERVICES[b.svc].label}${b.label ? ` (${SERVICES[b.svc].label})` : ''}`;
  if (b.ask) return `Pytanie w czacie: ${b.label}`;
  return `Link: ${b.label || id}`;
}


// =============================================================================
// Strona i wygląd — kontakt, imię konsultantki, napisy, wygląd czatu, adresy zakładek.
// W ustawieniach (site, pages) zapisujemy tylko zmiany względem wartości domyślnych.
// =============================================================================

const SITE_GROUPS = [
  ['Kontakt', 'Trafia do odpowiedzi asystentki (np. „Kontakt”), do przycisku „Zadzwoń” i do kontroli strony.', [
    ['phone', 'Telefon infolinii'],
    ['email', 'E-mail'],
    ['hours', 'Godziny infolinii', 'Format jak na stronie, np. „pon–pt 8:00–20:00, sob–niedz 9:00–18:00” — kontrola strony sprawdza godziny w tym formacie.'],
  ]],
  ['Konsultantka i napisy', 'Imię konsultantki zmienia się wszędzie: w nagłówku, w powitaniu i w odpowiedziach.', [
    ['title', 'Nazwa w nagłówku czatu'],
    ['assistant', 'Imię konsultantki'],
    ['assistantWith', 'Imię w narzędniku („rozmowa z …”)'],
    ['introTitle', 'Tytuł ekranu powitalnego'],
    ['introLead', 'Tekst pod tytułem', '{asystentka_z} zostanie zastąpione imieniem w narzędniku (np. „Iloną”).'],
    ['placeholder', 'Podpowiedź w polu wiadomości'],
  ]],
];

function setSite(key, value) {
  const def = DEFAULT_SITE[key];
  if (value === '' || value === def || value === undefined || value === false) delete state.draft.site[key];
  else state.draft.site[key] = value;
  changed();
}

function renderSiteCfg() {
  const box = $('#sitecfg-list');
  box.textContent = '';
  for (const [title, hint, fields] of SITE_GROUPS) {
    const card = el('article', 'card');
    card.append(el('h3', '', title), el('p', 'muted small', hint));
    const grid = el('div', 'svc-grid');
    for (const [key, label, tipText] of fields) {
      const f = el('label', 'field');
      const input = el('input');
      input.type = 'text';
      input.maxLength = SITE_FIELDS[key];
      input.value = state.draft.site[key] || '';
      input.placeholder = DEFAULT_SITE[key];
      input.addEventListener('change', () => setSite(key, input.value.trim()));
      f.append(labelSpan(label, tipText), input);
      grid.append(f);
    }
    card.append(grid);
    box.append(card);
  }

  // Wygląd okna czatu.
  const look = el('article', 'card');
  look.append(el('h3', '', 'Wygląd okna czatu'));
  const g = el('div', 'svc-grid');
  const cf = el('div', 'field');
  cf.append(labelSpan('Kolor przewodni', 'Kolor przycisku czatu, przycisku „Wyślij” i dymków pacjenta.'));
  const crow = el('div', 'row');
  const color = el('input');
  color.type = 'color';
  color.value = state.draft.site.accent || DEFAULT_SITE.accent;
  color.addEventListener('change', () => setSite('accent', color.value.toLowerCase()));
  crow.append(color, el('code', 'small', color.value));
  cf.append(crow);
  const pf = el('label', 'field');
  const pos = el('select');
  pos.append(option('right', 'prawa strona ekranu'), option('left', 'lewa strona ekranu'));
  pos.value = state.draft.site.position || 'right';
  pos.addEventListener('change', () => setSite('position', pos.value));
  pf.append(labelSpan('Położenie przycisku czatu', 'Lewa strona — gdy na stronie jest już inny czat w prawym rogu.'), pos);
  const of = el('label', 'check');
  const ocb = el('input');
  ocb.type = 'checkbox';
  ocb.checked = Boolean(state.draft.site.autoOpen);
  ocb.addEventListener('change', () => setSite('autoOpen', ocb.checked));
  of.append(ocb, el('span', '', 'Czat otwiera się sam po wejściu na stronę'));
  g.append(cf, pf, of);
  look.append(g);
  // Obrazy: logo na ekranie powitalnym i miniatura przy imieniu.
  const imgs = el('div', 'svc-grid');
  for (const [key, label, def] of [['logo', 'Logo na ekranie powitalnym', '../chat/img/logo.png'], ['avatar', 'Miniatura przy imieniu konsultantki', '../chat/img/avatar.png']]) {
    const f = el('div', 'field');
    f.append(labelSpan(label, 'PNG, JPG lub WebP, do ok. 150 KB. Obraz zapisuje się w ustawieniach.'));
    const img = el('img', 'img-preview');
    img.src = state.draft.site[key] || def;
    img.alt = '';
    const file = el('input');
    file.type = 'file';
    file.accept = 'image/png,image/jpeg,image/webp';
    file.addEventListener('change', () => {
      const fl = file.files[0];
      if (!fl) return;
      if (!/^image\/(png|jpeg|webp)$/.test(fl.type)) return toast('Dozwolone są tylko obrazy PNG, JPG i WebP.', true);
      const r = new FileReader();
      r.onload = () => {
        if (String(r.result).length > IMAGE_MAX_CHARS) return toast('Obraz jest za duży — zmniejsz go do ok. 150 KB.', true);
        setSite(key, String(r.result));
        renderSiteCfg();
      };
      r.readAsDataURL(fl);
    });
    const reset = el('button', 'btn ghost small', 'Przywróć domyślny');
    reset.type = 'button';
    reset.disabled = !state.draft.site[key];
    reset.addEventListener('click', () => {
      setSite(key, '');
      renderSiteCfg();
    });
    const row = el('div', 'row');
    row.append(img, file, reset);
    f.append(row);
    imgs.append(f);
  }
  look.append(imgs);
  box.append(look);

  // Adresy zakładek strony.
  const pages = el('article', 'card');
  pages.append(el('h3', '', 'Adresy zakładek strony'), el('p', 'muted small', 'Gdy na stronie kliniki zmieni się adres podstrony (kontrola strony pokaże zepsuty link), wpisz nowy adres. Tylko adresy https://.'));
  const pg = el('div', 'svc-grid');
  for (const [k, p] of Object.entries(DEFAULT_PAGES)) {
    if (k === 'phone') continue;
    const f = el('label', 'field');
    const input = el('input');
    input.type = 'url';
    input.value = state.draft.pages[k] || '';
    input.placeholder = p.url;
    input.addEventListener('change', () => {
      const v = input.value.trim();
      if (!v || v === p.url) delete state.draft.pages[k];
      else if (/^https:\/\/[^\s"'<>]+$/i.test(v)) state.draft.pages[k] = v;
      else {
        toast('Adres musi zaczynać się od https://', true);
        input.value = state.draft.pages[k] || '';
        return;
      }
      changed();
    });
    f.append(el('span', '', p.label), input);
    pg.append(f);
  }
  pages.append(pg);
  box.append(pages);
}

// =============================================================================
// Komunikaty okresowe
// =============================================================================

$('#notice-add').addEventListener('click', () => {
  state.draft.notices.push({ id: `n${Date.now().toString(36)}`, text: '', active: true });
  renderNotices();
});

function noticeState(n) {
  const day = new Date().toISOString().slice(0, 10);
  if (n.active === false) return ['wyłączony', ''];
  if (n.from && day < n.from) return ['zaplanowany', 'warn'];
  if (n.to && day > n.to) return ['wygasł', ''];
  return ['widoczny teraz', 'ok'];
}

function renderNotices() {
  const box = $('#notices-list');
  box.textContent = '';
  if (!state.draft.notices.length) box.append(el('p', 'muted', 'Brak komunikatów. Kliknij „+ Dodaj komunikat”.'));
  state.draft.notices.forEach((n, i) => {
    const card = el('article', 'card');
    const head = el('div', 'row');
    const [label, kind] = noticeState(n);
    head.append(el('strong', '', `Komunikat ${i + 1}`), pill(label, kind), el('span', 'spacer'));
    const del = el('button', 'btn ghost small', 'Usuń');
    del.type = 'button';
    del.addEventListener('click', () => {
      state.draft.notices.splice(i, 1);
      renderNotices();
      changed();
    });
    head.append(del);
    const ta = textArea('Treść', n.text, (v) => {
      n.text = v;
      changed();
    }, { rows: 2, max: 300, placeholder: 'np. 24–26.12 infolinia nieczynna — konsultacje online działają bez zmian.' });
    const row = el('div', 'row');
    for (const [k, l] of [['from', 'Od'], ['to', 'Do']]) {
      const f = el('label', 'field');
      const d = el('input');
      d.type = 'date';
      d.value = n[k] || '';
      d.addEventListener('change', () => {
        if (d.value) n[k] = d.value;
        else delete n[k];
        renderNotices();
        changed();
      });
      f.append(el('span', '', l), d);
      row.append(f);
    }
    const act = el('label', 'check');
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = n.active !== false;
    cb.addEventListener('change', () => {
      n.active = cb.checked;
      renderNotices();
      changed();
    });
    act.append(cb, el('span', '', 'włączony'));
    row.append(act);
    card.append(head, ta, row);
    box.append(card);
  });
}

// =============================================================================
// Tematy — słowa kluczowe i przyciski dodatkowe
// =============================================================================

$('#topics-search').addEventListener('input', renderTopics);
$('#topics-only').addEventListener('change', renderTopics);
$('#topics-test-btn').addEventListener('click', runTopicsTest);
$('#topics-test').addEventListener('keydown', (e) => e.key === 'Enter' && runTopicsTest());

async function runTopicsTest() {
  const q = $('#topics-test').value.trim();
  const out = $('#topics-test-out');
  out.textContent = '';
  if (!q) return;
  setPanelConfig(state.draft); // podgląd z niezapisanymi zmianami
  const r = await respond(botEngine, q, [], {});
  out.append(pill(CASE_LABELS[r.case] || r.case || '—'), el('strong', '', ` ${intentLabel(r.intent, state.draft.rules)}`));
  out.append(el('p', 'small', r.text));
  const pv = el('div', 'pv-row');
  for (const l of r.links || []) {
    const b = el('span', l.tile ? `pv-tile${l.outline ? ' outline' : ''}` : 'pv-link');
    if (l.color) b.style.setProperty('--k', l.color);
    b.append(el('span', 'pv-name', l.label));
    pv.append(b);
  }
  out.append(pv);
}

function kwState(id) {
  return state.draft.keywords[id] || { add: [], remove: [] };
}
function setKw(id, next) {
  if (next.add.length || next.remove.length) state.draft.keywords[id] = next;
  else delete state.draft.keywords[id];
  renderTopics();
  changed();
}

// Słowa alarmowe A (112) i B (kryzys) — zmiany względem list z chat/core/safety.js.
const ALARM_GROUPS = [
  ['B', 'B — kryzys psychiczny, myśli samobójcze', 'np. nie chce zyc, samoboj*'],
  ['A', 'A — zagrożenie życia (objawy, zatrucie, przedawkowanie, wypadek)', 'np. za duzo narkotyk*, =polknal*'],
];
function setAlarm(key, next) {
  if (next.add.length || next.remove.length) state.draft.alarms[key] = next;
  else delete state.draft.alarms[key];
  renderAlarms();
  changed();
}
function renderAlarms() {
  const box = $('#alarms-list');
  box.textContent = '';
  if (!state.draft.alarms) state.draft.alarms = {};
  for (const [key, title, example] of ALARM_GROUPS) {
    const defaults = DEFAULT_ALARM_PHRASES[key];
    const cur = state.draft.alarms[key] || { add: [], remove: [] };
    const isChanged = Boolean(state.draft.alarms[key]);
    const card = el('article', `card${isChanged ? ' changed' : ''}`);
    const head = el('div', 'row');
    head.append(pill(key, 'safety'), el('strong', '', title), el('span', 'spacer'));
    if (isChanged) {
      const reset = el('button', 'btn ghost small', 'Przywróć domyślne');
      reset.type = 'button';
      reset.addEventListener('click', () => setAlarm(key, { add: [], remove: [] }));
      head.append(pill('zmieniony', 'ok'), reset);
    }
    const chips = el('div', 'kw-chips');
    for (const w of defaults) {
      const removed = cur.remove.includes(w);
      const c = el('button', `kw${removed ? ' removed' : ''}`, w);
      c.type = 'button';
      c.title = removed ? 'Przywróć tę frazę' : 'Wyłącz tę frazę';
      c.addEventListener('click', () => {
        if (!removed && !confirm(`Wyłączyć frazę alarmową „${w}”?\n\nWiadomości z tą frazą przestaną uruchamiać kartę z 112. Zmianę powinien zatwierdzić lekarz.`)) return;
        setAlarm(key, { add: cur.add, remove: removed ? cur.remove.filter((x) => x !== w) : [...cur.remove, w] });
      });
      chips.append(c);
    }
    for (const w of cur.add) {
      const c = el('button', 'kw added', w);
      c.type = 'button';
      c.title = 'Usuń dodaną frazę';
      c.addEventListener('click', () => setAlarm(key, { add: cur.add.filter((x) => x !== w), remove: cur.remove }));
      chips.append(c);
    }
    const addRow = el('div', 'row');
    const input = el('input');
    input.type = 'text';
    input.placeholder = `Dodaj frazy — po przecinku, ${example}`;
    input.style.flex = '1';
    const btn = el('button', 'btn ghost small', 'Dodaj');
    btn.type = 'button';
    const doAdd = () => {
      const words = input.value.split(',').map(cleanAlarmPhrase).filter((w) => w && !defaults.includes(w) && !cur.add.includes(w));
      if (words.length) setAlarm(key, { add: [...cur.add, ...words], remove: cur.remove });
    };
    btn.addEventListener('click', doAdd);
    input.addEventListener('keydown', (e) => e.key === 'Enter' && doAdd());
    addRow.append(input, btn);
    const details = el('details');
    details.open = isChanged;
    const active = defaults.length - cur.remove.length + cur.add.length;
    details.append(el('summary', '', `${active} fraz${cur.remove.length ? ` · ${cur.remove.length} wyłączonych` : ''}${cur.add.length ? ` · ${cur.add.length} dodanych` : ''}`), chips, addRow);
    card.append(head, details);
    box.append(card);
  }
}

function renderTopics() {
  renderAlarms();
  const box = $('#topics-list');
  box.textContent = '';
  const q = normalize($('#topics-search').value);
  const only = $('#topics-only').checked;
  const order = ['I', 'J', 'C', 'F', 'E', 'G', 'H', 'K', 'D', 'M', 'L'];
  const list = [...INTENTS].sort((a, b) => order.indexOf(a.case) - order.indexOf(b.case));
  for (const intent of list) {
    const id = intent.id;
    const kw = kwState(id);
    const isChanged = Boolean(state.draft.keywords[id] || state.draft.topics[id]);
    const name = INTENT_LABELS[id] || id;
    const all = [...DEFAULT_KEYWORDS[id], ...kw.add];
    if (only && !isChanged) continue;
    if (q && !normalize(`${name} ${id} ${all.join(' ')}`).includes(q)) continue;
    const card = el('article', `card${isChanged ? ' changed' : ''}`);
    const head = el('div', 'row');
    head.append(pill(intent.case), el('strong', '', name), el('code', 'muted small', id), el('span', 'spacer'));
    if (isChanged) {
      const reset = el('button', 'btn ghost small', 'Przywróć domyślne');
      reset.type = 'button';
      reset.addEventListener('click', () => {
        delete state.draft.keywords[id];
        delete state.draft.topics[id];
        renderTopics();
        changed();
      });
      head.append(pill('zmieniony', 'ok'), reset);
    }
    const chips = el('div', 'kw-chips');
    for (const w of DEFAULT_KEYWORDS[id]) {
      const removed = kw.remove.includes(w);
      const c = el('button', `kw${removed ? ' removed' : ''}`, w);
      c.type = 'button';
      c.title = removed ? 'Przywróć to słowo' : 'Usuń to słowo';
      c.addEventListener('click', () => setKw(id, { add: kw.add, remove: removed ? kw.remove.filter((x) => x !== w) : [...kw.remove, w] }));
      chips.append(c);
    }
    for (const w of kw.add) {
      const c = el('button', 'kw added', w);
      c.type = 'button';
      c.title = 'Usuń dodane słowo';
      c.addEventListener('click', () => setKw(id, { add: kw.add.filter((x) => x !== w), remove: kw.remove }));
      chips.append(c);
    }
    const addRow = el('div', 'row');
    const input = el('input');
    input.type = 'text';
    input.placeholder = 'Dodaj słowa — po przecinku, np. rw* kulszow*, ischias*  (gwiazdka = dowolna końcówka: rwa, rwę, rwy…)';
    input.style.flex = '1';
    const btn = el('button', 'btn ghost small', 'Dodaj');
    btn.type = 'button';
    const doAdd = () => {
      const words = input.value.split(',').map(cleanKeyword).filter((w) => w && !all.includes(w));
      if (words.length) setKw(id, { add: [...kw.add, ...words], remove: kw.remove });
    };
    btn.addEventListener('click', doAdd);
    input.addEventListener('keydown', (e) => e.key === 'Enter' && doAdd());
    addRow.append(input, btn);
    const details = el('details');
    details.open = isChanged || Boolean(q);
    details.append(el('summary', '', `${all.length - kw.remove.length} słów kluczowych${intent.extras || DEFAULT_EXTRAS[id].length ? ' · przyciski dodatkowe' : ''}`), chips, addRow);

    // Przyciski dodatkowe (specjalista, informacje) — tylko C i D.
    if (EXTRAS_CASES.includes(intent.case)) {
      const ex = state.draft.topics[id]?.extras || [...DEFAULT_EXTRAS[id]];
      const exBox = el('div', 'field');
      exBox.append(labelSpan('Przyciski dodatkowe tego tematu', 'Pokazywane pod podstawowymi przyciskami odpowiedzi, np. „wysypka” → Dermatologia online.'));
      const pv = el('div', 'pv-row');
      const saveEx = (next) => {
        if (JSON.stringify(next) === JSON.stringify(DEFAULT_EXTRAS[id])) delete state.draft.topics[id];
        else state.draft.topics[id] = { extras: next };
        renderTopics();
        changed();
      };
      ex.forEach((b, i) => {
        const wrap = el('span', 'ex-item');
        wrap.append(previewButton(b));
        const x = el('button', 'btn ghost small', '✕');
        x.type = 'button';
        x.title = 'Usuń';
        x.addEventListener('click', () => saveEx(ex.filter((_, j) => j !== i)));
        wrap.append(x);
        pv.append(wrap);
      });
      const add = el('select');
      add.append(option('', '+ Dodaj przycisk…'));
      for (const c of Object.keys(BUTTONS)) if (!ex.includes(c)) add.append(option(c, buttonName(c)));
      add.addEventListener('change', () => add.value && saveEx([...ex, add.value]));
      exBox.append(pv, add);
      details.append(exBox);
    }
    card.append(head, details);
    box.append(card);
  }
  if (!box.children.length) box.append(el('p', 'muted center', 'Nic nie pasuje do wyszukiwania.'));
}

// =============================================================================
// 5. Rozmowy
// =============================================================================

['#logs-days'].forEach((s) => $(s).addEventListener('change', loadLogs));
['#logs-filter', '#logs-search'].forEach((s) => $(s).addEventListener('input', renderLogs));
$('#logs-refresh').addEventListener('click', loadLogs);

async function loadLogs() {
  if (!state.api) return;
  try {
    state.logs = await state.api.getLogs(Number($('#logs-days').value));
  } catch (err) {
    state.logs = [];
    toast(`Nie wczytano rozmów: ${err.message}`, true);
  }
  renderLogs();
}

function filteredLogs() {
  const f = $('#logs-filter').value;
  const q = $('#logs-search').value.trim().toLowerCase();
  return state.logs.filter((l) => {
    if (f === 'unanswered' && !isUnanswered(l.intent)) return false;
    if (f === 'custom' && l.source !== 'custom') return false;
    if (f === 'safety' && l.source !== 'safety') return false;
    if (f === 'text' && !l.question) return false;
    if (q && !(l.question || '').toLowerCase().includes(q)) return false;
    return true;
  });
}

function renderLogs() {
  const all = state.logs;
  const stats = $('#logs-stats');
  stats.textContent = '';
  const sessions = new Set(all.map((l) => l.session).filter(Boolean)).size;
  const unanswered = all.filter((l) => isUnanswered(l.intent)).length;
  const safety = all.filter((l) => l.source === 'safety').length;
  const consent = all.filter((l) => l.consent).length;
  const pct = (n) => (all.length ? `${Math.round((n / all.length) * 100)}%` : '—');
  stats.append(
    statTile('Rozmowy', sessions || '—', '', 'Ilu pacjentów rozpoczęło rozmowę (jedna rozmowa = jedno okno czatu).'),
    statTile('Pytania', all.length || '—', '', 'Łączna liczba pytań zadanych asystentce w wybranym okresie.'),
    statTile('Bez odpowiedzi', `${unanswered} · ${pct(unanswered)}`, unanswered ? 'warn' : '', 'Pytania, których asystentka nie rozpoznała. Im mniej, tym lepiej — dodawaj dla nich własne odpowiedzi.'),
    statTile('Stany nagłe', safety, safety ? 'danger' : '', 'Ile razy asystentka wykryła możliwy stan nagły i skierowała pod 112 lub do telefonu zaufania.'),
    statTile('Ze zgodą na treść', `${consent} · ${pct(consent)}`, '', 'Pytania pacjentów, którzy zgodzili się na zapis treści (poziom 2 lub 3).'),
  );

  // Najczęstsze tematy.
  const topics = $('#logs-topics');
  topics.textContent = '';
  const counts = {};
  for (const l of all) counts[l.intent || '—'] = (counts[l.intent || '—'] || 0) + 1;
  const top = Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 10);
  const th = el('h3', '', 'Najczęstsze tematy');
  th.append(tip('O co pacjenci pytają najczęściej. Pomarańczowy pasek = pytania bez odpowiedzi.'));
  topics.append(th);
  if (!top.length) topics.append(el('p', 'muted small', 'Brak danych w wybranym okresie.'));
  const max = top[0]?.[1] || 1;
  for (const [intent, n] of top) {
    const row = el('div', 'bar-row');
    const bar = el('div', 'bar');
    const fill = el('span');
    fill.style.width = `${(n / max) * 100}%`;
    if (isUnanswered(intent)) fill.classList.add('warn');
    bar.append(fill);
    row.append(el('span', 'bar-label', intentLabel(intent, state.draft.rules)), bar, el('span', 'bar-n', String(n)));
    topics.append(row);
  }

  // Tabela.
  const body = $('#logs-body');
  body.textContent = '';
  const rows = filteredLogs();
  const empty = $('#logs-empty');
  empty.hidden = rows.length > 0;
  empty.textContent =
    state.api?.kind === 'file'
      ? 'Przy źródle „plik” rozmowy nie są zapisywane — rejestr wymaga serwera panelu (bazy).'
      : state.draft.logging.level === 0 && !all.length
      ? 'Rejestracja jest wyłączona — włącz ją w zakładce „Rejestracja rozmów”.'
      : 'Brak rozmów spełniających kryteria.';
  for (const l of rows.slice(0, 500)) {
    const tr = el('tr');
    if (isUnanswered(l.intent)) tr.classList.add('unanswered');
    if (l.source === 'safety') tr.classList.add('safety');
    tr.append(
      el('td', 'nowrap', new Date(l.ts).toLocaleString('pl-PL', { dateStyle: 'short', timeStyle: 'short' })),
      el(
        'td',
        'nowrap',
        SOURCE_LABELS[l.source || 'engine'] || l.source,
      ),
      el('td', '', `${l.case && l.case !== 'custom' ? `${l.case} · ` : ''}${intentLabel(l.intent, state.draft.rules)}${l.button ? ` → „${l.button}”` : ''}`),
      el('td', 'q', l.question || (l.source === 'click' ? '—' : l.case === 'B' ? 'nie zapisujemy (kryzys)' : l.consent ? '—' : 'bez zgody')),
      el('td', 'a', l.answer ? truncate(l.answer, 140) : '—'),
    );
    const act = el('td', 'nowrap');
    if (l.question && (!l.source || l.source === 'engine')) {
      const b = el('button', 'btn ghost small', '+ Odpowiedź');
      b.type = 'button';
      b.title = 'Utwórz własną odpowiedź z tym pytaniem jako frazą';
      b.addEventListener('click', () => addRule(l.question.toLowerCase()));
      act.append(b);
    }
    tr.append(act);
    if (l.answer) tr.querySelector('.a').title = l.answer;
    body.append(tr);
  }
}

$('#logs-csv').addEventListener('click', () => {
  const rows = filteredLogs();
  if (!rows.length) return toast('Brak danych do eksportu.', true);
  const head = ['data', 'silnik', 'wersja', 'temat', 'id_tematu', 'zrodlo', 'zgoda', 'pytanie', 'odpowiedz', 'rozmowa'];
  const lines = [head.join(';')].concat(
    rows.map((l) =>
      [
        new Date(l.ts).toISOString(),
        l.variant,
        l.version,
        intentLabel(l.intent, state.draft.rules),
        l.intent,
        l.source,
        l.consent ? 'tak' : 'nie',
        l.question || '',
        l.answer || '',
        l.session,
      ].map(csvCell).join(';'),
    ),
  );
  // BOM, żeby Excel poprawnie pokazał polskie znaki.
  download(`rozmowy-${dateStamp()}.csv`, '﻿' + lines.join('\r\n'), 'text/csv;charset=utf-8');
});

let deleteArmed = false;
$('#logs-delete').addEventListener('click', async () => {
  const btn = $('#logs-delete');
  if (!deleteArmed) {
    deleteArmed = true;
    btn.textContent = 'Na pewno? Kliknij ponownie';
    setTimeout(() => {
      deleteArmed = false;
      btn.textContent = 'Usuń wszystkie';
    }, 4000);
    return;
  }
  deleteArmed = false;
  btn.textContent = 'Usuń wszystkie';
  try {
    await state.api.deleteLogs();
    toast('Usunięto wszystkie zapisane rozmowy.');
    loadLogs();
  } catch (err) {
    toast(`Nie usunięto: ${err.message}`, true);
  }
});

// =============================================================================
// 6. Kontrola strony
// =============================================================================

async function loadSiteCheck() {
  try {
    state.siteReport = await state.api.getSiteCheck();
  } catch {
    state.siteReport = null;
  }
  renderSite();
}

$('#site-run').addEventListener('click', async () => {
  const btn = $('#site-run');
  btn.disabled = true;
  btn.textContent = 'Sprawdzam… (do minuty)';
  try {
    state.siteReport = await state.api.runSiteCheck(sanitizeConfig(state.saved));
    toast(state.siteReport.ok ? 'Kontrola zakończona — wszystko w porządku.' : 'Kontrola zakończona — są rzeczy do sprawdzenia.', !state.siteReport.ok);
  } catch (err) {
    toast(`Nie udało się sprawdzić: ${err.message}`, true);
  } finally {
    btn.disabled = false;
    btn.textContent = 'Sprawdź teraz';
    renderSite();
  }
});

// Podpowiedź, gdzie poprawić link — zależnie od tego, gdzie jest używany.
function fixHint(where) {
  const w = where.join(' ');
  const hints = [];
  if (w.includes('Własna odpowiedź')) hints.push('popraw link w zakładce „Własne odpowiedzi”');
  if (w.includes('Zmieniona odpowiedź')) hints.push('popraw link w „Odpowiedzi wbudowane” (pole linków)');
  if (/Odpowiedź:|Zakładka:/.test(w)) hints.push('zmień link w „Odpowiedzi wbudowane” → „Zmień też linki” albo na stałe w chat/core/knowledge.js');
  return hints.length ? `Jak poprawić: ${hints.join('; ')}.` : '';
}

function renderSite() {
  const r = state.siteReport;
  $('#site-auto').textContent =
    state.api?.kind === 'remote'
      ? 'Serwer panelu sprawdza stronę automatycznie codziennie rano. Dodatkowo GitHub co rano wysyła e-mail, jeśli coś jest nie tak.'
      : 'W trybie lokalnym kontrola działa po kliknięciu „Sprawdź teraz”. Automatycznie co rano sprawdza ją GitHub (e-mail przy błędzie) i — po wdrożeniu — serwer panelu.';
  const count = $('#site-count');
  count.textContent = r && !r.ok ? (r.summary.unreachable ? '!' : String(r.summary.errors + r.summary.factsMissing)) : '';
  ['#site-stats', '#site-problems', '#site-facts', '#site-changes', '#site-body'].forEach((s) => ($(s).textContent = ''));
  $('#site-when').textContent = r ? `Ostatnio: ${new Date(r.checkedAt).toLocaleString('pl-PL')}` : 'Jeszcze nie sprawdzano.';
  $('#site-all').hidden = !r;
  $('#site-facts').hidden = !r;
  $('#site-changes').hidden = !r;
  if (!r) return;

  const s = r.summary;
  $('#site-stats').append(
    statTile('Linki działające', `${s.links - s.errors - s.warnings} / ${s.links}`, '', 'Linki z odpowiedzi asystentki, które otwierają właściwą stronę.'),
    statTile('Błędy', s.errors, s.errors ? 'danger' : '', 'Linki prowadzące do nieistniejących lub niedziałających stron. Pacjent trafi na błąd — popraw je jak najszybciej.'),
    statTile('Ostrzeżenia', s.warnings, s.warnings ? 'warn' : '', 'Linki działają, ale przekierowują gdzie indziej albo brakuje na stronie wskazanej sekcji. Warto sprawdzić.'),
    statTile('Brakujące fakty', s.factsMissing, s.factsMissing ? 'danger' : '', 'Ceny, telefon lub godziny, których nie znaleziono na stronie — możliwe, że klinika je zmieniła.'),
    statTile('Zmienione strony', s.changed, s.changed ? 'warn' : '', 'Strony, których treść zmieniła się od poprzedniego sprawdzenia. Przejrzyj je, czy odpowiedzi są nadal aktualne.'),
  );

  // Do poprawienia
  const problems = r.links.filter((l) => l.level === 'error' || l.level === 'warn');
  const box = $('#site-problems');
  if (s.unreachable) {
    const n = el('div', 'notice warn');
    n.append(
      el('strong', '', 'Nie udało się połączyć ze stroną kliniki. '),
      el('span', '', 'Żadna podstrona nie odpowiedziała — sprawdź połączenie z internetem albo czy strona lekarzeiterapeuci.pl działa, i spróbuj ponownie za chwilę.'),
    );
    box.append(n);
  } else if (problems.length) {
    const h = el('h3', 'group', 'Do sprawdzenia');
    box.append(h);
    for (const l of problems) {
      const card = el('article', `card problem ${l.level}`);
      const head = el('div', 'row');
      head.append(pill(l.level === 'error' ? 'błąd' : 'uwaga', l.level === 'error' ? 'safety' : 'warn'));
      const a = el('a', 'url', l.url);
      a.href = l.url;
      a.target = '_blank';
      a.rel = 'noopener';
      head.append(a);
      card.append(head, el('p', '', l.problem), el('p', 'muted small', `Używany w: ${l.where.join(' · ')}`));
      const hint = fixHint(l.where);
      if (hint) card.append(el('p', 'small hint', hint));
      box.append(card);
    }
  } else {
    box.append(el('div', 'notice', 'Wszystkie linki w odpowiedziach działają.'));
  }

  // Fakty
  const facts = $('#site-facts');
  const fh = el('h3', '', 'Fakty ze strony');
  fh.append(tip('Ceny, telefon i godziny, które asystentka podaje pacjentom. Lista powstaje z bieżących ustawień: telefon, e-mail i godziny z zakładki „Strona i wygląd”, ceny z „Usługi i przyciski”.'));
  facts.append(fh);
  for (const f of r.facts) {
    const row = el('div', `fact ${f.state}`);
    row.append(el('span', 'fact-icon', f.state === 'ok' ? '✓' : f.state === 'missing' ? '✗' : '?'), el('span', '', f.label));
    if (f.note) row.append(el('span', 'muted small', ` — ${f.note}`));
    facts.append(row);
  }

  // Zmiany
  const ch = $('#site-changes');
  const chh = el('h3', '', 'Zmiany na stronie');
  chh.append(tip('Porównanie z poprzednim sprawdzeniem. Zmiana nie musi oznaczać problemu — przejrzyj stronę i sprawdź, czy odpowiedzi asystentki są nadal aktualne.'));
  ch.append(chh);
  if (!r.changes.length) ch.append(el('p', 'muted small', 'Brak zmian od poprzedniego sprawdzenia (albo to pierwsze sprawdzenie).'));
  for (const c of r.changes) {
    const row = el('p', 'small');
    const a = el('a', '', c.title);
    a.href = c.url;
    a.target = '_blank';
    a.rel = 'noopener';
    row.append(a, el('span', 'muted', ` — zmieniona od ${new Date(c.since).toLocaleString('pl-PL')}`));
    ch.append(row);
  }

  // Wszystkie linki
  const body = $('#site-body');
  for (const l of r.links) {
    const tr = el('tr');
    tr.append(
      el('td', 'nowrap', l.level === 'ok' ? `✓ ${l.status || ''}` : l.level === 'error' ? `✗ ${l.status || ''}` : l.level === 'warn' ? `⚠ ${l.status || ''}` : '—'),
    );
    const td = el('td');
    const a = el('a', '', l.url);
    a.href = l.url;
    a.target = '_blank';
    a.rel = 'noopener';
    td.append(a);
    if (l.problem) td.append(el('div', 'muted small', l.problem));
    tr.append(td, el('td', 'small', l.where.join(' · ')));
    body.append(tr);
  }
}

// =============================================================================
// Elementy interfejsu
// =============================================================================

function el(tag, className = '', text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function option(value, label) {
  const o = el('option', '', label);
  o.value = value;
  return o;
}

// Ikonka „?” z krótką wskazówką (pokazywaną po najechaniu albo stuknięciu).
function tip(text) {
  const t = el('span', 'tip', '?');
  t.tabIndex = 0;
  t.dataset.tip = text;
  return t;
}

function pill(text, kind = '') {
  return el('span', `pill ${kind}`, text);
}

function statTile(label, value, kind = '', hint = '') {
  const t = el('div', `stat ${kind}`);
  const l = el('span', 'stat-label', label);
  if (hint) l.append(tip(hint));
  t.append(l, el('strong', '', String(value)));
  return t;
}

function choiceCard({ name, checked, title, text, badge, recommended, hint, status, onPick }) {
  const card = el('label', `choice${checked ? ' checked' : ''}`);
  const input = el('input');
  input.type = 'radio';
  input.name = name;
  input.checked = checked;
  input.addEventListener('change', onPick);
  const body = el('div');
  const head = el('div', 'row');
  head.append(el('strong', '', title));
  if (recommended) head.append(pill('zalecane', 'ok'));
  if (hint) head.append(tip(hint));
  body.append(head, el('p', '', text));
  if (badge || status) {
    const foot = el('div', 'row choice-foot');
    if (badge) foot.append(el('span', 'chain', badge));
    if (status) {
      const st = el('span', `status ${status.done ? 'done' : 'todo'}`, status.done ? '✓ zrobione' : '⏳ do zrobienia');
      st.title = status.hint;
      foot.append(st, tip(status.hint));
    }
    body.append(foot);
  }
  card.append(input, body);
  return card;
}

function textField(label, value, onInput, hint) {
  const wrap = el('label', 'field');
  const input = el('input');
  input.type = 'text';
  input.value = value || '';
  input.maxLength = 80;
  input.addEventListener('input', () => onInput(input.value));
  wrap.append(labelSpan(label, hint), input);
  return wrap;
}

function textArea(label, value, onInput, { id, rows = 3, placeholder = '', max, hint } = {}) {
  const wrap = el('label', 'field');
  const ta = el('textarea');
  if (id) ta.id = id;
  ta.rows = rows;
  ta.value = value || '';
  ta.placeholder = placeholder;
  if (max) ta.maxLength = max;
  const counter = max ? el('small', 'muted counter') : null;
  const update = () => counter && (counter.textContent = `${ta.value.length}/${max}`);
  ta.addEventListener('input', () => {
    update();
    onInput(ta.value);
  });
  update();
  wrap.append(labelSpan(label, hint), ta);
  if (counter) wrap.append(counter);
  return wrap;
}

// Linki jako wiersze „Etykieta | adres” — prosto do wpisania i czytelnie.
function linksField(links, onChange) {
  const wrap = el('label', 'field');
  const ta = el('textarea');
  ta.rows = 3;
  ta.placeholder = 'Etykieta | adres, np.\nKontakt | https://lekarzeiterapeuci.pl/#kontakt\nZadzwoń | tel:+48881238227';
  ta.value = (links || []).map((l) => `${l.label} | ${l.url}`).join('\n');
  const err = el('small', 'error');
  ta.addEventListener('input', () => {
    const parsed = [];
    const bad = [];
    for (const line of ta.value.split('\n').map((s) => s.trim()).filter(Boolean)) {
      const [label, ...rest] = line.split('|');
      const url = rest.join('|').trim();
      if (label.trim() && isSafeUrl(url)) parsed.push({ label: label.trim(), url });
      else bad.push(line);
    }
    err.textContent = bad.length ? `Pominięte (wymagany format „Etykieta | https://…” lub tel:/mailto:): ${bad.join('; ')}` : '';
    if (parsed.length > LIMITS.links) err.textContent += ` Maksymalnie ${LIMITS.links} linki.`;
    onChange(parsed.slice(0, LIMITS.links));
  });
  wrap.append(
    labelSpan(
      `Przyciski z linkami (opcjonalnie, maks. ${LIMITS.links})`,
      'Każdy wiersz to jeden przycisk pod odpowiedzią: najpierw napis, potem pionowa kreska i adres. Dozwolone adresy: https://, tel:, mailto:.',
    ),
    ta,
    err,
  );
  return wrap;
}

function labelSpan(text, hint) {
  const span = el('span', '', text);
  if (hint) span.append(tip(hint));
  return span;
}

function truncate(s, n) {
  return s.length > n ? s.slice(0, n - 1) + '…' : s;
}

// Komórka CSV. Tekst zaczynający się od = + - @ (albo tabulatora) Excel potraktowałby jako formułę
// (np. link do obcej strony) — poprzedzamy go apostrofem, żeby był zwykłym tekstem.
function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[";\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function dateStamp() {
  return new Date().toISOString().slice(0, 10);
}

function download(name, content, type) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = el('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

let toastTimer;
function toast(message, isError = false) {
  const t = $('#toast');
  t.textContent = message;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.hidden = true), 4500);
}

// =============================================================================
// Start
// =============================================================================

// =============================================================================
// Dev reset — czyści pamięć przeglądarki i przywraca ustawienia domyślne
// =============================================================================
// Usuwa tylko klucze czatu i panelu (prefiks „lt-”) — inne strony w tej samej domenie
// (np. github.io) zachowują swoje dane. Logowanie (tryb, adres serwera, hasło do zamknięcia
// karty) zostaje, żeby po odświeżeniu wrócić od razu do panelu.
// Ustawienia: tryb lokalny — zapisywane od razu jako domyślne; serwer i plik — domyślne
// trafiają do edycji jako „Niezapisane zmiany” (zapis na serwerze / w pliku dopiero po
// „Zapisz zmiany”, „Cofnij” przywraca poprzednie).
const DEV_RESET_PENDING = 'lt-admin:reset-pending';
const DEV_RESET_KEEP = new Set([MODE_KEY, ENDPOINT_KEY, PASSWORD_KEY, GH_REPO_KEY, GH_TOKEN_KEY]);

function clearChatStorage(store) {
  try {
    const keys = [];
    for (let i = 0; i < store.length; i++) {
      const k = store.key(i);
      if (k && k.startsWith('lt-') && !DEV_RESET_KEEP.has(k)) keys.push(k);
    }
    keys.forEach((k) => store.removeItem(k));
    return keys.length;
  } catch {
    return 0;
  }
}

$('#dev-reset').addEventListener('click', async () => {
  const kind = state.api?.kind;
  const where = kind === 'remote'
    ? '\n\nUstawienia na serwerze NIE zmienią się od razu: domyślne pojawią się jako niezapisane zmiany — zapiszesz je przyciskiem „Zapisz zmiany” albo odrzucisz „Cofnij”.'
    : kind === 'file'
      ? '\n\nPlik settings.json NIE zmieni się od razu: domyślne pojawią się jako niezapisane zmiany.'
      : '';
  const msg = 'Dev reset:\n• wyczyści pamięć przeglądarki (historie czatów, rozmowy zapisane lokalnie, ustawienia trybu lokalnego, preferencje panelu, wynik kontroli strony),\n• przywróci ustawienia domyślne.'
    + where + '\n\nTej operacji nie da się cofnąć. Kontynuować?';
  if (!confirm(msg)) return;
  destroyPreview();
  clearChatStorage(localStorage);
  clearChatStorage(sessionStorage);
  if (kind === 'local') {
    try { await state.api.putConfig(sanitizeConfig(DEFAULT_CONFIG)); } catch { /* pomijamy */ }
  } else if (kind) {
    sessionStorage.setItem(DEV_RESET_PENDING, '1');
  }
  state.saved = state.draft; // bez pytania „niezapisane zmiany” przy odświeżeniu
  location.reload();
});

// Po odświeżeniu (serwer / plik): domyślne ustawienia jako niezapisane zmiany.
function applyPendingReset() {
  if (sessionStorage.getItem(DEV_RESET_PENDING) !== '1') return;
  sessionStorage.removeItem(DEV_RESET_PENDING);
  state.draft = structuredClone(sanitizeConfig(DEFAULT_CONFIG));
  renderAll();
  changed();
  toast('Dev reset: pamięć przeglądarki wyczyszczona, ustawienia domyślne czekają na „Zapisz zmiany”.');
}

(async function init() {
  const mode = localStorage.getItem(MODE_KEY);
  const endpoint = localStorage.getItem(ENDPOINT_KEY);
  const password = sessionStorage.getItem(PASSWORD_KEY);
  const ghToken = sessionStorage.getItem(GH_TOKEN_KEY) || localStorage.getItem(GH_TOKEN_KEY);
  const ghRepo = localStorage.getItem(GH_REPO_KEY) || GH_DEFAULT_REPO;
  try {
    if (mode === 'github' && ghToken) return await connect(githubApi(ghRepo, ghToken));
    // Tryby programisty (lokalny, plik) — tylko na komputerze lokalnym.
    if (IS_LOCAL_HOST && mode === 'local') return await connect(localApi());
    if (IS_LOCAL_HOST && mode === 'file') return await connect(await fileApi());
    if (IS_LOCAL_HOST && mode === 'remote' && endpoint && password) return await connect(remoteApi(endpoint, password));
  } catch (err) {
    return showLogin(err.message);
  }
  showLogin();
})();
