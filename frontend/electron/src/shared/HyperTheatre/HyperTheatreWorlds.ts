import { formatHex, modeLrgb, modeOklab, modeOklch, modeRgb, toGamut, useMode, wcagContrast } from 'culori/fn';
import type { HyperTheatreBackdrop, HyperTheatreFontId, HyperTheatreMode, HyperTheatreWorldId } from './HyperTheatreContract';

/** Art direction of one world (docs/HYPER_THEATRE.md section 9). Hues in degrees, chroma in OKLCH. */
export interface HyperTheatreWorld {
  name: { en: string; he: string };
  fonts: { display: HyperTheatreFontId; body: HyperTheatreFontId };
  radius: number;
  backdrop: HyperTheatreBackdrop;
  spring: { stiffness: number; damping: number };
  neutralHue: number; neutralChroma: number;
  accentHue: number; accentChroma: number;
}

export const HYPER_THEATRE_WORLD: Record<HyperTheatreWorldId, HyperTheatreWorld> = {
  paper: { name: { en: 'Paper', he: 'נייר' }, fonts: { display: 'fraunces', body: 'heebo' }, radius: 14, backdrop: 'grain', spring: { stiffness: 220, damping: 26 }, neutralHue: 75, neutralChroma: 0.012, accentHue: 40, accentChroma: 0.15 },
  midnight: { name: { en: 'Midnight', he: 'חצות' }, fonts: { display: 'heebo', body: 'heebo' }, radius: 18, backdrop: 'aurora', spring: { stiffness: 180, damping: 22 }, neutralHue: 270, neutralChroma: 0.025, accentHue: 285, accentChroma: 0.17 },
  garden: { name: { en: 'Garden', he: 'גן' }, fonts: { display: 'frank', body: 'rubik' }, radius: 20, backdrop: 'waves', spring: { stiffness: 200, damping: 20 }, neutralHue: 130, neutralChroma: 0.015, accentHue: 150, accentChroma: 0.13 },
  arcade: { name: { en: 'Arcade', he: 'ארקייד' }, fonts: { display: 'rubik', body: 'rubik' }, radius: 8, backdrop: 'stars', spring: { stiffness: 420, damping: 24 }, neutralHue: 300, neutralChroma: 0.020, accentHue: 340, accentChroma: 0.22 },
  sunroom: { name: { en: 'Sunroom', he: 'מרפסת' }, fonts: { display: 'rubik', body: 'rubik' }, radius: 24, backdrop: 'mesh', spring: { stiffness: 260, damping: 22 }, neutralHue: 80, neutralChroma: 0.018, accentHue: 65, accentChroma: 0.16 },
  ink: { name: { en: 'Ink', he: 'דיו' }, fonts: { display: 'frank', body: 'heebo' }, radius: 4, backdrop: 'none', spring: { stiffness: 300, damping: 32 }, neutralHue: 0, neutralChroma: 0.002, accentHue: 25, accentChroma: 0.20 },
  blueprint: { name: { en: 'Blueprint', he: 'שרטוט' }, fonts: { display: 'heebo', body: 'heebo' }, radius: 6, backdrop: 'grain', spring: { stiffness: 380, damping: 34 }, neutralHue: 240, neutralChroma: 0.030, accentHue: 240, accentChroma: 0.16 },
  aurora: { name: { en: 'Aurora', he: 'זוהר' }, fonts: { display: 'fraunces', body: 'rubik' }, radius: 22, backdrop: 'aurora', spring: { stiffness: 160, damping: 20 }, neutralHue: 230, neutralChroma: 0.020, accentHue: 190, accentChroma: 0.14 },
};

/** CSS font stacks per family. Fraunces has no Hebrew, so its stack falls back to HyperFrank. */
export const HYPER_THEATRE_FONT_STACK: Record<HyperTheatreFontId, string> = {
  heebo: '"HyperHeebo", system-ui, "Segoe UI", Arial, sans-serif',
  rubik: '"HyperRubik", system-ui, "Segoe UI", Arial, sans-serif',
  frank: '"HyperFrank", Georgia, "Times New Roman", serif',
  fraunces: '"HyperFraunces", "HyperFrank", Georgia, "Times New Roman", serif',
};

/** Fixed lightness per role and mode (OKLCH L). */
const ROLE_L = {
  light: { bg: 0.975, surface: 0.995, raised: 0.945, line: 0.89, ink: 0.22, muted: 0.48, accent: 0.55 },
  dark: { bg: 0.17, surface: 0.215, raised: 0.265, line: 0.35, ink: 0.95, muted: 0.74, accent: 0.75 },
} as const;
const STEPS = [50, 100, 200, 300, 400, 500, 600, 700, 800, 900, 950] as const;
const NEUTRAL_L = [0.985, 0.967, 0.928, 0.872, 0.707, 0.551, 0.446, 0.373, 0.278, 0.21, 0.13];
const ACCENT_L = [0.97, 0.932, 0.882, 0.809, 0.707, 0.623, 0.546, 0.488, 0.424, 0.379, 0.282];
const ACCENT_C = [0.15, 0.3, 0.45, 0.65, 0.85, 1, 1, 0.95, 0.8, 0.65, 0.45];
const STATUS_HUE = { success: 150, warning: 80, danger: 25 } as const;
const STATUS_CHROMA = 0.15;
const INK_LIGHT = 0.99, INK_DARK = 0.15;

