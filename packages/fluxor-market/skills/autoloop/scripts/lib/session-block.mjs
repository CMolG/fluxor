// What changes from one session of a slot to the next (the picked card, its role, model, effort, tool tier, light
// note) is kept out of the worker prompt, so the prompt is byte-identical at every start and the cache reads it.
// The supervisor writes it at launch; `autoloop.mjs slot` prints it.
import { readFileSync, writeFileSync } from 'node:fs';

/** The per-session values of a launch, from the prompt variables. */
export const sessionData = (vars) => ({
  pick: vars.PICK,
  ...(vars.ROLE ? { role: vars.ROLE } : {}),
  model: vars.MODEL,
  effort: vars.EFFORT,
  tier: vars.TIER,
  light: vars.LIGHT,
});

export const writeSession = (path, vars) => writeFileSync(path, `${JSON.stringify(sessionData(vars), null, 2)}\n`);

/** The block `slot` prints under "This session", and its data; empty when the supervisor wrote none. */
export function sessionBlock(path) {
  let data = null;
  try {
    data = JSON.parse(readFileSync(path, 'utf8'));
  } catch {
    return { data: null, text: '' };
  }
  // The run was resolved for one eligible role before the launch; the session works as that role.
  const role = data.role ? `\n- Work it as the role \`${data.role}\`: the run was resolved for that role.` : '';
  const text = `\n\nThis session:\n- ${data.pick}${role}\n- This session runs model \`${data.model}\` with effort \`${data.effort}\` and tool tier \`${data.tier}\`.\n- ${data.light}`;
  return { data, text };
}
