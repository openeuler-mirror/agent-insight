#!/usr/bin/env node
'use strict';
// Read-only feedback for invalid source quotations; never writes diagnosis artifacts.
const fs = require('node:fs'),
  path = require('node:path');
function feedback(workspace) {
  const { quote_ok, valid_text } = require(
      path.resolve(workspace, 'scripts/verify_output.js')
    ),
    trajectory = JSON.parse(
      fs.readFileSync(path.join(workspace, 'trajectory.json'), 'utf8')
    ),
    output = JSON.parse(
      fs.readFileSync(path.join(workspace, 'output.json'), 'utf8')
    ),
    events = Object.fromEntries(
      trajectory.events.map((e) => [String(e.event_id), e])
    ),
    problems = [];
  function inspect(refs, p, explanations = false) {
    if (!Array.isArray(refs)) return;
    for (const [i, ref] of refs.entries()) {
      if (ref === null || typeof ref !== 'object' || Array.isArray(ref))
        continue;
      const event = events[String(ref.event_id)];
      if (!quote_ok(ref, event))
        problems.push({
          path: `${p}[${i}]`,
          event_id: ref.event_id ?? null,
          problem:
            "Unknown event or quote not found verbatim in that event's input/belief/output/error. Read that original event and copy its text exactly.",
        });
      else if (explanations && !valid_text(ref.explanation))
        problems.push({
          path: `${p}[${i}].explanation`,
          problem: 'A nonempty evidence explanation is required.',
        });
    }
  }
  if (Array.isArray(output))
    for (const [i, g] of output.entries())
      for (const [j, f] of (g && typeof g === 'object' && !Array.isArray(g)
        ? (g.fm_list ?? [])
        : []
      ).entries()) {
        if (!f || typeof f !== 'object' || Array.isArray(f)) continue;
        const prefix = `output[${i}].fm_list[${j}]`;
        inspect(f.evidence, prefix + '.evidence', true);
        for (const [k, impact] of (Array.isArray(f.impacts)
          ? f.impacts
          : []
        ).entries())
          if (impact && typeof impact === 'object' && !Array.isArray(impact))
            inspect(impact.evidence, `${prefix}.impacts[${k}].evidence`);
      }
  return { invalid_source_fields: problems.slice(0, 20) };
}
module.exports = { feedback };
if (require.main === module) {
  try {
    console.log(JSON.stringify(feedback(process.argv[2])));
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
