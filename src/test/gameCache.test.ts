import { beforeEach, describe, expect, it } from 'vitest';
import { accountGameKey, activateGameCache, GAME_KEY, saveGameCache } from '../lib/gameCache';
beforeEach(()=>localStorage.clear());
describe('account-isolated learning cache',()=>{
  it('does not copy one learner progress into another account',()=>{
    activateGameCache(localStorage,'learner-a');saveGameCache(localStorage,'{"xp":100}');
    activateGameCache(localStorage,'learner-b');
    expect(localStorage.getItem(GAME_KEY)).toBeNull();
    expect(localStorage.getItem(accountGameKey('learner-a'))).toBe('{"xp":100}');
    saveGameCache(localStorage,'{"xp":20}');activateGameCache(localStorage,'learner-a');
    expect(localStorage.getItem(GAME_KEY)).toBe('{"xp":100}');
  });
  it('clears the visible working copy on sign-out while preserving the own account cache',()=>{
    activateGameCache(localStorage,'learner-a');saveGameCache(localStorage,'{"xp":100}');
    activateGameCache(localStorage,null);
    expect(localStorage.getItem(GAME_KEY)).toBeNull();
    expect(localStorage.getItem(accountGameKey('learner-a'))).toBe('{"xp":100}');
  });
  it('does not assign an unattributed legacy copy to the next user',()=>{
    localStorage.setItem(GAME_KEY,'{"xp":999}');activateGameCache(localStorage,'learner-b');
    expect(localStorage.getItem(GAME_KEY)).toBeNull();
    expect(localStorage.getItem(accountGameKey('learner-b'))).toBeNull();
  });
});