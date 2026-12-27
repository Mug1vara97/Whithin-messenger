// Private membership check for the call browser. Not exposed by Express or nginx.
module.exports = rooms => {
    const ids = new WeakMap();
    require('node:http').createServer((req, res) => {
        const match = /^\/([a-f0-9-]{36})\/([a-f0-9-]{36})$/.exec(req.url);
        const room = match && rooms.get(match[1]);
        if (!room || !Array.from(room.peers.values()).some(p =>
            p.socket?.connected && p.socket.data.roomId === room.id &&
            String(p.userId).toLowerCase() === match[2])) {
            res.writeHead(403).end();
            return;
        }
        if (!ids.has(room)) ids.set(room,require('node:crypto').randomUUID());
        res.end(ids.get(room));
    }).listen(3099);
};

