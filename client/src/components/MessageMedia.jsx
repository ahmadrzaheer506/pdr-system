import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Download, FileText, Pause, Play } from 'lucide-react';
import ImageLightbox from './ImageLightbox.jsx';

const GENERIC_LABEL = /^(Photo|Sticker|Video|Voice note|Document)$/i;

function conversationFileUrl(customerId, fileId) {
  return `/api/customers/${customerId}/files/${fileId}`;
}

export function mediaUrl(customerId, meta) {
  if (!meta) return null;
  if (customerId && meta.file_id) return conversationFileUrl(customerId, meta.file_id);
  if (meta.stored_name) return `/api/files/${encodeURIComponent(meta.stored_name)}`;
  return null;
}

export function mediaKind(meta, summary) {
  const type = String(meta?.type || '').toLowerCase();
  const mime = String(meta?.mime || '').toLowerCase();
  if (type === 'image' || type === 'sticker' || mime.startsWith('image/')) return 'image';
  if (type === 'video' || mime.startsWith('video/')) return 'video';
  if (type === 'audio' || mime.startsWith('audio/')) return 'audio';
  if (type === 'document' || mime === 'application/pdf' || mime.includes('word')) return 'document';
  if (/^\[(image|sticker)(?:\s+message)?\]$/i.test(String(summary || ''))) return 'image';
  if (/^\[video(?:\s+message)?\]$/i.test(String(summary || ''))) return 'video';
  if (/^\[audio(?:\s+message)?\]$/i.test(String(summary || ''))) return 'audio';
  if (/^\[document(?:\s+message)?\]$/i.test(String(summary || ''))) return 'document';
  return null;
}

export function isGenericMediaLabel(text) {
  return GENERIC_LABEL.test(String(text || '').trim());
}

export function shouldHideMediaCaption(text, meta, customerId) {
  const raw = String(text || '').trim();
  if (!raw) return true;
  const src = mediaUrl(customerId, meta);
  const kind = mediaKind(meta, raw);
  if (!src || !kind) return false;
  if (isGenericMediaLabel(raw)) return true;
  if (kind === 'document') {
    const fileName = String(meta?.filename || '').trim();
    if (fileName && raw === fileName) return true;
    if (/^[\w.\- ]+\.(pdf|docx?|xlsx?)$/i.test(raw)) return true;
  }
  return false;
}

function formatClock(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const total = Math.floor(seconds);
  const mins = Math.floor(total / 60);
  const secs = String(total % 60).padStart(2, '0');
  return `${mins}:${secs}`;
}

function waveformHeights(seed, count = 32) {
  let h = 2166136261;
  const key = String(seed || 'voice');
  for (let i = 0; i < key.length; i += 1) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  const bars = [];
  for (let i = 0; i < count; i += 1) {
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    bars.push(22 + (Math.abs(h) % 78));
  }
  return bars;
}

