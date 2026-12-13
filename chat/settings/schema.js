// Ustawienia panelu sterowania — format, wartości domyślne i walidacja.
// Ten sam plik używają: widżet (chat/settings/client.js), panel administratora
// (panel/) i serwer panelu (panel/server/worker.js), więc zasady
// są jednakowe wszędzie, a serwer i tak sprawdza wszystko ponownie.
import { anonymize } from '../core/privacy.js';
import { SERVICES, BUTTONS, DEFAULT_TILES, TILE_ORDERS, DEFAULT_SITE, DEFAULT_PAGES, INTENT_BY_ID, EXTRAS_CASES } from '../core/knowledge.js';
import { normalize } from '../core/text.js';
import { DEFAULT_ALARM_PHRASES } from '../core/safety.js';
import { TEXTS } from '../core/texts.js';

// Poziomy rejestracji rozmów.
export const LOG_LEVELS = [
  {
    id: 0,
    name: 'Wyłączona',
    short: 'Nic nie jest zapisywane.',
  },
  {
    id: 1,
    name: 'Statystyki',
    short: 'Tylko temat pytania (np. „Dermatologia”, „L4”), przypadek A–M, kliknięty przycisk, wersja i godzina. Bez treści rozmów.',
  },
  {
    id: 2,
    name: 'Treść pytań za zgodą',
    short: 'Jak „Statystyki” + treść pytań pacjentów, którzy zaznaczą zgodę. Numery i e-maile są automatycznie wycinane.',
  },
  {
    id: 3,
    name: 'Pełne rozmowy za zgodą',
    short: 'Jak wyżej + odpowiedzi asystentki, czyli cała rozmowa (za zgodą pacjenta).',
  },
];

export const LIMITS = {
  rules: 200,
  phrasesPerRule: 40,
  phraseLength: 80,
  textLength: 1200,
  links: 4,
  labelLength: 60,
  urlLength: 500,
  retentionMin: 1,
  retentionMax: 365,
};

// Tryb kryzysowy: 'all' — niejasne i spoza tematu, 'unclear' — tylko niejasne, 'off' — wyłączony.
export const CRISIS_FOLLOWUPS = ['all', 'unclear', 'off'];
export const CRISIS_LIMIT_MAX = 50;
export const DEFAULT_SAFETY = Object.freeze({ supportLine: false, crisisFollowup: 'off', crisisLimit: 1, crisisEndOnTopic: true });

function cleanSafety(src) {
  const s = src && typeof src === 'object' ? src : {};
  const limit = Math.round(Number(s.crisisLimit));
  const d = DEFAULT_SAFETY;
  return {
    supportLine: s.supportLine === true,
    crisisFollowup: CRISIS_FOLLOWUPS.includes(s.crisisFollowup) ? s.crisisFollowup : d.crisisFollowup,
    crisisLimit: s.crisisLimit !== undefined && s.crisisLimit !== null && s.crisisLimit !== '' && Number.isFinite(limit)
      ? Math.min(CRISIS_LIMIT_MAX, Math.max(0, limit)) : d.crisisLimit,
    crisisEndOnTopic: typeof s.crisisEndOnTopic === 'boolean' ? s.crisisEndOnTopic : d.crisisEndOnTopic,
  };
}

