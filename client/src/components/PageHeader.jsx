import React from 'react';

/**
 * Office page title. Same size and weight as the dashboard greeting,
 * with an optional line of detail and actions or a figure on the right.
 */
export default function PageHeader({ title, detail, children }) {
  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className="text-[1.85rem] font-semibold leading-tight tracking-tight text-slate-900">{title}</h1>
        {detail ? <p className="mt-1.5 max-w-3xl text-[15px] leading-snug text-slate-500">{detail}</p> : null}
      </div>
      {children ? <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div> : null}
    </div>
  );
}

/** Right-hand figure for a page header, such as pipeline value. */
export function PageFigure({ label, value, testId }) {
  return (
    <div data-testid={testId} className="sm:text-right">
      <p className="text-xs font-medium text-slate-500">{label}</p>
      <p className="mt-1 text-[1.65rem] font-semibold leading-none tabular-nums tracking-tight text-slate-900">{value}</p>
    </div>
  );
}
