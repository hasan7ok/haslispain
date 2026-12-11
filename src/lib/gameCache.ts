export const GAME_KEY = 'pixnol-game-state';
const OWNER_KEY = 'pixnol-game-owner';
export const accountGameKey = (userId: string) => `${GAME_KEY}:${userId}`;

/** The legacy working copy is never assigned to a different learner. */
export function activateGameCache(storage: Storage, userId: string | null) {
  const previous = storage.getItem(OWNER_KEY);
  if (previous === userId) return;
  const working = storage.getItem(GAME_KEY);
  if (previous && working) storage.setItem(accountGameKey(previous), working);
  storage.removeItem(GAME_KEY);
  if (userId) {
    storage.setItem(OWNER_KEY, userId);
    const own = storage.getItem(accountGameKey(userId));
    if (own) storage.setItem(GAME_KEY, own);
  } else storage.removeItem(OWNER_KEY);
}

export function saveGameCache(storage: Storage, value: string) {
  storage.setItem(GAME_KEY, value);
  const owner = storage.getItem(OWNER_KEY);
  if (owner) storage.setItem(accountGameKey(owner), value);
}