export const DEFAULT_CONFIG = Object.freeze({
  logging: { level: 0, retentionDays: 90 },
  // Linia z telefonem wsparcia (116 123 / 116 111) w komunikacie B — decyzja właściciela,
  // domyślnie wyłączona (specyfikacja czatu, sekcja 11 pkt 1).
  // Tryb kryzysowy po B (chat/core/pipeline.js): co dostaje ponownie komunikat B, ile razy
  // i czy konkretne pytanie go kończy. Domyślnie (decyzja właściciela, odstępstwo od
  // specyfikacji sekcja 11): nie powtarzamy — kolejne niejasne pytanie dostaje zwykłe
  // „Nie jestem pewna…” z usługami. Limit 1 i „konkretne pytanie kończy” są ustawione
  // na wypadek przełączenia trybu na „tylko niejasne” albo „niejasne i spoza tematu”.
  safety: { ...DEFAULT_SAFETY },
  // Słowa alarmowe A (112) i B (kryzys) — tylko ZMIANY względem list z chat/core/safety.js.
  alarms: {},
  // Usługi (nazwa, cena, kolor, obrys, nazwa w formularzu) i przyciski pod odpowiedziami —
  // tylko ZMIANY względem wartości domyślnych ze specyfikacji (chat/core/knowledge.js).
  services: {},
  buttons: {},
  // Kontakt, nazwy i wygląd czatu; adresy zakładek; słowa kluczowe i przyciski dodatkowe tematów;
  // komunikaty okresowe — też tylko zmiany względem wartości domyślnych.
  site: {},
  pages: {},
  keywords: {},
  topics: {},
  notices: [],
  tiles: {},
  rules: [],
  overrides: {},
  updatedAt: null,
});

// Bezpieczne adresy linków: tylko https, http, tel i mailto (żadnego javascript:).
export function isSafeUrl(url) {
  return /^(https:\/\/|tel:|mailto:)/i.test(String(url || '').trim());
}

function cleanText(value, max) {
  return String(value ?? '').replace(/\r\n?/g, '\n').trim().slice(0, max);
}

function cleanLinks(links) {
  if (!Array.isArray(links)) return [];
  return links
    .map((l) => ({ label: cleanText(l?.label, LIMITS.labelLength), url: cleanText(l?.url, LIMITS.urlLength) }))
    .filter((l) => l.label && isSafeUrl(l.url))
    .slice(0, LIMITS.links);
}

function cleanRule(rule, index) {
  // Fraza krótsza niż 3 znaki (np. „a”, „w”) pasowałaby do prawie każdego pytania — odrzucamy ją.
  const phrases = (Array.isArray(rule?.phrases) ? rule.phrases : [])
    .map((p) => cleanText(p, LIMITS.phraseLength))
    .filter((p) => normalize(p.replace(/\*/g, '')).replace(/\s+/g, '').length >= 3)
    .slice(0, LIMITS.phrasesPerRule);
  const text = cleanText(rule?.text, LIMITS.textLength);
  if (!phrases.length || !text) return null;
  return {
    id: cleanText(rule?.id, 40).replace(/[^\w-]/g, '') || `r${index + 1}`,
    name: cleanText(rule?.name, 80),
    phrases,
    text,
    links: cleanLinks(rule?.links),
    active: rule?.active !== false,
  };
}

const HEX = /^#[0-9a-f]{6}$/i;
// Czy klucz naprawdę jest w słowniku (a nie np. „constructor” czy „toString” z prototypu obiektu).
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);

// Zmiany usług: tylko znane usługi i poprawne wartości; pole pominięte = wartość domyślna.
function cleanServices(input) {
  const out = {};
  for (const [id, v] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (!has(SERVICES, id) || !v || typeof v !== 'object') continue;
    const e = {};
    if (typeof v.label === 'string' && v.label.trim()) e.label = cleanText(v.label, 60);
    if (typeof v.price === 'string') e.price = cleanText(v.price, 20);
    if (typeof v.priceName === 'string' && v.priceName.trim()) e.priceName = cleanText(v.priceName, 80);
    if (typeof v.service === 'string') e.service = cleanText(v.service, 80);
    if (HEX.test(v.color || '')) e.color = v.color.toUpperCase();
    // Plakietka z ceną: kolor #rrggbb albo brak (= auto).
    if (HEX.test(v.priceColor || '')) e.priceColor = v.priceColor.toUpperCase();
    if (typeof v.outline === 'boolean') e.outline = v.outline;
    if (Object.keys(e).length) out[id] = e;
  }
  return out;
}

