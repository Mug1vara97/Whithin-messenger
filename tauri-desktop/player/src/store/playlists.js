import { create } from 'zustand';
import { invoke } from '../lib/tauri';

const KEY = 'whithin.music.playlists.v1';
const SYNC_KEY = 'whithin.music.playlists.sync.v1';
let syncing = false;

const portable = (lists) => lists.map(({ id, title, tracks }) => {
  const online = tracks.filter((track) => !track.videoId.startsWith('lf-'));
  return { id, title, trackIds: online.map((track) => track.videoId), tracks: online.map(
    ({ videoId, title, artist, durationSeconds, thumbnailUrl }) => ({ videoId, title, artist, durationSeconds, thumbnailUrl }),
  ) };
});

function merge(base, local, remote) {
  const result = new Map(remote.map((list) => [list.id, list]));
  const before = new Map(base.map((list) => [list.id, list]));
  const after = new Map(local.map((list) => [list.id, list]));
  const signature = (list) => list && JSON.stringify([list.title, list.trackIds]);
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (signature(before.get(id)) === signature(after.get(id))) continue;
    if (signature(before.get(id)) !== signature(result.get(id)) &&
        signature(after.get(id)) !== signature(result.get(id))) {
      throw new Error('Один плейлист изменён на двух устройствах. Локальные изменения сохранены.');
    }
    if (after.has(id)) result.set(id, after.get(id));
    else result.delete(id);
  }
  return [...result.values()];
}

function readPlaylists() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY));
    return Array.isArray(saved) ? saved : [];
  } catch {
    return [];
  }
}

export const usePlaylists = create((set, get) => {
  const save = (lists, schedule = true) => {
    try {
      localStorage.setItem(KEY, JSON.stringify(lists));
      set({ lists, error: '' });
      if (schedule) void get().sync();
      return true;
    } catch {
      set({ error: 'Не удалось сохранить плейлисты на устройстве.' });
      return false;
    }
  };
  const update = (id, change) => save(get().lists.map((list) => list.id === id ? change(list) : list));
  return {
    lists: readPlaylists(),
    error: '',
    async sync() {
      if (syncing) return;
      syncing = true;
      try {
        const { userId, data } = await invoke('music_playlists_request');
        const checkpoint = JSON.parse(localStorage.getItem(SYNC_KEY));
        if (checkpoint && checkpoint.userId !== userId) {
          throw new Error('Локальные плейлисты относятся к другому аккаунту.');
        }
        const snapshot = get().lists;
        const wire = portable(snapshot);
        const merged = merge(checkpoint?.lists ?? [], wire, data.lists);
        const changed = JSON.stringify(merged) !== JSON.stringify(data.lists);
        const result = changed
          ? (await invoke('music_playlists_request', { update: { expectedUser: userId, revision: data.revision, lists: merged }, expectedUser: userId })).data
          : data;
        localStorage.setItem(SYNC_KEY, JSON.stringify({ userId, lists: result.lists }));
        if (get().lists !== snapshot) return;
        const localById = new Map(snapshot.map((list) => [list.id, list]));
        save(result.lists.map(({ id, title, tracks = [], trackIds }) => {
          const known = new Map([...(localById.get(id)?.tracks ?? []), ...tracks].map((t) => [t.videoId, t]));
          return {
            id, title,
            tracks: [
              ...trackIds.map((videoId) => known.get(videoId) ?? { videoId, title: videoId, artist: '' }),
              ...(localById.get(id)?.tracks ?? []).filter((t) => t.videoId.startsWith('lf-')),
            ],
          };
        }), false);
      } catch (error) {
        set({ error: error?.message ?? String(error) });
      } finally {
        syncing = false;
      }
    },
    create(name) {
      const title = name.trim().slice(0, 60);
      if (!title) return false;
      return save([...get().lists, { id: crypto.randomUUID(), title, tracks: [] }]);
    },
    rename: (id, name) => name.trim() && update(id, (list) => ({ ...list, title: name.trim().slice(0, 60) })),
    remove: (id) => save(get().lists.filter((list) => list.id !== id)),
    addTrack: (id, track) => update(id, (list) => list.tracks.some((item) => item.videoId === track.videoId)
      ? list : { ...list, tracks: [...list.tracks, track] }),
    removeTrack: (id, track) => update(id, (list) => ({
      ...list, tracks: list.tracks.filter((item) => item.videoId !== track.videoId),
    })),
  };
});
