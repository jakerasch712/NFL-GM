/** Shared look of the offseason screens: large tap targets for a phone or an iPad. */
export const BTN = 'min-h-[44px] px-4 text-[11px] font-mono font-bold uppercase tracking-wider border transition-colors disabled:opacity-40';
export const PRIMARY = `${BTN} bg-cyan-600 border-cyan-500 text-white hover:bg-cyan-500`;
export const SECONDARY = `${BTN} bg-slate-900 border-slate-700 text-slate-300 hover:border-slate-500`;
export const SELECT = 'min-h-[44px] bg-slate-900 border border-slate-700 text-slate-200 text-xs font-mono px-2';
export const money = (value: number) => `$${value.toFixed(1)}M`;
