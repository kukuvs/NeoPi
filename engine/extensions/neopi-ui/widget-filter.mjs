const clean = value => String(value ?? '').replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, '').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').trim();

export function filterNativeWidgets(children, active, tasks, state) {
  if (!active || state.raw) return children.flatMap(child => child.render());
  return children.flatMap(child => {
    const lines = child.render();
    const plain = lines.map(clean);
    const swarm = /^SWARM\s/.test(plain[0] || '');
    if (swarm) state.gate = plain.find(line => line.startsWith('Gate · '))?.split(' · ')[1];
    if (!swarm || !tasks.length) return lines;
    const markers = /corrupt|invalid journal|failure|rewound|foreign_origin/i;
    if (!plain.some(line => /^!\s*/i.test(line) || markers.test(line))) return [];
    return lines.filter(line => /^!\s*/i.test(clean(line)) || markers.test(clean(line)));
  });
}
