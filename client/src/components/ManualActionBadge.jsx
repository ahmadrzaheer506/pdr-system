import React from 'react';

const WORDS = {
  customer_info_incomplete: 'Customer details incomplete',
  no_location: 'No address given',
  location_unclear: 'Address is not clear',
  work_unclear: 'Work not clear',
  no_line_items: 'No quote lines could be mapped',
  low_confidence: 'The request was not confident',
  voice_note_transcribed: 'A voice note was transcribed and should be checked',
  new_information_after_action: 'Customer replied after AI created this',
  emergency: 'Emergency',
  quantity_not_stated: 'Quantity was not stated',
  quote_ceiling: 'The draft was over the AI price ceiling',
};

export function reasonText(reasons) {
  return (Array.isArray(reasons) ? reasons : []).map((reason) => WORDS[reason] || reason).join('. ');
}

export default function ManualActionBadge({ lead }) {
  if (!lead) return null;
  const reasons = reasonText(lead.manual_action_reasons);
  return (
    <>
      {lead.needs_manual_action ? (
        <span title={reasons} className="inline-flex items-center rounded-full bg-rose-50 px-2 py-0.5 text-[10px] font-semibold text-rose-800 ring-1 ring-rose-100">
          Need Manual Action
        </span>
      ) : null}
      {lead.ai_created ? (
        <span className="inline-flex items-center rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 ring-1 ring-slate-200">
          Created by AI
        </span>
      ) : null}
    </>
  );
}
