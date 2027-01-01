import { numFromRaw, round0, round1 } from './schema.js';

// Volume units -> milliliters (EN + IT synonyms)
export const VOL_TO_ML = Object.freeze({
  ml: 1,
  l: 1000,
  lt: 1000,
  litro: 1000,
  litri: 1000,
  cl: 10,
  dl: 100,
  tbsp: 15,
  cucchiaio: 15,
  cucchiai: 15,
  tsp: 5,
  cucchiaino: 5,
  cucchiaini: 5,
  cup: 240,
  tazza: 240,
  tazze: 240,
  bicchiere: 200,
  bicchieri: 200,
});

// Density table (g/ml), ordered specific before generic, fallback 1.0
export const DENSITIES_G_PER_ML = Object.freeze({
  'olive oil': 0.91,
  'olio extravergine': 0.91,
  'olio evo': 0.91,
  "olio d'oliva": 0.91,
  'olio di oliva': 0.91,
  oil: 0.92,
  olio: 0.92,
  honey: 1.42,
  miele: 1.42,
  syrup: 1.40,
  sciroppo: 1.40,
  flour: 0.53,
  farina: 0.53,
  sugar: 0.85,
  zucchero: 0.85,
  milk: 1.03,
  latte: 1.03,
  cream: 1.00,
  panna: 1.00,
  yogurt: 1.00,
  yoghurt: 1.00,
  wine: 0.99,
  vino: 0.99,
  beer: 1.01,
  birra: 1.01,
  water: 1.00,
  acqua: 1.00,
});

// Piece weights (g), EN + IT singular/plural keys
export const PIECE_WEIGHTS_G = Object.freeze({
  // EN
  egg: 50,
  eggs: 50,
  banana: 120,
  bananas: 120,
  apple: 182,
  apples: 182,
  orange: 131,
  oranges: 131,
  tomato: 123,
  tomatoes: 123,
  onion: 110,
  onions: 110,
  potato: 173,
  potatoes: 173,
  carrot: 61,
  carrots: 61,
  cucumber: 52,
  cucumbers: 52,
  lemon: 100,
  lemons: 100,
  lime: 67,
  limes: 67,
  pear: 178,
  pears: 178,
  peach: 150,
  peaches: 150,
  strawberry: 18,
  strawberries: 18,
  'slice bread': 30,
  'bread slice': 30,
  kiwi: 75,
  plum: 66,
  plums: 66,
  mango: 200,
  avocado: 200,
  // IT
  uovo: 50,
  uova: 50,
  mela: 180,
  mele: 180,
  banane: 120,
  arancia: 130,
  arance: 130,
  pera: 175,
  pere: 175,
  pesca: 150,
  pesche: 150,
  pomodoro: 120,
  pomodori: 120,
  patata: 170,
  patate: 170,
  carota: 60,
  carote: 60,
  cetriolo: 52,
  cetrioli: 52,
  cipolla: 110,
  cipolle: 110,
  limone: 100,
  limoni: 100,
  fragola: 18,
  fragole: 18,
  prugna: 66,
  prugne: 66,
  fetta: 35,
  fette: 35,
  'fetta pane': 35,
  'fette pane': 35,
});

const DENSITY_ENTRIES = Object.entries(DENSITIES_G_PER_ML).sort((a, b) => b[0].length - a[0].length);
const PIECE_ENTRIES = Object.entries(PIECE_WEIGHTS_G).sort((a, b) => b[0].length - a[0].length);

const UNIT_MAP = new Map([
  ['g', { unit: 'g', mult: 1 }],
  ['gr', { unit: 'g', mult: 1 }],
  ['gram', { unit: 'g', mult: 1 }],
  ['grams', { unit: 'g', mult: 1 }],
  ['grammo', { unit: 'g', mult: 1 }],
  ['grammi', { unit: 'g', mult: 1 }],
  ['kg', { unit: 'g', mult: 1000 }],
  ['kilo', { unit: 'g', mult: 1000 }],
  ['chili', { unit: 'g', mult: 1000 }],
  ['ml', { unit: 'ml', mult: 1 }],
  ['cl', { unit: 'ml', mult: 10 }],
  ['dl', { unit: 'ml', mult: 100 }],
  ['l', { unit: 'ml', mult: 1000 }],
  ['lt', { unit: 'ml', mult: 1000 }],
  ['litro', { unit: 'ml', mult: 1000 }],
  ['litri', { unit: 'ml', mult: 1000 }],
  ['tbsp', { unit: 'tbsp', mult: 1 }],
  ['cucchiaio', { unit: 'tbsp', mult: 1 }],
  ['cucchiai', { unit: 'tbsp', mult: 1 }],
  ['cucch', { unit: 'tbsp', mult: 1 }],
  ['tsp', { unit: 'tsp', mult: 1 }],
  ['cucchiaino', { unit: 'tsp', mult: 1 }],
  ['cucchiaini', { unit: 'tsp', mult: 1 }],
  ['pz', { unit: 'pz', mult: 1 }],
  ['pezzo', { unit: 'pz', mult: 1 }],
  ['pezzi', { unit: 'pz', mult: 1 }],
  ['pc', { unit: 'pz', mult: 1 }],
  ['pcs', { unit: 'pz', mult: 1 }],
  ['piece', { unit: 'pz', mult: 1 }],
  ['pieces', { unit: 'pz', mult: 1 }],
]);

