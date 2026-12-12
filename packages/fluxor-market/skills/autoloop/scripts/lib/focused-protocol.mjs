// A worker selected by the supervisor receives its phase's original instructions. The complete rendered
// protocol is stored alongside its working context so a different phase, sweep, or unusual case can be opened.
export function focusedProtocol(rendered, status, cli, authorWindow) {
  const refine = status === 'refine';
  const buildPhase = /^(todo|doing|ready)$/.test(status);
  if (!refine && !buildPhase && status !== 'review') return rendered;
  const markers = ['\n2. **Resume before you pick.', '\n4. **Run on the card', '\n5. **Author:', '\n6. **Reviewer:', '\n7. **Shared resources.'];
  const [resume, plan, build, review, resources] = markers.map(marker => rendered.indexOf(marker));
  const refineOnly = rendered.indexOf(' Keep Refine changes on the', plan);
  if (resume < 0 || plan <= resume || refineOnly <= plan || build <= refineOnly || review <= build || resources <= review) return rendered;
  return [rendered.slice(0, resume),
    `\nResume or claim the exact assigned card with ${cli} slot and ${cli} claim <KEY>. Honor other holders, the active sprint, open human requests and the project work protocol. Report the machine and the assigned role to the board. The supervisor verified the run before launch. The checkpoint below supplies the card's description and plan. Use a focused read for new evidence or changed state, and check the authoritative version before a write. If the assignment changes, return it to the supervisor.`,
    rendered.slice(plan, refine ? (authorWindow ? review : build) : refineOnly),
    ...(refine ? [] : [rendered.slice(buildPhase ? build : review, buildPhase ? review : resources)]),
    rendered.slice(resources),
    '\nThe full rendered worker protocol is in the file named by AUTOLOOP_PROTOCOL. It includes every phase and the complete recovery procedure.'].join('\n');
}
