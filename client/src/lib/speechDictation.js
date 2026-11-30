/**
 * Browser speech-to-text for the schedule composer (requirement 15.1).
 *
 * Desktop Chrome ends the session on a short pause. We rebuild the current
 * phrase from the result list (no double-append) and restart while the mic
 * stays on so later sentences are not dropped.
 *
 * Android Chrome is different:
 * - `continuous` and `maxAlternatives > 1` often yield a listening state and
 *   an empty transcript.
 * - The result list is not a real array (`length` missing, `.item()` only).
 * - The transcript frequently arrives in `onresult` AFTER `onend`.
 * - Speech recognition gets no audio until `getUserMedia` has been granted
 *   and that stream has been stopped.
 */

export function speechRecognitionCtor() {
  if (typeof window === 'undefined') return null;
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

function userAgent() {
  if (typeof navigator === 'undefined') return '';
  return String(navigator.userAgent || navigator.vendor || '');
}

/** Phone / tablet where live dictation and MediaRecorder cannot share the mic. */
export function isMobileSpeechEnvironment() {
  if (typeof navigator === 'undefined') return false;
  const ua = userAgent();
  if (/Android|iPhone|iPad|iPod/i.test(ua)) return true;
  if (navigator.userAgentData && navigator.userAgentData.mobile) return true;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    const canHover = window.matchMedia('(hover: hover)').matches;
    if (coarse && !canHover) return true;
  }
  return false;
}

/** iOS must start recognition in the same turn as the tap, so we do not await the mic first. */
export function isIosSpeechEnvironment() {
  const ua = userAgent();
  if (/iPhone|iPad|iPod/i.test(ua)) return true;
  return typeof navigator !== 'undefined'
    && navigator.platform === 'MacIntel'
    && Number(navigator.maxTouchPoints) > 1;
}

/**
 * Android Chrome will sit on "Listening" and never return words until the page
 * has been granted the microphone and that extra stream is released.
 */
export async function releaseMicrophone() {
  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) return;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch (err) {
    const name = err?.name || '';
    if (name === 'NotAllowedError' || name === 'SecurityError' || name === 'PermissionDeniedError') {
      throw new Error('Microphone is blocked. Allow it for this site, or type the instruction.');
    }
    if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
      throw new Error('No microphone found. Plug one in, or type the instruction.');
    }
    return;
  }
  stream.getTracks().forEach((track) => {
    try { track.stop(); } catch { /* already stopped */ }
  });
  await new Promise((resolve) => { setTimeout(resolve, 40); });
}

const MOBILE_RESTART_MS = 120;

function recognitionResultAt(list, index) {
  if (!list || index < 0) return null;
  if (typeof list.item === 'function') {
    const viaItem = list.item(index);
    if (viaItem) return viaItem;
  }
  return list[index] || null;
}

function recognitionListLength(list) {
  if (!list) return 0;
  const n = Number(list.length);
  if (Number.isFinite(n) && n > 0) return n;
  if (recognitionResultAt(list, 0)) return 1;
  return Number.isFinite(n) ? n : 0;
}

function textFromResultRow(row) {
  if (!row) return '';
  const nested = String(bestAlternative(row).transcript || '');
  const direct = typeof row.transcript === 'string' ? row.transcript : '';
  return nested.length >= direct.length ? nested : direct;
}

export function bestAlternative(result) {
  const length = recognitionListLength(result);
  if (!length) return { transcript: '', confidence: 0 };
  let best = recognitionResultAt(result, 0);
  for (let i = 1; i < length; i++) {
    const alt = recognitionResultAt(result, i);
    if ((Number(alt?.confidence) || 0) > (Number(best?.confidence) || 0)) best = alt;
  }
  return best || { transcript: '', confidence: 0 };
}

export function splitRecognitionResults(results) {
  let finals = '';
  let interim = '';
  const length = recognitionListLength(results);
  for (let i = 0; i < length; i++) {
    const row = recognitionResultAt(results, i);
    const text = textFromResultRow(row);
    if (!text) continue;
    if (row && row.isFinal) finals += text;
    else interim += text;
  }
  if (!finals && !interim && typeof results?.transcript === 'string') {
    interim = results.transcript;
  }
  return { finals, interim };
}

export function normalizeSpoken(text) {
  return String(text || '').replace(/\s+/g, ' ').trim();
}

/** True when the next Chrome burst would otherwise start a new “sentence”. */
export function isMidSentence(text) {
  const t = String(text || '').replace(/\s+$/g, '');
  if (!t) return false;
  if (/[.!?]$/.test(t)) return false;
  if (/[:;]$/.test(t)) return false;
  return /[A-Za-z0-9)]$/.test(t);
}

/**
 * Chrome capitalises the first word of every restart. That turns
 * “a verb that express…” into “Express one complete thought”.
 * Only soften closed-class words so names like Ryan stay capitalised.
 */
const RESTART_SOFTEN = new Set([
  'a', 'an', 'the', 'and', 'but', 'or', 'for', 'nor', 'so', 'yet',
  'with', 'that', 'this', 'these', 'those', 'then', 'than', 'thus',
  'please', 'also', 'just', 'because', 'after', 'before', 'while',
  'as', 'if', 'when', 'where', 'what', 'which', 'who',
  'to', 'of', 'in', 'on', 'at', 'from', 'by', 'into', 'over', 'about',
  'it', 'he', 'she', 'we', 'they', 'you', 'my', 'your', 'our', 'their',
  'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'has', 'have', 'had', 'do', 'does', 'did',
  'create', 'express', 'get', 'make', 'put', 'take', 'give', 'keep',
  'hello', 'hi', 'want', 'need', 'use', 'one',
]);

