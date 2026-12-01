import React, { useState } from 'react';
import { FileText } from 'lucide-react';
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
  return GENERIC_LABEL.test(String(text || ''));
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

  return (
    <>
      {kind === 'image' && (
        <button
          type="button"
          className="mb-1.5 mt-1 block overflow-hidden rounded-lg ring-1 ring-black/10"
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
          className="mb-1.5 mt-1 max-h-52 w-full max-w-full rounded-lg bg-black"
          aria-label="Video"
        >
          <source src={src} type={mime || 'video/mp4'} />
        </video>
      )}
      {kind === 'audio' && (
        <audio
          src={src}
          controls
          preload="metadata"
          className="mb-1.5 mt-1 w-full max-w-full"
          aria-label="Voice note"
        >
          <source src={src} type={mime || 'audio/ogg'} />
        </audio>
      )}
      {kind === 'document' && (
        <a
          href={`${src}${src.includes('?') ? '&' : '?'}download=1`}
          className={`mb-1.5 mt-1 inline-flex max-w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium ring-1 ${
            dark
              ? 'bg-white/10 text-white ring-white/20 hover:bg-white/15'
              : 'bg-white text-slate-800 ring-slate-200 hover:bg-slate-50'
          }`}
          aria-label={`Download ${fileName}`}
        >
          <FileText size={16} className="shrink-0" />
          <span className="min-w-0 truncate">{fileName}</span>
        </a>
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