const SERVING_WORDS = new Set([
  'cup', 'tazza', 'tazze',
  'bicchiere', 'bicchieri',
  'fetta', 'fette', 'fettina', 'fettine', 'slice', 'slices',
  'vaschetta', 'vaschette',
  'vasetto', 'vasetti',
  'porzione', 'porzioni', 'serving', 'servings',
  'barattolo', 'barattoli',
  'lattina', 'lattine',
  'bottiglia', 'bottiglie',
  'bustina', 'bustine',
  'scatoletta', 'scatolette',
  'confezione', 'confezioni',
  'pacchetto', 'pacchetti',
  'panino', 'panini',
  'misurino', 'misurini', 'scoop',
]);

const UNICODE_FRACTIONS = {
  '½': '0.5',
  '¼': '0.25',
  '¾': '0.75',
  '⅓': '0.333',
  '⅔': '0.667',
};

function normalizeFraction(raw) {
  let s = raw;
  for (const [glyph, val] of Object.entries(UNICODE_FRACTIONS)) {
    s = s.replaceAll(glyph, val);
  }
  return s;
}

function parseAmountToken(token) {
  if (!token) return null;
  if (token.includes('/')) {
    const [num, den] = token.split('/');
    const n = numFromRaw(num);
    const d = numFromRaw(den);
    if (n != null && d != null && d > 0) return n / d;
    return null;
  }
  return numFromRaw(token);
}

function parseQuickAdd(trimmed) {
  const rest = trimmed.slice(1).trim();
  const match = rest.match(/^(\d+(?:[.,]\d+)?)(?:\s*(?:kcal|cal))?(?:\s+(.*))?$/i);
  if (!match) return null;

  const kcal = numFromRaw(match[1]);
  if (kcal == null || kcal < 0) return null;

  let protein = 0;
  let carbs = 0;
  let fat = 0;
  const labelParts = [];

  const tail = (match[2] || '').trim();
  if (tail) {
    const tokens = tail.split(/\s+/);
    for (const tok of tokens) {
      const m = tok.match(/^(\d+(?:[.,]\d+)?)(p|pro|prot|c|carb|carbs|f|fat|g)$/i);
      if (m) {
        const val = numFromRaw(m[1]) ?? 0;
        const kind = m[2].toLowerCase();
        if (kind === 'p' || kind === 'pro' || kind === 'prot') {
          protein += val;
          continue;
        }
        if (kind === 'c' || kind === 'carb' || kind === 'carbs') {
          carbs += val;
          continue;
        }
        if (kind === 'f' || kind === 'fat' || kind === 'g') {
          fat += val;
          continue;
        }
      }
      labelParts.push(tok);
    }
  }

  return {
    mode: 'quick_add',
    kcal: round0(kcal),
    protein: round1(protein),
    carbs: round1(carbs),
    fat: round1(fat),
    label: labelParts.join(' '),
  };
}

function classifyUnitWord(word) {
  const lower = word.toLowerCase();
  if (UNIT_MAP.has(lower)) {
    const def = UNIT_MAP.get(lower);
    return { unit: def.unit, mult: def.mult, servingLabel: null };
  }
  if (SERVING_WORDS.has(lower)) {
    return { unit: 'serving', mult: 1, servingLabel: lower };
  }
  return null;
}