// Przyciski pod odpowiedziami: klucz tekstu → lista "id" albo "id|etykieta" (id z katalogu BUTTONS).
function cleanButtons(input) {
  const out = {};
  for (const [key, list] of Object.entries(input && typeof input === 'object' ? input : {})) {
    // J (cena rozpoznanej usługi) jest budowane automatycznie; teksty alarmowe (A, B) — bez zmian.
    if (!has(TEXTS, key) || key === 'J' || TEXTS[key].locked || !Array.isArray(list)) continue;
    out[key] = list
      .map((x) => String(x || ''))
      .map((x) => {
        const [id, label] = x.split('|');
        if (!has(BUTTONS, id)) return null;
        const l = label ? cleanText(label, 60).replace(/\|/g, '') : '';
        return l ? `${id}|${l}` : id;
      })
      .filter(Boolean)
      .slice(0, 20);
  }
  return out;
}

// --- Wygląd kafelków ----------------------------------------------------------------
export const TILE_PADDING_MAX = 24;
export const TILE_FONT_MIN = 10;
export const TILE_FONT_MAX = 20;
// Ikona kafelka: rozmiar kwadratu z ikoną (domyślnie 28 px, maks. 32 px) i odległość od nazwy usługi
// (brak = automatycznie: nazwa i cena przy dolnej krawędzi kafelka).
export const TILE_ICON_MIN = 12;
export const TILE_ICON_MAX = 32;
export const TILE_ICON_GAP_MAX = 30;
export const TILE_SYMS = ['none', 'vertical', 'horizontal', 'both'];
// Zapisuje tylko zmiany; symetria jest wymuszana także w danych (góra = dół itd.).
export function cleanTiles(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  if (src.fit === true) out.fit = true;
  if (src.nobreak === true) out.nobreak = true;
  if (src.pack === true) out.pack = true;
  if (src.autoWidth === true) out.autoWidth = true;
  // Wyśrodkowanie w poziomie i w pionie osobno (stare „center” = oba).
  if (src.centerH === true || src.center === true) out.centerH = true;
  if (src.centerV === true || src.center === true) out.centerV = true;
  // Pojedynczy kafelek w odpowiedzi dopasowany do treści — domyślnie włączone, zapisujemy tylko wyłączenie.
  if (src.singleFit === false) out.singleFit = false;
  const ic = Math.round(Number(src.iconSize));
  if (Number.isFinite(ic) && ic !== DEFAULT_TILES.iconSize) out.iconSize = Math.min(TILE_ICON_MAX, Math.max(TILE_ICON_MIN, ic));
  if (src.iconGap !== null && src.iconGap !== undefined && src.iconGap !== '') {
    const ig = Math.round(Number(src.iconGap));
    if (Number.isFinite(ig)) out.iconGap = Math.min(TILE_ICON_GAP_MAX, Math.max(0, ig));
  }
  // Kolorowy cień pod kafelkami — domyślnie włączony, zapisujemy tylko wyłączenie.
  if (src.shadow === false) out.shadow = false;
  const fs = Math.round(Number(src.fontSize) * 2) / 2;
  if (Number.isFinite(fs) && fs !== DEFAULT_TILES.fontSize) out.fontSize = Math.min(TILE_FONT_MAX, Math.max(TILE_FONT_MIN, fs));
  if (TILE_ORDERS.includes(src.order) && src.order !== 'default') out.order = src.order;
  const sym = TILE_SYMS.includes(src.sym) ? src.sym : 'none';
  if (sym !== 'none') out.sym = sym;
  const p = { ...DEFAULT_TILES.padding };
  for (const k of ['t', 'r', 'b', 'l']) {
    const v = Math.round(Number(src.padding?.[k]));
    if (Number.isFinite(v)) p[k] = Math.min(TILE_PADDING_MAX, Math.max(0, v));
  }
  if (sym === 'vertical' || sym === 'both') p.b = p.t;
  if (sym === 'horizontal' || sym === 'both') p.r = p.l;
  if (sym === 'both') p.l = p.r = p.t;
  if (['t', 'r', 'b', 'l'].some((k) => p[k] !== DEFAULT_TILES.padding[k])) out.padding = p;
  return out;
}

