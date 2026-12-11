const { randomInt, randomUUID } = require('node:crypto');

const SPIN_DURATION_MS = 4500;

function getParticipantOptions(room, excludedUserIds) {
    const excluded = new Set(Array.isArray(excludedUserIds) ? excludedUserIds.slice(0, 256) : []);
    const names = new Map();
    for (const peer of room.peers.values()) {
        if (peer.socket?.data.roomId !== room.id) continue;
        const userId = String(peer.userId || peer.id);
        if (!excluded.has(userId)) names.set(userId, String(peer.name || 'Участник').trim().slice(0, 60));
    }
    return [...names.values()];
}

function getCustomOptions(options) {
    if (!Array.isArray(options) || options.length > 32) return [];
    return options.filter(value => typeof value === 'string').map(value => value.trim().slice(0, 60)).filter(Boolean);
}

function snapshot(room) {
    const spin = room.wheelSpin;
    if (!spin) return null;
    const { startedAt, ...result } = spin;
    return { ...result, elapsedMs: Math.max(0, Date.now() - startedAt) };
}

function attachRoomWheel(socket, rooms) {
    socket.on('roomWheel', (request, reply) => {
        if (typeof reply !== 'function') return;
        const room = rooms.get(socket.data.roomId);
        const peer = room?.peers.get(socket.id);
        if (!peer?.serverId || String(room.id) !== String(request?.roomId)) {
            return reply({ error: 'Подключитесь к голосовому каналу' });
        }
        if (request.action === 'sync') return reply({ spin: snapshot(room) });
        if (request.action === 'prepare') {
            if (request.mode !== 'participants' && request.mode !== 'custom') {
                return reply({ error: 'Выберите источник вариантов' });
            }
            const options = request.mode === 'participants'
                ? getParticipantOptions(room, request.excludedUserIds)
                : getCustomOptions(request.options);
            if (options.length < 2) return reply({ error: 'Нужно хотя бы два варианта' });
            peer.wheelDraft = { id: randomUUID(), roomId: room.id, options };
            return reply({ draft: peer.wheelDraft });
        }
        if (request.action !== 'spin') return reply({ error: 'Неизвестное действие' });

        const draft = peer.wheelDraft;
        if (!draft || draft.id !== request.draftId || draft.roomId !== room.id) {
            return reply({ error: 'Подготовьте колесо заново' });
        }
        const now = Date.now();
        if (room.wheelSpin && now - room.wheelSpin.startedAt < SPIN_DURATION_MS) {
            return reply({ error: 'Колесо уже крутится' });
        }
        room.wheelSpin = {
            id: randomUUID(),
            roomId: room.id,
            draftId: draft.id,
            options: draft.options,
            winnerIndex: randomInt(draft.options.length),
            durationMs: SPIN_DURATION_MS,
            startedAt: now,
        };
        const spin = snapshot(room);
        for (const participant of room.peers.values()) {
            if (participant.socket?.data.roomId === room.id) participant.socket.emit('roomWheelSpin', spin);
        }
        reply({ spin });
    });
}

module.exports = { attachRoomWheel };