export function softenRestartCapital(previous, next) {
  const body = normalizeSpoken(next);
  if (!body || !isMidSentence(previous)) return body;
  const match = body.match(/^([A-Za-z][A-Za-z']*)([\s\S]*)$/);
  if (!match) return body;
  const word = match[1];
  if (/^I(?:'[\w]+)?$/.test(word)) return body;
  if (RESTART_SOFTEN.has(word.toLowerCase())) return word.toLowerCase() + match[2];
  return body;
}

export function glueDictation(prefix, spoken, interim = '') {
  const head = String(prefix || '').replace(/[ \t]+$/g, '');
  const raw = `${spoken || ''}${spoken && interim ? ' ' : ''}${interim || ''}`;
  const body = softenRestartCapital(head, raw);
  if (!head) return body;
  if (!body) return head;
  const needsSpace = !/[\s\n]$/.test(head);
  return needsSpace ? `${head} ${body}` : `${head}${body}`;
}

/**
 * Live browser speech is what the user said. Whisper is slower and often
 * rewrites the sentence, so only use it when the box is still empty.
 */
export function spokenPortion(live, prefix) {
  const head = String(prefix || '');
  const current = String(live || '');
  return normalizeSpoken(current.startsWith(head) ? current.slice(head.length) : current);
}

export function preferSpokenTranscript(live, prefix, whispered) {
  const current = String(live || '');
  if (spokenPortion(current, prefix).length >= 2) return current;
  const next = normalizeSpoken(whispered);
  if (!next) return current;
  return glueDictation(prefix, next);
}

export function shouldRestartRecognition(errorName, wantListening) {
  if (!wantListening) return false;
  if (!errorName) return true;
  return errorName === 'no-speech';
}

/**
 * One click-to-talk session. `getPrefix` is the textarea when the mic opens so
 * typed notes stay; each Chrome restart folds finished speech into that prefix.
 */
export function createDictationSession({
  Recognition,
  getPrefix,
  onUpdate,
  onListeningChange,
  onError,
  mobile = isMobileSpeechEnvironment(),
}) {
  let recog = null;
  let want = false;
  let live = false;
  let base = '';
  let lastFinals = '';
  let lastInterim = '';
  let restartTimer = null;

  const publish = (interim = '') => {
    onUpdate?.(glueDictation(base, lastFinals, interim));
  };

  const foldFinals = () => {
    base = glueDictation(base, lastFinals, lastInterim);
    lastFinals = '';
    lastInterim = '';
  };

  const clearRestart = () => {
    if (restartTimer) {
      clearTimeout(restartTimer);
      restartTimer = null;
    }
  };

  const applyResult = (instance, event) => {
    const { finals, interim } = splitRecognitionResults(event?.results);
    if (!finals && !interim) return;
    onListeningChange?.(true, 'speech');
    const spoken = glueDictation('', finals, interim);
    const committed = glueDictation(base, lastFinals, lastInterim);
    if (spoken && normalizeSpoken(committed).endsWith(normalizeSpoken(spoken))) return;
    if (!live || recog !== instance) {
      base = glueDictation(base, finals, interim);
      lastFinals = '';
      lastInterim = '';
      publish('');
      return;
    }
    lastFinals = finals;
    lastInterim = interim;
    publish(interim);
  };

  const attach = () => {
    const instance = new Recognition();
    recog = instance;
    instance.lang = typeof navigator !== 'undefined' && String(navigator.language || '').toLowerCase().startsWith('en')
      ? navigator.language
      : 'en-GB';
    instance.continuous = !mobile;
    instance.interimResults = true;
    instance.maxAlternatives = 1;
    instance.onresult = (event) => applyResult(instance, event);
    instance.onspeechstart = () => {
      if (recog !== instance) return;
      onListeningChange?.(true, 'speech');
    };
    instance.onerror = (event) => {
      if (recog !== instance) return;
      const name = event?.error;
      if (name === 'not-allowed' || name === 'service-not-allowed') {
        want = false;
        onError?.('Microphone is blocked. Allow it for this site, or type the instruction.');
        return;
      }
      if (name === 'audio-capture') {
        want = false;
        onError?.('No microphone found. Plug one in, or type the instruction.');
        return;
      }
      if (name === 'network') {
        want = false;
        onError?.('Voice dropped (network). Tap the mic and try again.');
      }
    };
    instance.onend = () => {
      if (recog !== instance) return;
      live = false;
      foldFinals();
      publish('');
      if (!shouldRestartRecognition(null, want)) {
        want = false;
        onListeningChange?.(false);
        return;
      }
      const begin = () => {
        if (!want || recog !== instance) return;
        try {
          instance.start();
          live = true;
          onListeningChange?.(true);
        } catch {
          try {
            attach();
            recog.start();
            live = true;
            onListeningChange?.(true);
          } catch {
            want = false;
            live = false;
            onListeningChange?.(false);
          }
        }
      };
      if (mobile) {
        clearRestart();
        restartTimer = setTimeout(begin, MOBILE_RESTART_MS);
        return;
      }
      begin();
    };
  };

  return {
    start() {
      if (want && recog) return;
      clearRestart();
      base = String(getPrefix?.() || '');
      lastFinals = '';
      lastInterim = '';
      want = true;
      attach();
      try {
        recog.start();
        live = true;
        onListeningChange?.(true);
      } catch (err) {
        want = false;
        live = false;
        onListeningChange?.(false);
        onError?.(err?.message || 'Could not start the microphone.');
      }
    },
    stop() {
      want = false;
      live = false;
      clearRestart();
      foldFinals();
      publish('');
      try { recog?.stop(); } catch { /* already stopping */ }
      onListeningChange?.(false);
    },
    dispose() {
      want = false;
      live = false;
      clearRestart();
      try { recog?.abort(); } catch { /* ignore */ }
      recog = null;
    },
  };
}
