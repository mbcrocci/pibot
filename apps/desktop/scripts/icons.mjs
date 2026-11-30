// Emits apps/desktop/src/icons.rs from the lucide package the web client uses.
const dir = process.argv[2];
const names = process.argv.slice(3);
const esc = (v) => String(v).replace(/&/g, "&amp;").replace(/"/g, "&quot;");
let out = `//! Lucide icons (https://lucide.dev, ISC), the set the web client draws, as SVG for Rune.
//! Generated from the \`lucide\` package; to add one, add its name in
//! \`scripts/icons.sh\` and rerun it.

use rune::Icon;

`;
for (const name of names) {
  const all = await import(`${dir}/dist/esm/lucide.mjs`);
  const pascal = name.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join("");
  const node = all[pascal];
  if (!node) throw new Error(`no lucide icon ${name}`);
  const body = node.map(([tag, attrs]) => {
    const a = Object.entries(attrs).filter(([k]) => k !== "key").map(([k, v]) => `${k}="${esc(v)}"`).join(" ");
    return `<${tag} ${a}/>`;
  }).join("");
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`;
  const ident = name.toUpperCase().replace(/-/g, "_");
  out += `\npub static ${ident}: Icon = Icon::svg("${name}", r#"${svg}"#);\n`;
}
const agentIcons = names.filter((n) => process.env.AGENT_ICONS.split(",").includes(n));
out += `\n/// An agent's icon by its name (\`AGENT_ICONS\`), or None for an unknown one.\npub fn agent(name: &str) -> Option<&'static Icon> {\n    Some(match name {\n`;
for (const n of agentIcons) out += `        "${n}" => &${n.toUpperCase().replace(/-/g, "_")},\n`;
out += `        _ => return None,\n    })\n}\n`;
process.stdout.write(out);
