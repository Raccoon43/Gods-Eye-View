import { formatNumber, getLocale, isolate, msg, t } from '../i18n/index.js';

// Unit ids stay English in data, params and AI-tool readings; only the label
// shown on the page is translated. dBZ and °C read the same in every language.
const UNIT_LABELS = Object.freeze({
  'km/h': msg('km/h'),
  'm/s': msg('m/s'),
  mph: msg('mph'),
  hPa: msg('hPa'),
  kt: msg('kt'),
  kts: msg('kts'),
  ft: msg('ft'),
  'ft/min': msg('ft/min'),
  km: msg('km'),
  m: msg('m'),
  h: msg('h'),
  min: msg('min'),
  s: msg('s'),
  dB: msg('dB'),
});

/** The display label for a unit id; unknown units pass through unchanged. */
export function unitLabel(unit) {
  return Object.hasOwn(UNIT_LABELS, unit) ? t(UNIT_LABELS[unit]) : unit || '';
}

/**
 * What goes between a number and its unit label: a no-break space, except
 * before a Japanese unit word, which follows the number directly (5分, 1時間).
 */
export function quantitySeparator(label) {
  return getLocale() === 'ja' &&
    /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(label)
    ? ''
    : '\u00a0';
}

/**
 * A number and its unit that never break apart: "22,0 км/ч". Readings carry
 * no digit grouping ("1008 hPa"), as on weather charts.
 */
export function formatQuantity(value, unit, options) {
  const label = unitLabel(unit);
  const number = formatNumber(value, { useGrouping: false, ...options });
  return label
    ? isolate(`${number}${quantitySeparator(label)}${label}`)
    : number;
}

/**
 * Localized "40 s", "12 min", "1 h 5 min" (the rounding of
 * `formatRouteDuration` in src/data/routeSteps.js); never broken apart.
 * @param {number} seconds
 * @returns {string}
 */
export function routeDurationText(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '';
  const wholeSeconds = Math.round(seconds);
  if (wholeSeconds < 60) return formatQuantity(wholeSeconds, 's');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return formatQuantity(minutes, 'min');
  const hours = formatQuantity(Math.floor(minutes / 60), 'h');
  const rest = minutes % 60;
  if (!rest) return hours;
  // "1 h 5 min"; Japanese runs the parts together: 1時間5分.
  return `${hours}${quantitySeparator(unitLabel('h'))}${formatQuantity(rest, 'min')}`;
}

/**
 * A legend stop such as "0.1", "-40" or "300+" in the active language.
 * Anything that is not a plain number is shown as given. In right-to-left
 * text the stop is isolated, so its sign stays where it is written ("300+",
 * "-40") instead of moving to the other side of the number.
 */
export function formatScaleLabel(label) {
  const match = /^(-?\d+(?:\.\d+)?)(\+?)$/.exec(String(label ?? ''));
  if (!match) return String(label ?? '');
  const decimals = match[1].split('.')[1]?.length || 0;
  return isolate(
    `${formatNumber(Number(match[1]), {
      useGrouping: false,
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    })}${match[2]}`,
  );
}

/**
 * A legend range with its unit: "960 — 1050+ hPa". The unit stays with the
 * last number. In right-to-left text the unit is isolated as well, so a Latin
 * unit keeps its own order ("°C", not "C°"). Units a source supplied as data
 * (`verbatim`) are shown as given.
 */
export function formatScaleRange(low, high, units, verbatim = false) {
  const unit = verbatim ? units || '' : unitLabel(units);
  const range = `${formatScaleLabel(low)} — ${formatScaleLabel(high)}`;
  return unit ? `${range}\u00a0${isolate(unit)}` : range;
}
