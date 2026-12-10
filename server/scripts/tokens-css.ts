// design/tokens.json (copied from the Pie Town design system) → public/css/tokens.css.
//   npm run css
// Daylight is the default; Night follows the device's dark mode, or data-theme="dark".
import { readFileSync, writeFileSync } from "node:fs";

const t = JSON.parse(readFileSync(new URL("../design/tokens.json", import.meta.url), "utf8"));
const [first, ...others] = t.color.themes.map((x: { id: string }) => x.id);
const pick = (v: string | Record<string, string>, theme: string) => (typeof v === "string" ? v : v[theme] ?? v[first]);
const themed = (theme: string) =>
  [...t.color.tokens, ...(t.shadow?.tokens ?? [])].map((k: any) => `  --${k.name}: ${pick(k.value, theme)};`).join("\n");
const fixed = [
  ...["spacing", "radius", "size"].flatMap((f) => (t[f]?.tokens ?? []).map((k: any) => `  --${k.name}: ${k.value};`)),
  ...Object.entries(t.type.families).map(([k, v]) => `  --font-${k}: ${v};`),
].join("\n");
const styles = t.type.groups.flatMap((g: any) => g.styles.map((s: any) => {
  const fam = s.family ?? g.family;
  const props = [`font-family: var(--font-${fam})`, `font-size: ${s.fontSize}`, `line-height: ${s.lineHeight}`, `font-weight: ${s.fontWeight}`];
  if (s.letterSpacing) props.push(`letter-spacing: ${s.letterSpacing}`);
  return `.t-${s.name} { ${props.join("; ")}; }`;
})).join("\n");
const dark = others[0];
const css = `/* Pie Town — generated from design/tokens.json by scripts/tokens-css.ts. Don't edit; run npm run css. */
:root {
  color-scheme: light;
${themed(first)}
${fixed}
}
${dark ? `@media (prefers-color-scheme: dark) {
  :root:not([data-theme="${first}"]) {
    color-scheme: dark;
${themed(dark).replace(/^/gm, "  ")}
  }
}
[data-theme="${dark}"] {
  color-scheme: dark;
${themed(dark)}
}` : ""}
${styles}
`;
writeFileSync(new URL("../public/css/tokens.css", import.meta.url), css);
console.log(`public/css/tokens.css: ${t.color.tokens.length} colours, ${t.type.groups.reduce((n: number, g: any) => n + g.styles.length, 0)} type styles`);
