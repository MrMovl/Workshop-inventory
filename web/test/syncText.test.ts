import { describe, expect, it } from 'vitest';
import { isQuotaError } from '../src/forms';
import { translate } from '../src/i18n';
import { SyncError, type SyncErrorReason, type SyncProblem, type SyncState } from '../src/sync';
import { codeProblem, connectError, hasEnded, isSetUp, noticeKey, stateKey, STUCK_DAYS } from '../src/screens/syncText';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 5, 1);
const problems: SyncProblem[] = [{ kind: 'box', uid: 'u', id: 1, name: 'Box', reason: 'refused' }];

// The type makes a missing state an error. What the home page says after a week without success.
const STATES: Record<SyncState, string | null> = {
  loading: null,
  off: null,
  connecting: null,
  upToDate: null,
  waiting: null,
  sending: null,
  offline: 'sync.notice.stuck',
  takenOver: 'sync.notice.takenOver',
  disconnected: 'sync.notice.disconnected',
  full: 'sync.notice.full',
  outdated: 'sync.notice.outdated',
  failed: 'sync.notice.stuck',
};
const states = Object.keys(STATES) as SyncState[];

describe('status texts', () => {
  it('has its own words for every state in both languages', () => {
    for (const lang of ['de', 'en'] as const) {
      const texts = states.map((state) => translate(lang, stateKey({ state, problems: [] })));
      expect(new Set(texts).size).toBe(states.length);
      expect(texts).not.toContain(undefined);
    }
  });

  it('does not claim that everything is backed up while there are problems', () => {
    expect(stateKey({ state: 'upToDate', problems })).toBe('sync.state.exceptProblems');
    expect(stateKey({ state: 'offline', problems })).toBe('sync.state.offline');
  });

  it('knows whether it is set up, also when it has ended', () => {
    expect(isSetUp({ state: 'loading' })).toBeUndefined();
    expect(states.filter((state) => isSetUp({ state }) === false)).toEqual(['off']);
    expect(states.filter(hasEnded)).toEqual(['takenOver', 'disconnected']);
  });
});

describe('notice on the home page', () => {
  it.each(states)('%s', (state) => {
    expect(noticeKey({ state, problems: [] }, NOW - 7 * DAY, NOW)).toBe(STATES[state]);
  });

  it('says nothing about a short time offline or without changes', () => {
    for (const state of ['offline', 'failed'] as const) {
      expect(noticeKey({ state, problems: [] }, null, NOW)).toBeNull();
      expect(noticeKey({ state, problems: [] }, NOW - STUCK_DAYS * DAY + 1, NOW)).toBeNull();
      expect(noticeKey({ state, problems: [] }, NOW - STUCK_DAYS * DAY, NOW)).toBe('sync.notice.stuck');
    }
  });

  it('tells about problems, but not when sync is off', () => {
    expect(noticeKey({ state: 'upToDate', problems }, null, NOW)).toBe('sync.notice.problems');
    expect(noticeKey({ state: 'takenOver', problems }, null, NOW)).toBe('sync.notice.takenOver');
    expect(noticeKey({ state: 'off', problems }, null, NOW)).toBeNull();
  });
});

describe('errors while connecting', () => {
  const key = (reason: SyncErrorReason) => connectError(new SyncError(reason), isQuotaError).key;

  it('names what the user can do something about', () => {
    expect(key('badCode')).toBe('connect.error.badCode');
    expect(key('unreachable')).toBe('connect.error.unreachable');
    expect(key('outdated')).toBe('connect.error.outdated');
    expect(key('unauthorized')).toBe('connect.error.ended');
    expect(key('unreadable')).toBe('connect.error.unreadable');
    expect(key('invalid')).toBe('connect.error.failed');
    expect(connectError(new DOMException('', 'QuotaExceededError'), isQuotaError).key).toBe('connect.error.storageFull');
    expect(connectError(new Error('x'), isQuotaError).key).toBe('connect.error.failed');
  });

  it('says how long to wait', () => {
    expect(connectError(new SyncError('tooMany', 61_000), isQuotaError)).toEqual({ key: 'connect.error.tooMany', params: { minutes: 2 } });
    expect(key('tooMany')).toBe('connect.error.tooManyLater');
  });

  it('checks a typed code before the server is asked', () => {
    expect(codeProblem('')?.key).toBe('connect.error.empty');
    expect(codeProblem('ABCDE-FG')).toEqual({ key: 'connect.error.length', params: { count: 7, length: 20 } });
    expect(codeProblem('abcde fghjk mnpqr stvwx')).toBeNull();
  });
});
