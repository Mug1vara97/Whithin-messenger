const { randomUUID } = require('node:crypto');

function snapshot(room, id) {
    const music = room.music;
    if (!music) return { roomId: room.id, active: false, queue: [], playing: false, position: 0 };
    const elapsed = music.startedAt === null ? 0 : Date.now() - music.startedAt;
    return {
        roomId: room.id,
        active: true,
        queue: music.queue.map(({ owner, ...track }) => ({ ...track, mine: owner === id })),
        playing: music.startedAt !== null,
        position: (music.offset + elapsed) / 1000,
    };
}

function publish(room) {
    for (const peer of room.peers.values()) {
        if (peer.socket?.data.roomId === room.id) {
            peer.socket.emit('roomMusicState', snapshot(room, peer.id));
        }
    }
}

function advance(room) {
    const music = room.music;
    clearTimeout(music.timer);
    music.queue.shift();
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
    if (!music) return;
    const remaining = Array.from(room.peers.values()).some(peer =>
        peer.id !== id && peer.socket?.data.roomId === room.id);
    if (!remaining) {
        clearTimeout(music.timer);
        delete room.music;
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
        } else if (index === 0 && request.action === 'skip') {
            return advance(room);
        } else if (index === 0 && request.action === 'pause' && music.startedAt !== null) {
            clearTimeout(music.timer);
            music.offset += Date.now() - music.startedAt;
            music.startedAt = null;
        } else if (index === 0 && request.action === 'play' && music.startedAt === null) {
            start(room);
        } else return 'Действие недоступно';
    }
    publish(room);
}

function attachRoomMusic(socket, rooms, scheduleChannelUpdate) {
    socket.on('roomMusic', (request, reply) => {
        if (typeof reply !== 'function') return;
        const room = rooms.get(socket.data.roomId);
        const peer = room?.peers.get(socket.id);
        if (!peer?.serverId || room.id !== request?.roomId) return reply('Подключитесь к голосовому каналу');
        if (request.action === 'sync') {
            socket.emit('roomMusicState', snapshot(room, socket.id));
        } else if (request.action === 'join') {
            if (!room.music) {
                room.music = { queue: [], offset: 0, startedAt: null };
                publish(room);
                scheduleChannelUpdate(room.id);
            } else socket.emit('roomMusicState', snapshot(room, socket.id));
        } else if (request.action === 'stop') {
            clearTimeout(room.music?.timer);
            delete room.music;
            publish(room);
            scheduleChannelUpdate(room.id);
        } else if (request.action !== 'leave') {
            if (!room.music) return reply('Сначала включите Whithin DJ');
            return reply(command(room, peer, request) || null);
        }
        reply(null);
    });
}

module.exports = { attachRoomMusic, leaveMusic };
