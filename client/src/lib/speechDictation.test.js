import { describe, it, expect, vi } from 'vitest';
import {
  bestAlternative,
  splitRecognitionResults,
  glueDictation,
  shouldRestartRecognition,
  softenRestartCapital,
  createDictationSession,
  isMobileSpeechEnvironment,
  preferSpokenTranscript,
  releaseMicrophone,
} from './speechDictation.js';

function result(text, isFinal, alts = []) {
  const row = [{ transcript: text, confidence: 0.6 }, ...alts];
  row.isFinal = isFinal;
  return row;
}

describe('speechDictation', () => {
  it('picks the highest-confidence alternative', () => {
    const row = result('wrong', true, [
      { transcript: 'Connor is off sick', confidence: 0.92 },
      { transcript: 'conor', confidence: 0.4 },
    ]);
    expect(bestAlternative(row).transcript).toBe('Connor is off sick');
  });

  it('rebuilds finals and interim instead of appending twice', () => {
    const results = [
      result('Connor is off', true),
      result(' sick', true),
      result(' Ryan has the van', false),
    ];
    expect(splitRecognitionResults(results)).toEqual({
      finals: 'Connor is off sick',
      interim: ' Ryan has the van',
    });
  });

  it('reads an Android result that has no length and puts the transcript on the row', () => {
    const alt = { transcript: 'Connor is off sick', confidence: 0 };
    const row = { isFinal: true, 0: alt, transcript: '' };
    const list = { 0: row };
    expect(splitRecognitionResults(list)).toEqual({
      finals: 'Connor is off sick',
      interim: '',
    });
    const direct = { 0: { isFinal: false, transcript: 'Ryan has the van' } };
    expect(splitRecognitionResults(direct).interim).toBe('Ryan has the van');
  });

  it('reads SpeechRecognitionResultList.item() the way mobile Chrome exposes results', () => {
    const rows = [
      result('Connor is off sick', true),
      result(' Ryan has the van', false),
    ];
    const list = {
      length: 2,
      item: (i) => rows[i],
    };
    expect(splitRecognitionResults(list)).toEqual({
      finals: 'Connor is off sick',
      interim: ' Ryan has the van',
    });
  });

  it('detects Android Chrome as a mobile speech environment', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/120.0.0.0 Mobile Safari/537.36',
    });
    expect(isMobileSpeechEnvironment()).toBe(true);
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/120.0.0.0 Safari/537.36',
    });
    expect(isMobileSpeechEnvironment()).toBe(false);
    vi.unstubAllGlobals();
  });

  it('treats a coarse-pointer tablet as mobile even with a desktop Safari UA', () => {
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/17.0 Safari/605.1.15',
    });
    const originalMatchMedia = window.matchMedia;
    window.matchMedia = (query) => ({
      matches: query.includes('pointer: coarse') ? true : query.includes('hover: hover') ? false : false,
      addEventListener() {},
      removeEventListener() {},
    });
    expect(isMobileSpeechEnvironment()).toBe(true);
    window.matchMedia = originalMatchMedia;
    vi.unstubAllGlobals();
  });

  it('keeps the live spoken sentence instead of a slower rewritten transcript', () => {
    expect(preferSpokenTranscript(
      'Connor is off sick',
      '',
      'Connor is unwell today',
    )).toBe('Connor is off sick');
    expect(preferSpokenTranscript('', '', 'Connor is off sick')).toBe('Connor is off sick');
    expect(preferSpokenTranscript('Note: ', 'Note: ', 'Ryan has the van')).toBe('Note: Ryan has the van');
  });

  it('keeps typed notes and joins spoken text with a single space', () => {
    expect(glueDictation('Priority: Fitch.', 'Connor is off sick')).toBe(
      'Priority: Fitch. Connor is off sick',
    );
    expect(glueDictation('', '  Hello   what  are you doing  ')).toBe('Hello what are you doing');
  });

  it('drops false capitals when Chrome restarts mid-sentence', () => {
    expect(softenRestartCapital(
      'A simple sentence has one independent clause with a subject and a verb that',
      'Express one complete thought',
    )).toBe('express one complete thought');
    expect(softenRestartCapital('Hello I want to create a new job', 'For our customer')).toBe('for our customer');
    expect(softenRestartCapital('Connor is off sick.', 'Ryan has the van')).toBe('Ryan has the van');
    expect(glueDictation(
      'A simple sentence has one independent clause with a subject and a verb that',
      'Express one complete thought',
    )).toBe('A simple sentence has one independent clause with a subject and a verb that express one complete thought');
  });

  it('restarts after a pause, but not after a blocked mic', () => {
    expect(shouldRestartRecognition(null, true)).toBe(true);
    expect(shouldRestartRecognition('no-speech', true)).toBe(true);
    expect(shouldRestartRecognition('not-allowed', true)).toBe(false);
    expect(shouldRestartRecognition(null, false)).toBe(false);
  });

  it('folds finished speech into the prefix when Chrome ends the session', () => {
    const onUpdate = vi.fn();
    const instances = [];
    class Recognition {
      constructor() {
        this.continuous = false;
        this.interimResults = false;
        this.maxAlternatives = 1;
        this.lang = '';
        instances.push(this);
      }
      start() {}
      stop() { this.onend?.(); }
      abort() {}
    }

    const session = createDictationSession({
      Recognition,
      getPrefix: () => 'Note:',
      onUpdate,
      onListeningChange: vi.fn(),
      mobile: false,
    });
    session.start();
    const recog = instances[0];
    recog.onresult({
      results: [result(' Connor is off', true), result(' sick', false)],
    });
    expect(onUpdate).toHaveBeenLastCalledWith('Note: Connor is off sick');
    recog.onend();
    expect(onUpdate).toHaveBeenLastCalledWith('Note: Connor is off sick');
    expect(instances).toHaveLength(1);
    const restarted = instances[0];
    restarted.onresult({ results: [result(' Express one complete thought', true)] });
    expect(onUpdate).toHaveBeenLastCalledWith('Note: Connor is off sick express one complete thought');
    session.dispose();
  });

  it('keeps a mobile phrase that arrives after the session has already ended', () => {
    vi.useFakeTimers();
    const onUpdate = vi.fn();
    const instances = [];
    class Recognition {
      constructor() {
        instances.push(this);
        this.continuous = true;
        this.maxAlternatives = 3;
      }
      start() {}
      stop() { this.onend?.(); }
      abort() {}
    }
    const session = createDictationSession({
      Recognition,
      getPrefix: () => '',
      onUpdate,
      onListeningChange: vi.fn(),
      mobile: true,
    });
    session.start();
    expect(instances[0].continuous).toBe(false);
    expect(instances[0].maxAlternatives).toBe(1);
    instances[0].onend();
    instances[0].onresult({ results: [result('Connor is off sick', true)] });
    expect(onUpdate).toHaveBeenLastCalledWith('Connor is off sick');
    vi.advanceTimersByTime(300);
    expect(instances).toHaveLength(1);
    instances[0].onresult({ results: [result('Ryan has the van', true)] });
    expect(onUpdate).toHaveBeenLastCalledWith('Connor is off sick Ryan has the van');
    session.dispose();
    vi.useRealTimers();
  });

  it('does not wipe spoken text when Chrome fires an empty result', () => {
    const onUpdate = vi.fn();
    const instances = [];
    class Recognition {
      constructor() { instances.push(this); }
      start() {}
      stop() {}
      abort() {}
    }
    const session = createDictationSession({
      Recognition,
      getPrefix: () => '',
      onUpdate,
      onListeningChange: vi.fn(),
      mobile: false,
    });
    session.start();
    instances[0].onresult({ results: [result('Connor is off sick', true)] });
    instances[0].onresult({ results: [] });
    expect(onUpdate).toHaveBeenLastCalledWith('Connor is off sick');
    session.dispose();
  });

  it('does not start another instance after stop on mobile', () => {
    vi.useFakeTimers();
    const instances = [];
    class Recognition {
      constructor() { instances.push(this); }
      start() {}
      stop() { this.onend?.(); }
      abort() {}
    }
    const session = createDictationSession({
      Recognition,
      getPrefix: () => '',
      onUpdate: vi.fn(),
      onListeningChange: vi.fn(),
      mobile: true,
    });
    session.start();
    instances[0].onend();
    session.stop();
    vi.advanceTimersByTime(250);
    expect(instances).toHaveLength(1);
    session.dispose();
    vi.useRealTimers();
  });

  it('does not restart after the microphone is blocked', () => {
    const instances = [];
    class Recognition {
      constructor() { instances.push(this); }
      start() {}
      stop() {}
      abort() {}
    }
    const onError = vi.fn();
    const session = createDictationSession({
      Recognition,
      getPrefix: () => '',
      onUpdate: vi.fn(),
      onListeningChange: vi.fn(),
      onError,
      mobile: false,
    });
    session.start();
    instances[0].onerror({ error: 'not-allowed' });
    instances[0].onend();
    expect(onError).toHaveBeenCalledWith(expect.stringMatching(/blocked/i));
    expect(instances).toHaveLength(1);
    session.dispose();
  });

  it('turns a blocked microphone prompt into a clear error', async () => {
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: vi.fn(async () => {
          const err = new Error('denied');
          err.name = 'NotAllowedError';
          throw err;
        }),
      },
    });
    await expect(releaseMicrophone()).rejects.toThrow(/blocked/i);
    vi.unstubAllGlobals();
  });
});