export function parseOmniboxInput(text) {
  const rawInput = typeof text === 'string' ? text : '';
  const trimmed = normalizeFraction(rawInput.trim());
  if (!trimmed) {
    return { mode: 'search', query: '', amount: null, unit: null, rawInput };
  }

  // Barcode: 8 to 14 pure digits
  if (/^\d{8,14}$/.test(trimmed)) {
    return { mode: 'barcode', ean: trimmed };
  }

  // Quick-add: leading +
  if (trimmed.startsWith('+')) {
    const qa = parseQuickAdd(trimmed);
    if (qa) return qa;
  }

  // Pattern 1: Leading quantity [unit] query (e.g. "120 pasta", "1,5 cucchiai olio", "200ml latte", "2 uova")
  const leadMatch = trimmed.match(/^(\d+(?:[.,]\d+|\/\d+)?)\s*([a-zA-Zàèéìòù]+)?(?:\s+(.*))?$/i);
  if (leadMatch) {
    const amountRaw = parseAmountToken(leadMatch[1]);
    const word2 = leadMatch[2] || '';
    const rest = (leadMatch[3] || '').trim();

    if (amountRaw != null && amountRaw > 0) {
      if (word2) {
        const unitInfo = classifyUnitWord(word2);
        if (unitInfo) {
          const out = {
            mode: 'search',
            query: rest,
            amount: round1(amountRaw * unitInfo.mult),
            unit: unitInfo.unit,
            rawInput,
          };
          if (unitInfo.servingLabel) out.servingLabel = unitInfo.servingLabel;
          return out;
        }
        // Check if word2 is a known countable piece noun (e.g. "2 uova")
        const combinedQuery = rest ? `${word2} ${rest}` : word2;
        if (Object.hasOwn(PIECE_WEIGHTS_G, word2.toLowerCase())) {
          return {
            mode: 'search',
            query: combinedQuery,
            amount: round1(amountRaw),
            unit: 'pz',
            rawInput,
          };
        }
        // Otherwise treat as bare amount (e.g. "120 pasta")
        return {
          mode: 'search',
          query: combinedQuery,
          amount: round1(amountRaw),
          unit: null,
          rawInput,
        };
      }
      if (rest) {
        return {
          mode: 'search',
          query: rest,
          amount: round1(amountRaw),
          unit: null,
          rawInput,
        };
      }
    }
  }

  // Pattern 2: Trailing quantity [unit] (e.g. "pasta 80g", "olio 1 tbsp", "pasta 120")
  const trailMatch = trimmed.match(/^(.+?)\s+(\d+(?:[.,]\d+|\/\d+)?)\s*([a-zA-Zàèéìòù]+)?$/i);
  if (trailMatch) {
    const q = trailMatch[1].trim();
    const amountRaw = parseAmountToken(trailMatch[2]);
    const unitWord = trailMatch[3] || '';
    if (q && amountRaw != null && amountRaw > 0) {
      if (unitWord) {
        const unitInfo = classifyUnitWord(unitWord);
        if (unitInfo) {
          const out = {
            mode: 'search',
            query: q,
            amount: round1(amountRaw * unitInfo.mult),
            unit: unitInfo.unit,
            rawInput,
          };
          if (unitInfo.servingLabel) out.servingLabel = unitInfo.servingLabel;
          return out;
        }
      } else {
        return {
          mode: 'search',
          query: q,
          amount: round1(amountRaw),
          unit: null,
          rawInput,
        };
      }
    }
  }

  return {
    mode: 'search',
    query: trimmed,
    amount: null,
    unit: null,
    rawInput,
  };
}

function foodHaystack(food) {
  const parts = [];
  if (food?.name) parts.push(String(food.name));
  if (Array.isArray(food?.aliases)) {
    for (const a of food.aliases) parts.push(String(a));
  }
  return parts.join(' ').toLowerCase();
}

function densityFor(food) {
  const hay = foodHaystack(food);
  for (const [key, density] of DENSITY_ENTRIES) {
    if (hay.includes(key)) return density;
  }
  return 1.0;
}

function pieceWeightFor(food, hint = '') {
  const hay = `${hint || ''} ${foodHaystack(food)}`.toLowerCase();
  for (const [key, grams] of PIECE_ENTRIES) {
    if (hay.includes(key)) return grams;
  }
  return null;
}

function stemMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.includes(b) || b.includes(a)) return true;
  // Simple Italian singular/plural stem (e.g. "cucchiai"/"cucchiaio", "vaschetta"/"vaschette")
  const sa = a.length > 4 ? a.slice(0, -1) : a;
  const sb = b.length > 4 ? b.slice(0, -1) : b;
  return sa.length >= 4 && (sa === sb || a.includes(sb) || b.includes(sa));
}

function extractServingUnitGrams(serving) {
  const label = String(serving.label || '').trim().toLowerCase();
  const m = label.match(/^(\d+(?:[.,]\d+)?)\s+/);
  const count = m ? numFromRaw(m[1]) : 1;
  const divisor = count != null && count > 0 ? count : 1;
  return serving.grams / divisor;
}

