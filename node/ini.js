// INI parser/serializer for active.ini (header + [*] + [<model>])

function parse(text) {
  const sections = new Map();
  const header = [];
  let current = null;
  const lines = String(text).split('\n');
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line === '') continue;
    const first = line.charAt(0);
    if (first === ';' || first === '#') continue;
    if (first === '[' && line.endsWith(']')) {
      const name = line.slice(1, -1).trim();
      if (!sections.has(name)) sections.set(name, []);
      current = sections.get(name);
      continue;
    }
    const eq = line.indexOf('=');
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    const value = line.slice(eq + 1).trim();
    if (current) current.push([key, value]);
    else header.push([key, value]);
  }
  return { sections, header };
}

function serialize(opts) {
  const header = opts.header || [];
  const globalSection = opts.globalSection || [];
  const modelSection = opts.modelSection || [];
  const modelSectionName = opts.modelSectionName;
  const mmprojExistsCheck = opts.mmprojExistsCheck || (() => true);
  const log = opts.log || function () {};
  const out = [];
  for (const [k, v] of header) out.push(`${k} = ${v}`);
  if (globalSection.length > 0) {
    out.push('[*]');
    for (const [k, v] of globalSection) out.push(`${k} = ${v}`);
  }
  out.push(`[${modelSectionName}]`);
  let hasLoadOnStartup = false;
  for (const [k, v] of modelSection) {
    if (k === 'mmproj' && !mmprojExistsCheck(v)) {
      log(`mmproj missing: ${v} — disabling multimodal`);
      continue;
    }
    if (k === 'load-on-startup') hasLoadOnStartup = true;
    out.push(`${k} = ${v}`);
  }
  if (!hasLoadOnStartup) out.push('load-on-startup = true');
  return out.join('\n');
}

module.exports = { parse, serialize };
