// ── NLP Input Parser ──

const monthNames = {
  'jan': '01', 'january': '01', 'feb': '02', 'february': '02',
  'mar': '03', 'march': '03', 'apr': '04', 'april': '04',
  'may': '05', 'jun': '06', 'june': '06', 'jul': '07', 'july': '07',
  'aug': '08', 'august': '08', 'sep': '09', 'sept': '09', 'september': '09',
  'oct': '10', 'october': '10', 'nov': '11', 'november': '11',
  'dec': '12', 'december': '12'
};

export function guessType(category) {
  const cat = category.toLowerCase();
  const incomeKeywords = ['salary', 'income', 'bonus', 'dividend', 'incoming', 'rent received', 'interest'];
  const emiKeywords = ['loan', 'emi', 'lic', 'insurance'];
  const savingKeywords = ['saving', 'mf saving', 'land saving', 'bhima'];
  if (incomeKeywords.some(k => cat.includes(k))) return 'Income';
  if (emiKeywords.some(k => cat.includes(k))) return 'EMI';
  if (savingKeywords.some(k => cat.includes(k))) return 'Saving';
  return 'Expense';
}

// Longest names first so "january" is not read as "jan" + "uary".
const MONTH_ALTERNATION = Object.keys(monthNames).sort((a, b) => b.length - a.length).join('|');
const MONTH_NAME_RE = new RegExp(`\\b(${MONTH_ALTERNATION})\\b\\.?(?:\\s+'?(\\d{4}|\\d{2})\\b(?![.,]\\d))?`);
const ISO_MONTH_RE = /\b((?:19|20)\d{2})-(0[1-9]|1[0-2])\b/;

// A number with an optional currency word in front and an optional size word
// behind: "₹500", "rs. 1,200", "1.5k", "2 lakh", "1.2cr". A lone "l" must touch
// the number ("1.5l") so that "2 l milk" is not read as two lakh.
const AMOUNT_RE = /(₹|\brs\.?|\binr)?\s*(\d[\d,]*(?:\.\d+)?)(?:\s*(k|lakhs?|lacs?|crores?|cr)|(l))?(?![a-z0-9])/g;
const MULTIPLIER = { k: 1e3, l: 1e5, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, cr: 1e7, crore: 1e7, crores: 1e7 };

// Years someone would plausibly be entering: the last 15 and the next one.
// Anything else after a month name ("rent jan 2000") is the amount.
const isLikelyYear = (n, now) => n >= now.getFullYear() - 15 && n <= now.getFullYear() + 1;
const ym = (year, monthIndex) => {
  const d = new Date(year, monthIndex, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
};
const cut = (text, start, length) => `${text.slice(0, start)} ${text.slice(start + length)}`;

/**
 * Reads a quick-add line such as "rent 12000 jan 2026" or "paid 1.5k for food".
 *
 * The date is taken out first, so a year is never mistaken for the amount:
 *   - "2026-01" is a month.
 *   - A four-digit number right after a month name is its year when it is a
 *     recent one (the last 15 years or next year); "rent jan 2000" is ₹2,000.
 *   - A two-digit number right after a month name is its year only when the
 *     line has another number to be the amount ("groceries may 25 500"), so
 *     "coffee jan 50" still means ₹50.
 * The amount is then the first number that carries a currency sign or a size
 * suffix, or else the first number left.
 *
 * `now` is injectable for tests.
 */
export function parseNLPInput(text, knownCategories = [], now = new Date()) {
  const result = { month: null, category: null, amount: null, type: null };
  if (!text || text.trim().length < 3) return null;

  let work = text.toLowerCase().trim();

  // 1. Month: take the date words out of the line
  const monthMatch = work.match(MONTH_NAME_RE);
  if (monthMatch) {
    const [whole, name, digits] = monthMatch;
    const rest = cut(work, monthMatch.index, whole.length);
    let year = null;
    if (digits && digits.length === 4 && isLikelyYear(Number(digits), now)) year = digits;
    else if (digits && digits.length === 2 && /\d/.test(rest)) year = `20${digits}`;

    if (year) {
      work = rest;
    } else {
      // The number after the month (if any) is not a year: leave it in the line
      const nameOnly = whole.slice(0, name.length);
      work = cut(work, monthMatch.index, nameOnly.length);
      year = String(now.getFullYear());
    }
    result.month = `${year}-${monthNames[name]}`;
  }

  const isoMatch = work.match(ISO_MONTH_RE);
  if (isoMatch) {
    if (!result.month) result.month = `${isoMatch[1]}-${isoMatch[2]}`;
    work = cut(work, isoMatch.index, isoMatch[0].length);
  }

  if (!result.month) {
    if (work.includes('last month')) result.month = ym(now.getFullYear(), now.getMonth() - 1);
    else if (work.includes('this month')) result.month = ym(now.getFullYear(), now.getMonth());
  }

  // 2. Amount
  let chosen = null;
  for (const m of work.matchAll(AMOUNT_RE)) {
    const marked = Boolean(m[1] || m[3] || m[4]);
    if (!chosen || (marked && !chosen.marked)) chosen = { m, marked };
    if (marked) break;
  }
  if (chosen) {
    const { m } = chosen;
    const value = parseFloat(m[2].replace(/,/g, '')) * (MULTIPLIER[m[3] || m[4]] || 1);
    if (Number.isFinite(value) && value > 0) {
      result.amount = Math.round(value * 100) / 100;
      work = cut(work, m.index, m[0].length);
    }
  }

  // 3. Category: what is left once filler words and stray numbers are gone
  const remaining = work
    .replace(/₹|\b(rs|inr)\b\.?/g, ' ')
    .replace(/\b(spent|paid|expense|for|on|in|of|the|my|a|an|is|was|to|at|from)\b/g, ' ')
    .replace(/\b(last|this|next|month)\b/g, ' ')
    .replace(/\b\d[\d,.]*\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  let bestMatch = null;
  let bestScore = 0;

  if (remaining) {
    const words = remaining.split(' ').filter(w => w.length > 2);
    knownCategories.forEach(cat => {
      const catLower = cat.toLowerCase();
      if (remaining.includes(catLower) || catLower.includes(remaining)) {
        const score = catLower.length;
        if (score > bestScore) {
          bestScore = score;
          bestMatch = cat;
        }
      }
      const firstWord = catLower.split(' ')[0];
      words.forEach(word => {
        if (catLower.includes(word) || (firstWord && word.includes(firstWord))) {
          const s = word.length;
          if (s > bestScore) {
            bestScore = s;
            bestMatch = cat;
          }
        }
      });
    });
  }

  if (bestMatch) {
    result.category = bestMatch;
    result.type = guessType(bestMatch);
  } else if (remaining.length > 1) {
    result.category = remaining.split(' ').map(w => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
    result.type = 'Expense';
  }

  // Default month to current if not set
  if (!result.month) result.month = ym(now.getFullYear(), now.getMonth());

  if (!result.type) result.type = 'Expense';

  return result.amount ? result : null;
}
