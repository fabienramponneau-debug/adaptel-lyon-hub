import { ReactNode } from "react";

export function PageHeader({
  title,
  subtitle,
  actions,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[23px] font-semibold leading-tight tracking-tight text-slate-900">
          {title}
        </h1>
        {subtitle ? <p className="mt-1 text-sm text-slate-500">{subtitle}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export const underlineTabList =
  "h-auto w-full justify-start gap-1 rounded-none border-b border-slate-200 bg-transparent p-0";

export const underlineTabTrigger =
  "rounded-none border-b-2 border-transparent bg-transparent px-3 py-2.5 text-sm font-medium text-slate-500 shadow-none data-[state=active]:border-[#840404] data-[state=active]:bg-transparent data-[state=active]:text-[#840404] data-[state=active]:shadow-none";