type Gamut = (color: { mode: 'oklch'; l: number; c: number; h: number }) => object;
let gamut: Gamut | undefined;
/** Gamut-mapped sRGB hex of an OKLCH colour (culori keeps L and h and reduces chroma). */
function hex(l: number, c: number, h: number): string {
  if (!gamut) {
    useMode(modeOklch); useMode(modeOklab); useMode(modeLrgb); useMode(modeRgb);
    gamut = toGamut('rgb', 'oklch') as unknown as Gamut;
  }
  return formatHex(gamut!({ mode: 'oklch', l: Math.min(1, Math.max(0, l)), c, h: ((h % 360) + 360) % 360 }) as Parameters<typeof formatHex>[0])!;
}
const contrast = (a: string, b: string) => wcagContrast(a, b);
const round = (value: number) => Math.round(value * 1000) / 1000;

/**
 * Move a foreground lightness in `direction` by 0.01 until every background meets `floor`.
 * Light mode moves darker, dark mode lighter, so each step only increases contrast.
 */
function nudge(l: number, c: number, h: number, direction: 1 | -1, check: (color: string) => boolean): { l: number; color: string } {
  let color = hex(l, c, h);
  for (let step = 0; step < 100 && !check(color) && l > 0 && l < 1; step++) { l = round(l + direction * 0.01); color = hex(l, c, h); }
  return { l, color };
}

const cache = new Map<string, Record<`--hy-${string}`, string>>();

/** CSS custom properties (`--hy-*`) for one world and mode; `hue` replaces the accent hue. */
export function hyperTheatreTokens(world: HyperTheatreWorldId, mode: HyperTheatreMode, hue?: number): Record<`--hy-${string}`, string> {
  const look = HYPER_THEATRE_WORLD[world] ?? HYPER_THEATRE_WORLD.paper;
  const accentHue = typeof hue === 'number' && Number.isFinite(hue) ? ((Math.round(hue) % 360) + 360) % 360 : look.accentHue;
  const id = `${world}:${mode}:${accentHue}`;
  const cached = cache.get(id);
  if (cached) return { ...cached };
  const L = ROLE_L[mode], away = mode === 'light' ? -1 : 1;
  const { neutralHue: nh, neutralChroma: nc, accentChroma: ac } = look;
  const bg = hex(L.bg, nc, nh), surface = hex(L.surface, nc, nh), raised = hex(L.raised, nc, nh), line = hex(L.line, nc, nh);
  const ink = nudge(L.ink, nc, nh, away, color => contrast(color, bg) >= 7 && contrast(color, surface) >= 7 && contrast(color, raised) >= 7).color;
  const muted = nudge(L.muted, nc, nh, away, color => contrast(color, bg) >= 4.5 && contrast(color, surface) >= 4.5).color;
  const inkFor = (color: string) => {
    const light = hex(INK_LIGHT, 0, 0), dark = hex(INK_DARK, 0, 0);
    return contrast(light, color) >= contrast(dark, color) ? light : dark;
  };
  // Accent: first readable on the canvas, then its ink (the better of near-white and near-black) readable on it.
  const accent = nudge(L.accent, ac, accentHue, away, color => contrast(color, bg) >= 3 && contrast(inkFor(color), color) >= 4.5).color;
  const accent2 = nudge(L.accent, ac, accentHue + 60, away, color => contrast(color, bg) >= 3).color;
  const status = Object.fromEntries(Object.entries(STATUS_HUE).map(([name, statusHue]) => [`--hy-${name}`,
    nudge(L.accent, STATUS_CHROMA, statusHue, away, color => contrast(color, bg) >= 4.5 && contrast(color, surface) >= 4.5).color]));
  const tokens: Record<`--hy-${string}`, string> = {
    '--hy-bg': bg, '--hy-surface': surface, '--hy-raised': raised, '--hy-line': line,
    '--hy-ink': ink, '--hy-muted': muted, '--hy-accent': accent, '--hy-accent-ink': inkFor(accent), '--hy-accent-2': accent2,
    ...status,
    '--hy-font-display': HYPER_THEATRE_FONT_STACK[look.fonts.display], '--hy-font-body': HYPER_THEATRE_FONT_STACK[look.fonts.body],
    '--hy-radius': `${look.radius}px`,
  };
  // Ramps are identical in both modes: `bg-gray-900` is dark in light and dark mode alike.
  STEPS.forEach((step, index) => {
    tokens[`--hy-n-${step}`] = hex(NEUTRAL_L[index], nc, nh);
    tokens[`--hy-a-${step}`] = hex(ACCENT_L[index], ac * ACCENT_C[index], accentHue);
  });
  cache.set(id, tokens);
  return { ...tokens };
}

const block = (selector: string, tokens: Record<string, string>) => `${selector}{${Object.entries(tokens).map(([name, value]) => `${name}:${value}`).join(';')}}`;

/** `:root[data-theme=light]` (also the default) and `:root[data-theme=dark]` blocks for a world. */
export function hyperTheatreThemeCss(world: HyperTheatreWorldId, hue?: number): string {
  return block(':root,:root[data-theme=light]', { 'color-scheme': 'light', ...hyperTheatreTokens(world, 'light', hue) }) + '\n'
    + block(':root[data-theme=dark]', { 'color-scheme': 'dark', ...hyperTheatreTokens(world, 'dark', hue) });
}
