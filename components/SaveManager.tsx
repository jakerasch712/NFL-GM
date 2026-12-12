import React, { useRef, useState } from 'react';
import { Download, Upload, Trash2, Save, X, FolderOpen, AlertTriangle } from 'lucide-react';
import { parseSave, SaveError, SaveGame, SaveMeta, serializeSave } from '../engine/save';
import { SaveStatus } from '../hooks/useFranchiseSave';

interface SaveManagerProps {
  slots: SaveMeta[];
  /** False on the franchise selector: nothing to save yet. */
  canSave: boolean;
  onClose: () => void;
  onLoad: (id: string) => Promise<void>;
  onSave: (name: string, id?: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onExport: (id: string) => Promise<SaveGame>;
  onImport: (save: SaveGame) => Promise<void>;
}

const formatSize = (bytes: number) => bytes > 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;
const formatWhen = (iso: string) => new Date(iso).toLocaleString();

export const SaveStatusBadge: React.FC<{ status: SaveStatus; lastSavedAt: string | null; error: string | null; onClick: () => void }> = ({ status, lastSavedAt, error, onClick }) => {
  const label = status === 'saving' ? 'SAVING...' : status === 'pending' ? 'UNSAVED CHANGES' : status === 'error' ? 'SAVE FAILED' : status === 'saved' ? `SAVED ${lastSavedAt ? new Date(lastSavedAt).toLocaleTimeString() : ''}` : 'NOT SAVED';
  const color = status === 'error' ? 'border-red-500/50 text-red-400 bg-red-500/10' : status === 'saved' ? 'border-emerald-500/30 text-emerald-400 bg-emerald-500/10' : 'border-amber-500/30 text-amber-400 bg-amber-500/10';
  return (
    <button onClick={onClick} title={error ?? 'Open save manager'} className={`flex items-center gap-2 px-3 py-2 min-h-[40px] border text-xs font-mono font-bold ${color}`}>
      <Save size={13} /><span>{label}</span>
    </button>
  );
};

const SaveManager: React.FC<SaveManagerProps> = ({ slots, canSave, onClose, onLoad, onSave, onDelete, onExport, onImport }) => {
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  const run = async (action: () => Promise<void>, okText: string) => {
    setBusy(true); setMessage(null);
    try { await action(); setMessage({ ok: true, text: okText }); }
    catch (err) { setMessage({ ok: false, text: err instanceof SaveError ? err.message : (err as Error).message }); }
    finally { setBusy(false); }
  };

  const download = async (id: string) => {
    const save = await onExport(id);
    const blob = new Blob([serializeSave(save)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url; link.download = `${save.meta.name.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'save'}.nflgm.json`;
    link.click();
    URL.revokeObjectURL(url);
  };

  const btn = 'flex items-center gap-1.5 px-3 min-h-[44px] border text-[11px] font-mono font-bold uppercase tracking-wider disabled:opacity-40';

  return (
    <div className="fixed inset-0 z-50 bg-black/80 flex items-center justify-center p-4" role="dialog" aria-label="Save manager">
      <div className="bg-[#0a0e14] border border-[#1a222e] w-full max-w-3xl max-h-[90vh] flex flex-col">
        <div className="flex items-center justify-between p-4 border-b border-[#1a222e]">
          <h2 className="text-white font-bold uppercase tracking-widest text-sm">SAVE_MANAGER</h2>
          <button onClick={onClose} className="min-w-[44px] min-h-[44px] flex items-center justify-center text-slate-400 hover:text-white" aria-label="Close"><X size={18} /></button>
        </div>

        <div className="p-4 border-b border-[#1a222e] flex flex-wrap gap-2 items-center">
          {canSave && (
            <>
              <input value={name} onChange={e => setName(e.target.value)} placeholder="Name this save" maxLength={60}
                className="flex-1 min-w-[160px] min-h-[44px] bg-[#05070a] border border-[#1a222e] px-3 text-sm text-white font-mono" />
              <button disabled={busy} onClick={() => run(async () => { await onSave(name || 'Manual save'); setName(''); }, 'Saved')}
                className={`${btn} border-cyan-500/50 text-cyan-400 bg-cyan-500/10`}><Save size={14} />Save new</button>
            </>
          )}
          <button disabled={busy} onClick={() => fileInput.current?.click()} className={`${btn} border-slate-600 text-slate-300`}><Upload size={14} />Import file</button>
          <input ref={fileInput} type="file" accept=".json,application/json" className="hidden"
            onChange={e => {
              const file = e.target.files?.[0]; e.target.value = '';
              if (file) run(async () => { await onImport(parseSave(await file.text())); }, 'Imported as a new save');
            }} />
        </div>

        {message && (
          <div className={`mx-4 mt-3 p-3 text-xs font-mono border flex gap-2 items-start ${message.ok ? 'border-emerald-500/30 text-emerald-400' : 'border-red-500/40 text-red-400'}`}>
            {!message.ok && <AlertTriangle size={14} className="shrink-0 mt-0.5" />}<span>{message.text}</span>
          </div>
        )}

        <div className="overflow-y-auto p-4 space-y-2">
          {slots.length === 0 && <div className="text-center text-[11px] text-slate-600 font-mono tracking-widest py-10 uppercase">No saves yet</div>}
          {slots.map(slot => (
            <div key={slot.id} className="border border-[#1a222e] bg-[#05070a] p-3 flex flex-wrap gap-3 items-center justify-between">
              <div className="min-w-0">
                <div className="text-white font-bold text-sm truncate">{slot.name}{slot.kind !== 'manual' && <span className="ml-2 text-[9px] text-slate-500 uppercase">{slot.kind === 'auto' ? 'auto' : 'auto (previous)'}</span>}</div>
                <div className="text-[11px] text-slate-400 font-mono">{slot.summary.teamName} // {slot.summary.year} week {slot.summary.week} // {formatSize(slot.bytes)}</div>
                <div className="text-[10px] text-slate-600 font-mono">{formatWhen(slot.savedAt)}</div>
              </div>
              <div className="flex gap-2 flex-wrap">
                <button disabled={busy} onClick={() => run(() => onLoad(slot.id), 'Loaded')} className={`${btn} border-emerald-500/40 text-emerald-400`}><FolderOpen size={14} />Load</button>
                {canSave && slot.kind === 'manual' && <button disabled={busy} onClick={() => run(() => onSave(slot.name, slot.id), 'Overwritten')} className={`${btn} border-cyan-500/40 text-cyan-400`}><Save size={14} />Overwrite</button>}
                <button disabled={busy} onClick={() => run(() => download(slot.id), 'Exported')} className={`${btn} border-slate-600 text-slate-300`}><Download size={14} />Export</button>
                {slot.kind === 'manual' && (confirmDelete === slot.id
                  ? <button disabled={busy} onClick={() => { setConfirmDelete(null); run(() => onDelete(slot.id), 'Deleted'); }} className={`${btn} border-red-500/60 text-red-400 bg-red-500/10`}>Confirm delete</button>
                  : <button disabled={busy} onClick={() => setConfirmDelete(slot.id)} className={`${btn} border-red-500/30 text-red-400`} aria-label="Delete"><Trash2 size={14} /></button>)}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
};

export default SaveManager;