function findMatchingServing(servings, unit, servingHint) {
  if (!Array.isArray(servings) || servings.length === 0) return null;
  const keywords = [];
  if (servingHint) keywords.push(servingHint.toLowerCase());
  if (unit === 'tbsp') keywords.push('cucchiaio', 'cucchiai', 'tbsp');
  else if (unit === 'tsp') keywords.push('cucchiaino', 'cucchiaini', 'tsp');
  else if (unit === 'pz') keywords.push('pz', 'pezzo', 'pezzi', 'uovo', 'uova', 'mela', 'banana', 'fetta', 'arancia', 'pera', 'pesca', 'pomodoro', 'patata', 'carota', 'egg');

  if (keywords.length > 0) {
    for (const s of servings) {
      const label = String(s.label || '').toLowerCase();
      for (const kw of keywords) {
        if (stemMatch(label, kw)) return s;
      }
    }
  }
  return null;
}

function formatAmount(n) {
  return Number.isInteger(n) ? String(n) : String(round1(n)).replace('.', ',');
}

export function resolveGrams(food, amount, unit = null, servingHint = null) {
  const baseUnit = food?.per_unit === '100ml' ? 'ml' : 'g';
  const qty = numFromRaw(amount);
  if (qty == null || qty <= 0) {
    const fallback = food?.last_grams || food?.servings?.[0]?.grams || 100;
    return { grams: round1(fallback), unit_label: baseUnit };
  }

  const servings = Array.isArray(food?.servings) ? food.servings : [];

  // 1. Check food.servings[] label match first (for serving, tbsp, tsp, pz)
  if (unit === 'serving' || unit === 'tbsp' || unit === 'tsp' || unit === 'pz') {
    const matched = findMatchingServing(servings, unit, servingHint);
    if (matched) {
      const perUnitGrams = extractServingUnitGrams(matched);
      const labelWord = matched.label.replace(/^\d+(?:[.,]\d+)?\s+/, '').trim();
      return {
        grams: round1(qty * perUnitGrams),
        unit_label: `${formatAmount(qty)} ${labelWord || unit}`,
      };
    }
  }

  // 2. Volume x density
  if (unit === 'tbsp' || unit === 'tsp') {
    const ml = qty * VOL_TO_ML[unit];
    if (baseUnit === 'ml') {
      return { grams: round1(ml), unit_label: `${formatAmount(qty)} ${unit === 'tbsp' ? (qty === 1 ? 'cucchiaio' : 'cucchiai') : (qty === 1 ? 'cucchiaino' : 'cucchiaini')}` };
    }
    const g = ml * densityFor(food);
    return {
      grams: round1(g),
      unit_label: `${formatAmount(qty)} ${unit === 'tbsp' ? (qty === 1 ? 'cucchiaio' : 'cucchiai') : (qty === 1 ? 'cucchiaino' : 'cucchiaini')}`,
    };
  }

  if (unit === 'ml') {
    if (baseUnit === 'ml') {
      return { grams: round1(qty), unit_label: 'ml' };
    }
    return { grams: round1(qty * densityFor(food)), unit_label: `${formatAmount(qty)} ml` };
  }

  // 3. Piece weight
  if (unit === 'pz') {
    const pw = pieceWeightFor(food, servingHint);
    if (pw != null) {
      return { grams: round1(qty * pw), unit_label: `${formatAmount(qty)} pz` };
    }
    if (servings.length > 0) {
      const perUnitGrams = extractServingUnitGrams(servings[0]);
      return { grams: round1(qty * perUnitGrams), unit_label: `${formatAmount(qty)} pz` };
    }
    return { grams: round1(qty), unit_label: baseUnit };
  }

  // 4. Unmatched serving hint -> volume table or piece weight or first serving
  if (unit === 'serving') {
    if (servingHint && Object.hasOwn(VOL_TO_ML, servingHint.toLowerCase())) {
      const ml = qty * VOL_TO_ML[servingHint.toLowerCase()];
      const g = baseUnit === 'ml' ? ml : ml * densityFor(food);
      return { grams: round1(g), unit_label: `${formatAmount(qty)} ${servingHint}` };
    }
    const pw = pieceWeightFor(food, servingHint);
    if (pw != null) {
      return { grams: round1(qty * pw), unit_label: `${formatAmount(qty)} ${servingHint || 'pz'}` };
    }
    if (servings.length > 0) {
      const perUnitGrams = extractServingUnitGrams(servings[0]);
      return { grams: round1(qty * perUnitGrams), unit_label: `${formatAmount(qty)} ${servingHint || 'porz'}` };
    }
    return { grams: round1(qty), unit_label: baseUnit };
  }

  // 5. Default grams / ml
  return { grams: round1(qty), unit_label: baseUnit };
}
