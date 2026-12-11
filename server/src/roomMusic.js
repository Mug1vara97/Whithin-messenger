const { randomUUID } = require('node:crypto');

function snapshot(room, id) {
    const music = room.music;
    const elapsed = music.startedAt === null ? 0 : Date.now() - music.startedAt;
    return {
        roomId: room.id,
        listeners: music.members.size,
        majority: Math.floor(music.members.size / 2) + 1,
        skipVotes: music.skip.size,
        toggleVotes: music.toggle.size,
        votedSkip: music.skip.has(id),
        votedToggle: music.toggle.has(id),
        queue: music.queue.map(({ owner, ...track }) => ({ ...track, mine: owner === id })),
        playing: music.startedAt !== null,
        position: (music.offset + elapsed) / 1000,
    };
}

function publish(room) {
    for (const id of room.music.members) {
        room.peers.get(id)?.socket.emit('roomMusicState', snapshot(room, id));
    }
}

function advance(room) {
    const music = room.music;
    clearTimeout(music.timer);
    music.queue.shift();
    music.skip.clear();
    music.toggle.clear();
    music.offset = 0;
    music.startedAt = null;
    if (music.queue.length) start(room);
    publish(room);
}

function start(room) {
    const music = room.music;
    music.startedAt = Date.now();
    music.timer = setTimeout(() => advance(room), music.queue[0].durationSeconds * 1000 - music.offset);
}

function leaveMusic(room, id) {
    const music = room.music;
    if (!music?.members.delete(id)) return;
    if (!music.members.size) {
        clearTimeout(music.timer);
        delete room.music;
    } else {
        music.skip.delete(id);
        music.toggle.delete(id);
        resolveVotes(room);
    }
}

function cleanTrack(track, peer) {
    if (typeof track?.videoId !== 'string' || !/^(?:[\w-]{11}|(?:it|sc)-\d{1,20})$/.test(track.videoId)
        || track.videoId.startsWith('lf-') || typeof track.title !== 'string' || !track.title.trim()
        || !Number.isInteger(track.durationSeconds) || track.durationSeconds < 1
        || track.durationSeconds > 21600) return null;
    return {
        id: randomUUID(),
        owner: peer.id,
        videoId: track.videoId,
        title: track.title.trim().slice(0, 180),
        artist: typeof track.artist === 'string' ? track.artist.slice(0, 120) : '',
        durationSeconds: track.durationSeconds,
        addedBy: String(peer.name).slice(0, 80),
    };
}

function resolveVotes(room) {
    const music = room.music;
    if (music.skip.size > music.members.size / 2) return advance(room);
    if (music.toggle.size > music.members.size / 2) {
        music.toggle.clear();
        if (music.startedAt === null) start(room);
        else {
            clearTimeout(music.timer);
            music.offset += Date.now() - music.startedAt;
            music.startedAt = null;
        }
    }
    publish(room);
}

function command(room, peer, request) {
    const music = room.music;
    if (request.action === 'add') {
        if (music.queue.length >= 50) return 'В очереди уже 50 треков';
        const track = cleanTrack(request.track, peer);
        if (!track) return 'Выберите трек с известной длительностью до 6 часов';
        music.queue.push(track);
        if (music.queue.length === 1) start(room);
    } else {
        const index = music.queue.findIndex(track => track.id === request.id);
        if (index < 0) return 'Очередь уже изменилась';
        if (request.action === 'remove' && index > 0 && music.queue[index].owner === peer.id) {
            music.queue.splice(index, 1);
        } else if (index === 0 && (request.action === 'skip' ||
            request.action === (music.startedAt === null ? 'play' : 'pause'))) {
            const votes = request.action === 'skip' ? music.skip : music.toggle;
            if (request.vote === true) votes.add(peer.id);
            else votes.delete(peer.id);
            return resolveVotes(room);
        } else return 'Действие недоступно';
    }
    publish(room);
}

function attachRoomMusic(socket, rooms) {
    socket.on('roomMusic', (request, reply) => {
        if (typeof reply !== 'function') return;
        const room = rooms.get(socket.data.roomId);
        const peer = room?.peers.get(socket.id);
        if (!peer?.serverId || room.id !== request?.roomId) return reply('Подключитесь к голосовому каналу');
        if (request.action === 'join') {
            room.music ??= {
                members: new Set(), queue: [], skip: new Set(), toggle: new Set(), offset: 0, startedAt: null,
            };
            room.music.members.add(socket.id);
            publish(room);
            return reply(null);
        }
        if (!room.music?.members.has(socket.id)) return reply('Подключитесь к музыке');
        if (request.action === 'leave') leaveMusic(room, socket.id);
        else if (request.action === 'sync') socket.emit('roomMusicState', snapshot(room, socket.id));
        else return reply(command(room, peer, request) || null);
        reply(null);
    });
}

module.exports = { attachRoomMusic, leaveMusic };
