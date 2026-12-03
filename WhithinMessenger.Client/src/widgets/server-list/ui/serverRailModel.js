const serverKey = server => String(server.serverId);

export function buildRail(servers, folders) {
  const byId = new Map(servers.map(server => [serverKey(server), server]));
  const owners = new Map();
  const groups = new Map();
  for (const folder of folders) {
    const members = [];
    for (const id of folder.serverIds) {
      const key = String(id);
      if (byId.has(key) && !owners.has(key)) {
        members.push(byId.get(key));
        owners.set(key, folder.id);
      }
    }
    groups.set(folder.id, { key: 'folder:' + folder.id, folder, members });
  }
  const placed = new Set();
  const rail = [];
  for (const server of servers) {
    const key = serverKey(server);
    const owner = owners.get(key);
    if (!owner) rail.push({ key, members: [server] });
    else if (!placed.has(owner)) {
      placed.add(owner);
      rail.push(groups.get(owner));
    }
  }
  return rail;
}

export function serializeRail(rail) {
  return {
    order: rail.flatMap(group => group.members.map(server => server.serverId)),
    folders: rail.filter(group => group.folder).map(group => ({
      ...group.folder, serverIds: group.members.map(server => server.serverId),
    })),
  };
}

function locate(groups, key) {
  return groups.find(group => group.key === key || group.members.some(server => serverKey(server) === key));
}

export function moveRail(rail, source, target, zone) {
  if (source === target) return rail;
  const groups = rail.map(group => ({ ...group, members: [...group.members] }));
  const from = locate(groups, source);
  const to = locate(groups, target);
  if (!from || (!to && zone !== 'end')) return rail;
  const wholeFolder = from.folder && from.key === source;
  if (wholeFolder && from === to) return rail;
  const memberIndex = from.members.findIndex(server => serverKey(server) === source);
  const targetIndex = to?.members.findIndex(server => serverKey(server) === target);
  const member = from.members[memberIndex];
  const block = wholeFolder ? from : { key: source, members: [member] };

  if (!wholeFolder) from.members.splice(memberIndex, 1);
  if (wholeFolder || !from.members.length) groups.splice(groups.indexOf(from), 1);

  if (zone === 'end') groups.push(block);
  else if (!wholeFolder && to.folder && (target !== to.key || zone === 'inside')) {
    const idx = to.members.findIndex(server => serverKey(server) === target);
    const after = zone === 'after' || (zone === 'inside' && (to !== from || memberIndex < targetIndex));
    const at = idx < 0 ? to.members.length : idx + Number(after);
    to.members.splice(at, 0, member);
    // Moving the only member onto its own header keeps its folder.
    if (!groups.includes(to)) return rail;
  } else if (!wholeFolder && !to.folder && zone === 'inside') {
    const id = crypto.randomUUID();
    groups[groups.indexOf(to)] = {
      key: 'folder:' + id, folder: { id, name: 'Новая папка', expanded: false },
      members: [...to.members, member],
    };
  } else {
    // Keep the destination folder together when inserting a top-level block.
    if (!groups.includes(to)) return rail;
    groups.splice(groups.indexOf(to) + Number(zone !== 'before'), 0, block);
  }
  return groups;
}