// --- Strona i wygląd ---------------------------------------------------------------
export const SITE_FIELDS = {
  title: 60, assistant: 30, assistantWith: 30, phone: 30, email: 80, hours: 120,
  introTitle: 120, introLead: 200, placeholder: 80,
};
// Obrazy (logo, miniatura) zapisujemy w ustawieniach jako data URL — tylko PNG/JPEG/WebP (bez SVG),
// maks. ok. 150 KB, żeby plik ustawień i baza zostały małe.
export const IMAGE_MAX_CHARS = 200000;
const IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/;

function cleanSite(input) {
  const src = input && typeof input === 'object' ? input : {};
  const out = {};
  for (const [k, max] of Object.entries(SITE_FIELDS)) {
    if (typeof src[k] !== 'string') continue;
    const v = cleanText(src[k], max);
    if (v && v !== DEFAULT_SITE[k]) out[k] = v;
  }
  if (typeof src.email === 'string' && out.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(out.email)) delete out.email;
  if (HEX.test(src.accent || '') && src.accent.toLowerCase() !== DEFAULT_SITE.accent) out.accent = src.accent.toLowerCase();
  if (src.position === 'left') out.position = 'left';
  if (src.autoOpen === true) out.autoOpen = true;
  for (const k of ['logo', 'avatar']) {
    if (typeof src[k] === 'string' && src[k].length <= IMAGE_MAX_CHARS && IMAGE_RE.test(src[k])) out[k] = src[k];
  }
  return out;
}