function VoiceNotePlayer({ src, mime, dark }) {
  const audioRef = useRef(null);
  const [playing, setPlaying] = useState(false);
  const [progress, setProgress] = useState(0);
  const [duration, setDuration] = useState(0);
  const bars = useMemo(() => waveformHeights(src), [src]);

  useEffect(() => {
    const node = audioRef.current;
    if (!node) return undefined;
    setPlaying(false);
    setProgress(0);
    setDuration(0);
    const onTime = () => {
      const len = node.duration;
      setDuration(Number.isFinite(len) ? len : 0);
      setProgress(len > 0 ? node.currentTime / len : 0);
    };
    const onEnded = () => {
      setPlaying(false);
      setProgress(0);
    };
    const onPause = () => setPlaying(false);
    const onPlay = () => setPlaying(true);
    node.addEventListener('timeupdate', onTime);
    node.addEventListener('loadedmetadata', onTime);
    node.addEventListener('ended', onEnded);
    node.addEventListener('pause', onPause);
    node.addEventListener('play', onPlay);
    return () => {
      try { node.pause(); } catch { /* jsdom has no media playback */ }
      node.removeEventListener('timeupdate', onTime);
      node.removeEventListener('loadedmetadata', onTime);
      node.removeEventListener('ended', onEnded);
      node.removeEventListener('pause', onPause);
      node.removeEventListener('play', onPlay);
    };
  }, [src]);

  const toggle = async () => {
    const node = audioRef.current;
    if (!node) return;
    if (!node.paused) {
      node.pause();
      return;
    }
    document.querySelectorAll('audio').forEach((el) => {
      if (el !== node) {
        try { el.pause(); } catch { /* jsdom has no media playback */ }
      }
    });
    try {
      await node.play();
    } catch {
      setPlaying(false);
    }
  };

  const seek = (index) => {
    const node = audioRef.current;
    if (!node || !Number.isFinite(node.duration) || node.duration <= 0) return;
    node.currentTime = (index / bars.length) * node.duration;
  };

  const elapsed = audioRef.current && Number.isFinite(audioRef.current.currentTime)
    ? audioRef.current.currentTime
    : progress * duration;
  const shown = playing || progress > 0 ? elapsed : duration;
  const playedAt = Math.floor(progress * bars.length);

  return (
    <div
      className={`mt-0.5 mb-1 flex w-full min-w-0 max-w-full items-center gap-3 rounded-2xl px-2.5 py-2 ${
        dark ? 'bg-white/10' : 'bg-slate-50'
      }`}
      role="group"
      aria-label="Voice note"
    >
      <audio ref={audioRef} src={src} preload="metadata">
        <source src={src} type={mime || 'audio/ogg'} />
      </audio>
      <button
        type="button"
        onClick={toggle}
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full shadow-sm transition ${
          dark
            ? 'bg-white text-navy-900 hover:bg-white/90'
            : 'bg-emerald-600 text-white hover:bg-emerald-700'
        }`}
        aria-label={playing ? 'Pause voice note' : 'Play voice note'}
      >
        {playing ? <Pause size={16} fill="currentColor" /> : <Play size={16} fill="currentColor" className="ml-0.5" />}
      </button>
      <div className="min-w-0 flex-1">
        <div
          className="flex h-8 cursor-pointer items-end gap-[2px]"
          aria-hidden="true"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            const ratio = rect.width ? (event.clientX - rect.left) / rect.width : 0;
            seek(Math.max(0, Math.min(bars.length - 1, Math.floor(ratio * bars.length))));
          }}
        >
          {bars.map((height, index) => (
            <span
              key={index}
              className={`min-w-[2px] flex-1 rounded-full ${
                index <= playedAt
                  ? (dark ? 'bg-white' : 'bg-emerald-500')
                  : (dark ? 'bg-white/30' : 'bg-slate-300')
              }`}
              style={{ height: `${height}%` }}
            />
          ))}
        </div>
        <p className={`mt-1 text-[11px] font-medium tabular-nums ${dark ? 'text-white/70' : 'text-slate-500'}`}>
          {formatClock(shown)}
        </p>
      </div>
    </div>
  );
}

function DocumentCard({ href, fileName, mime, dark }) {
  const isPdf = /\.pdf$/i.test(fileName) || mime === 'application/pdf';
  const kindLabel = isPdf ? 'PDF' : 'Document';
  return (
    <a
      href={href}
      className={`mt-0.5 mb-1 flex w-full min-w-0 max-w-full items-center gap-3 rounded-2xl px-3 py-2.5 no-underline transition ${
        dark
          ? 'bg-white/10 text-white hover:bg-white/15'
          : 'bg-slate-50 text-slate-800 ring-1 ring-slate-100 hover:bg-white hover:ring-slate-200'
      }`}
      aria-label={`Download ${fileName}`}
    >
      <span className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl ${
        isPdf
          ? (dark ? 'bg-rose-400/20 text-rose-100' : 'bg-rose-50 text-rose-600')
          : (dark ? 'bg-sky-400/20 text-sky-100' : 'bg-sky-50 text-sky-700')
      }`}>
        <FileText size={20} />
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-sm font-semibold leading-5">{fileName}</span>
        <span className={`block text-[11px] ${dark ? 'text-white/60' : 'text-slate-500'}`}>
          {kindLabel} · Tap to download
        </span>
      </span>
      <Download size={16} className={`shrink-0 ${dark ? 'text-white/70' : 'text-slate-400'}`} />
    </a>
  );
}

/**
 * WhatsApp / Messages attachment: photo, video, voice note, or document.
 */
export default function MessageMedia({ customerId, meta, summary, dark }) {
  const [viewerOpen, setViewerOpen] = useState(false);
  const src = mediaUrl(customerId, meta);
  const kind = mediaKind(meta, summary);
  if (!src || !kind) return null;
  const mime = String(meta?.mime || '');
  const fileName = meta?.filename || summary || 'Document';
  const downloadHref = `${src}${src.includes('?') ? '&' : '?'}download=1`;

  return (
    <>
      {kind === 'image' && (
        <button
          type="button"
          className="mt-0.5 mb-1 block overflow-hidden rounded-2xl ring-1 ring-black/10"
          onClick={() => setViewerOpen(true)}
          aria-label="Open photo"
        >
          <img src={src} alt="" className="max-h-52 w-auto max-w-full object-contain" />
        </button>
      )}
      {kind === 'video' && (
        <video
          src={src}
          controls
          playsInline
          preload="metadata"
          className="mt-0.5 mb-1 max-h-52 w-full max-w-full rounded-2xl bg-black"
          aria-label="Video"
        >
          <source src={src} type={mime || 'video/mp4'} />
        </video>
      )}
      {kind === 'audio' && <VoiceNotePlayer src={src} mime={mime} dark={dark} />}
      {kind === 'document' && (
        <DocumentCard href={downloadHref} fileName={fileName} mime={mime} dark={dark} />
      )}
      {kind === 'image' && (
        <ImageLightbox
          open={viewerOpen}
          src={src}
          alt={summary || 'Photo'}
          onClose={() => setViewerOpen(false)}
        />
      )}
    </>
  );
}
