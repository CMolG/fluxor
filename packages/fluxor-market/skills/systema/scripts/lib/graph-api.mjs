// API contexts from the Maven modules: one node per directory, an edge per dependency on a sibling.
const ID = /<artifactId>\s*([^<\s]+)\s*<\/artifactId>/g;

/** `{ artifactId, deps }` from a pom.xml's text; deps are every artifactId inside <dependencies>, own id excluded. */
export function readPom(text) {
  const stripped = text.replace(/<parent>[\s\S]*?<\/parent>/, '').replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '');
  const head = stripped.replace(/<dependencies>[\s\S]*$/, '');
  const artifactId = [...head.matchAll(ID)][0]?.[1] ?? null;
  const block = /<dependencies>([\s\S]*?)<\/dependencies>/.exec(stripped)?.[1] ?? '';
  return { artifactId, deps: [...block.matchAll(ID)].map((m) => m[1]).filter((d) => d !== artifactId) };
}

/** A context or app directory's poms: its own pom.xml, else the poms of its submodules one level down. Throws when none is readable. */
export function readModulePoms(fs, path) {
  try { return [readPom(fs.read(`${path}/pom.xml`))]; } catch { /* a context keeps its poms in submodules */ }
  const poms = [];
  let subs = [];
  try { subs = fs.list(path); } catch { /* no directory listing */ }
  for (const sub of subs) { try { poms.push(readPom(fs.read(`${path}/${sub}/pom.xml`))); } catch { /* not a module */ } }
  if (poms.length === 0) throw new Error(`no readable pom.xml in ${path}`);
  return poms;
}
