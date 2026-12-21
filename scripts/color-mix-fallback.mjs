/**
 * Plugin de PostCSS para WebView antiguas sin `color-mix()`: calcula el color al
 * compilar, con los valores del tema claro y del celular, y lo agrega dentro de
 * `@supports not (...)`. En navegadores actuales no cambia nada.
 */
import { readFileSync } from 'node:fs';

const TEST = 'color-mix(in srgb, red 50%, blue)';
const NAMED = { transparent: [0, 0, 0, 0], white: [255, 255, 255, 1], black: [0, 0, 0, 1] };

/** Variables de `:root` del tema y, encima, las de `.mobile-layout`. */
export function themeVariables(root = new URL('..', import.meta.url)) {
  const vars = {};
  for (const [file, selector] of [['src/styles/theme.css', ':root'], ['src/components/layout/MobilePolish.css', '.mobile-layout']]) {
    const css = readFileSync(new URL(file, root), 'utf8');
    for (const block of css.matchAll(new RegExp(`^${selector.replace('.', '\\.')}\\s*\\{([^}]*)\\}`, 'gm'))) {
      for (const [, name, value] of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[name] = value.trim();
    }
  }
  return vars;
}

function parseColor(text) {
  const value = text.trim().toLowerCase();
  if (NAMED[value]) return NAMED[value];
  let hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/.exec(value)?.[1];
  if (hex) {
    if (hex.length === 3) hex = [...hex].map(c => c + c).join('');
    return [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16)).concat(1);
  }
  const rgb = /^rgba?\(([^)]+)\)$/.exec(value)?.[1].split(',').map(Number);
  return rgb && rgb.every(Number.isFinite) && rgb.length >= 3 ? [rgb[0], rgb[1], rgb[2], rgb[3] ?? 1] : null;
}

function mix(first, second) {
  const part = text => {
    const match = /^(.*?)(?:\s+([\d.]+)%)?$/.exec(text.trim());
    return { color: parseColor(match[1]), weight: match[2] === undefined ? null : Number(match[2]) / 100 };
  };
  const a = part(first), b = part(second);
  if (!a.color || !b.color) return null;
  const wa = a.weight ?? (b.weight === null ? 0.5 : 1 - b.weight);
  const wb = b.weight ?? 1 - wa;
  const alpha = a.color[3] * wa + b.color[3] * wb;
  const channel = i => (alpha === 0 ? 0 : Math.round((a.color[i] * a.color[3] * wa + b.color[i] * b.color[3] * wb) / alpha));
  return `rgba(${channel(0)}, ${channel(1)}, ${channel(2)}, ${Math.round(alpha * 1000) / 1000})`;
}

/** Devuelve el valor sin `var()` ni `color-mix()`, o null si no se puede calcular. */
export function resolveValue(value, vars, depth = 0) {
  if (depth > 10) return null;
  let text = value;
  const variable = /var\(\s*(--[\w-]+)\s*\)/;
  while (variable.test(text)) {
    const [whole, name] = variable.exec(text);
    const resolved = vars[name] === undefined ? null : resolveValue(vars[name], vars, depth + 1);
    if (resolved === null) return null;
    text = text.replace(whole, resolved);
  }
  const inner = /color-mix\(\s*in srgb\s*,((?:[^()]|rgba?\([^()]*\))*)\)/;
  while (inner.test(text)) {
    const [whole, args] = inner.exec(text);
    const parts = args.split(/,(?![^()]*\))/);
    const result = parts.length === 2 ? mix(parts[0], parts[1]) : null;
    if (result === null) return null;
    text = text.replace(whole, result);
  }
  return text.includes('color-mix(') ? null : text;
}

export const colorMixFallback = (vars = themeVariables()) => ({
  postcssPlugin: 'color-mix-fallback',
  OnceExit(root, { AtRule, Rule }) {
    const found = [];
    root.walkRules(rule => {
      if (rule.parent.type === 'atrule' && /keyframes/.test(rule.parent.name)) return;
      const declarations = rule.nodes.flatMap(node => {
        if (node.type !== 'decl' || !node.value.includes('color-mix(')) return [];
        const value = resolveValue(node.value, vars);
        return value === null ? [] : [node.clone({ value })];
      });
      if (declarations.length > 0) found.push([rule, declarations]);
    });
    for (const [rule, declarations] of found) {
      const copy = new Rule({ selector: rule.selector });
      copy.append(declarations);
      const supports = new AtRule({ name: 'supports', params: `not (color: ${TEST})` });
      supports.append(copy);
      rule.after(supports);
    }
  },
});
colorMixFallback.postcss = true;