// Adresy zakładek: tylko znane zakładki (bez telefonu) i tylko https.
function cleanPages(input) {
  const out = {};
  for (const [k, url] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (!has(DEFAULT_PAGES, k) || k === 'phone' || typeof url !== 'string') continue;
    const u = url.trim().slice(0, 300);
    if (/^https:\/\/[^\s"'<>]+$/i.test(u) && u !== DEFAULT_PAGES[k].url) out[k] = u;
  }
  return out;
}

// Słowa kluczowe tematów: dodane i usunięte (bez polskich znaków, małe litery, "*" = początek słowa).
export function cleanKeyword(k) {
  // Każde słowo osobno: normalizacja + zachowana gwiazdka na końcu słowa („rw* kulszow*”).
  const words = String(k || '').trim().split(/\s+/).map((w) => {
    const star = w.endsWith('*');
    const n = normalize(star ? w.slice(0, -1) : w).replace(/\s+/g, '');
    return n ? n + (star ? '*' : '') : '';
  }).filter(Boolean);
  const out = words.join(' ').slice(0, 60);
  return out.replace(/\*/g, '').length >= 2 ? out : '';
}
function cleanKeywords(input) {
  const out = {};
  for (const [id, v] of Object.entries(input && typeof input === 'object' ? input : {})) {
    if (!has(INTENT_BY_ID, id) || !v || typeof v !== 'object') continue;
    const add = [...new Set((Array.isArray(v.add) ? v.add : []).map(cleanKeyword).filter(Boolean))].slice(0, 100);
    const remove = [...new Set((Array.isArray(v.remove) ? v.remove : []).map(String).filter((w) => INTENT_BY_ID[id] && w))].slice(0, 200);
    if (add.length || remove.length) out[id] = { add, remove };
  }
  return out;
}

// Słowa alarmowe: jak słowa kluczowe (gwiazdka na końcu słowa), dodatkowo „=” na początku
// wyłącza tolerancję literówek (np. „=polknal*”). Usuwać można tylko frazy z list domyślnych.
export function cleanAlarmPhrase(k) {
  const raw = String(k || '').trim();
  const exact = raw.startsWith('=');
  const body = cleanKeyword(exact ? raw.slice(1) : raw);
  return body ? (exact ? '=' : '') + body : '';
}
function cleanAlarms(input) {
  const out = {};
  for (const key of ['A', 'B']) {
    const v = input && typeof input === 'object' ? input[key] : null;
    if (!v || typeof v !== 'object') continue;
    const defaults = DEFAULT_ALARM_PHRASES[key];
    const add = [...new Set((Array.isArray(v.add) ? v.add : []).map(cleanAlarmPhrase).filter((p) => p && !defaults.includes(p)))].slice(0, 200);
    const remove = [...new Set((Array.isArray(v.remove) ? v.remove : []).map(String).filter((p) => defaults.includes(p)))];
    if (add.length || remove.length) out[key] = { add, remove };
  }
  return out;
}

// Przyciski dodatkowe tematów (np. „wysypka” → Dermatologia online) — tylko C i D.
function cleanTopics(input) {
  const out = {};
  for (const [id, v] of Object.entries(input && typeof input === 'object' ? input : {})) {
    const intent = has(INTENT_BY_ID, id) ? INTENT_BY_ID[id] : null;
    if (!intent || !EXTRAS_CASES.includes(intent.case) || !Array.isArray(v?.extras)) continue;
    out[id] = { extras: [...new Set(v.extras.map(String).filter((b) => has(BUTTONS, b)))].slice(0, 6) };
  }
  return out;
}

// Komunikaty okresowe: tekst + daty od–do (RRRR-MM-DD, obie opcjonalne).
const DAY = /^\d{4}-\d{2}-\d{2}$/;
function cleanNotices(input) {
  return (Array.isArray(input) ? input : [])
    .map((n, i) => {
      const text = cleanText(n?.text, 300);
      if (!text) return null;
      const out = { id: cleanText(n.id, 30).replace(/[^\w-]/g, '') || `n${i + 1}`, text, active: n.active !== false };
      if (DAY.test(n.from || '')) out.from = n.from;
      if (DAY.test(n.to || '')) out.to = n.to;
      return out;
    })
    .filter(Boolean)
    .slice(0, 10);
}

// Zwraca poprawny obiekt ustawień — nieznane pola i błędne wartości są odrzucane.
export function sanitizeConfig(input) {
  const src = input && typeof input === 'object' ? input : {};
  const level = Number(src.logging?.level);
  const days = Math.round(Number(src.logging?.retentionDays));

  const rules = (Array.isArray(src.rules) ? src.rules : [])
    .slice(0, LIMITS.rules)
    .map(cleanRule)
    .filter(Boolean);
  // Unikalne id reguł.
  const seen = new Set();
  rules.forEach((r, i) => {
    while (seen.has(r.id)) r.id = `${r.id}-${i + 1}`;
    seen.add(r.id);
  });

  const overrides = {};
  for (const [id, o] of Object.entries(src.overrides && typeof src.overrides === 'object' ? src.overrides : {})) {
    const key = cleanText(id, 40).replace(/[^\w-]/g, '');
    const text = cleanText(o?.text, LIMITS.textLength);
    if (!key || !text || !has(TEXTS, key)) continue;
    const entry = { text };
    if (Array.isArray(o?.links)) entry.links = cleanLinks(o.links);
    overrides[key] = entry;
  }

  return {
    logging: {
      level: [0, 1, 2, 3].includes(level) ? level : 0,
      retentionDays: Number.isFinite(days)
        ? Math.min(LIMITS.retentionMax, Math.max(LIMITS.retentionMin, days))
        : DEFAULT_CONFIG.logging.retentionDays,
    },
    safety: cleanSafety(src.safety),
    alarms: cleanAlarms(src.alarms),
    services: cleanServices(src.services),
    buttons: cleanButtons(src.buttons),
    site: cleanSite(src.site),
    pages: cleanPages(src.pages),
    keywords: cleanKeywords(src.keywords),
    topics: cleanTopics(src.topics),
    notices: cleanNotices(src.notices),
    tiles: cleanTiles(src.tiles),
    rules,
    overrides,
    updatedAt: typeof src.updatedAt === 'string' ? src.updatedAt.slice(0, 40) : null,
  };
}

// --- Plik ustawień (eksport / import / źródło „plik”) ---------------------------
// Ten sam format ma plik z eksportu w panelu i plik settings.json, który czyta
// czat — wyeksportowany plik można więc po prostu podmienić ręcznie.
export const SETTINGS_FORMAT = 'lt-asystent-ustawienia';
// Pola ustawień rozpoznawane przy imporcie — liczone z DEFAULT_CONFIG, więc nowe pole
// dodane do ustawień domyślnych od razu jest tu uwzględnione.
export const SETTINGS_KEYS = Object.keys(DEFAULT_CONFIG).filter((k) => k !== 'updatedAt');

export function wrapSettings(config) {
  return {
    _info: 'Ustawienia asystentki Ilony (panel sterowania). Ten plik można zaimportować w panelu albo wgrać jako settings.json.',
    format: SETTINGS_FORMAT,
    formatVersion: 1,
    exportedAt: new Date().toISOString(),
    config: sanitizeConfig(config),
  };
}

// Przyjmuje plik w formacie eksportu albo „gołe” ustawienia. Rzuca błąd, gdy to nie są ustawienia.
export function unwrapSettings(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('To nie jest plik ustawień (oczekiwano obiektu JSON).');
  const cfg = data.format === SETTINGS_FORMAT || data.config ? data.config : data;
  if (!cfg || typeof cfg !== 'object') throw new Error('W pliku brakuje ustawień.');
  if (!SETTINGS_KEYS.some((k) => k in cfg)) throw new Error('Plik nie zawiera ustawień asystentki (brak znanych pól, np. logging / rules / overrides / services).');
  return sanitizeConfig(cfg);
}

// Część ustawień udostępniana publicznie widżetowi (bez wyłączonych reguł).
export function publicConfig(config) {
  const c = sanitizeConfig(config);
  return { ...c, rules: c.rules.filter((r) => r.active) };
}

// Przycina wpis rejestru do tego, na co pozwala poziom i zgoda pacjenta.
// Zwraca null, gdy przy danym poziomie nic nie zapisujemy.
export function filterLogEntry(entry, config) {
  const level = sanitizeConfig(config).logging.level;
  if (level === 0) return null;
  const consent = entry?.consent === true;
  const out = {
    session: cleanText(entry?.session, 40).replace(/[^\w-]/g, ''),
    variant: cleanText(entry?.variant, 20),
    version: cleanText(entry?.version, 20),
    intent: cleanText(entry?.intent, 60),
    // Przypadek ze specyfikacji (A–M) i kliknięty przycisk — bez danych identyfikujących.
    case: /^[A-M]$|^custom$/.test(String(entry?.case || '')) ? entry.case : '',
    button: cleanText(entry?.button, 80),
    source: cleanText(entry?.source, 20),
    degraded: cleanText(entry?.degraded, 20),
    consent: level >= 2 && consent,
    question: null,
    answer: null,
  };
  // Treści wiadomości alarmowych (A — stan nagły, B — kryzys) nie zapisujemy wcale — dane o zdrowiu
  // w sytuacji zagrożenia; RODO, specyfikacja sekcja 11 pkt 5. Zostaje sam przypadek i temat.
  const crisis = out.case === 'B' || out.case === 'A';
  if (level >= 2 && consent && !crisis) out.question = anonymize(entry?.question) || null;
  if (level >= 3 && consent && !crisis) out.answer = anonymize(entry?.answer, 1200) || null;
  return out;
}
