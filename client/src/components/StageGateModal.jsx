import React from 'react';
import { Modal } from './ui.jsx';

/**
 * Alert when office move a lead stage but the visit, quote, job, or invoice
 * for that stage is not on the record yet. The primary button matches the
 * real app action (book visit, new quote, create job, and so on).
 */
export default function StageGateModal({ gate, busy, onClose, onAction, zClass = 'z-[110]' }) {
  if (!gate) return null;
  return (
    <Modal open onClose={busy ? () => {} : onClose} title={gate.title || 'Cannot change stage'} zClass={zClass}>
      <p className="text-sm text-slate-600">{gate.message}</p>
      <div className="mt-4 flex justify-end gap-2">
        <button type="button" className="btn-secondary" onClick={onClose} disabled={busy}>Cancel</button>
        <button type="button" className="btn-primary" onClick={onAction} disabled={busy}>
          {busy ? 'Working…' : (gate.actionLabel || 'Continue')}
        </button>
      </div>
    </Modal>
  );
}
