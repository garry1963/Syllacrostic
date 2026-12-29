import React, { useEffect, useState } from 'react';
import { X, Play, Trash2, Library, RotateCcw, CheckCircle2 } from 'lucide-react';
import { PuzzleDef } from '../data';

interface Props {
  puzzles: PuzzleDef[];
  completedIds: string[];
  onSelect: (puzzle: PuzzleDef) => void;
  onEdit: (puzzle: PuzzleDef) => void;
  onDelete: (id: string) => void;
  onResetCompleted: () => void;
  onClose: () => void;
}

export function PuzzleLibraryModal({
  puzzles,
  completedIds,
  onSelect,
  onEdit,
  onDelete,
  onResetCompleted,
  onClose,
}: Props) {
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetNotice, setResetNotice] = useState(false);

  const completedSet = new Set(completedIds);
  const completedCount = puzzles.filter(p => completedSet.has(p.id)).length;

  useEffect(() => {
    if (!resetNotice) return;
    const timer = window.setTimeout(() => setResetNotice(false), 3000);
    return () => window.clearTimeout(timer);
  }, [resetNotice]);

  const handleConfirmReset = () => {
    onResetCompleted();
    setConfirmingReset(false);
    setResetNotice(true);
  };

  return (
    <div className="fixed inset-0 bg-slate-900/50 backdrop-blur-sm z-50 flex items-center justify-center p-4 animate-in fade-in duration-200">
      <div className="bg-white rounded-2xl shadow-xl w-full max-w-2xl max-h-[80vh] flex flex-col overflow-hidden animate-in zoom-in-95 duration-200">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <h2 className="text-xl font-bold text-slate-800 flex items-center gap-2">
            <Library className="w-5 h-5 text-primary-600" />
            Puzzle Library
          </h2>
          <button onClick={onClose} className="p-2 text-slate-400 hover:text-slate-600 hover:bg-slate-200 rounded-full transition-colors">
            <X className="w-5 h-5" />
          </button>
        </div>

        {puzzles.length > 0 && (
          <div className="px-6 py-3 border-b border-slate-100 bg-white flex flex-wrap items-center justify-between gap-3">
            <span className="text-sm text-slate-500 font-medium">
              {completedCount} of {puzzles.length} completed
            </span>

            {confirmingReset ? (
              <div className="flex items-center gap-2">
                <span className="text-xs font-medium text-amber-700">
                  Reset all {completedCount} completed {completedCount === 1 ? 'puzzle' : 'puzzles'}?
                </span>
                <button
                  onClick={() => setConfirmingReset(false)}
                  className="px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg transition-colors"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfirmReset}
                  className="px-3 py-1.5 text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 rounded-lg transition-colors"
                >
                  Confirm Reset
                </button>
              </div>
            ) : (
              <button
                onClick={() => {
                  setResetNotice(false);
                  setConfirmingReset(true);
                }}
                disabled={completedCount === 0}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold border border-slate-200 text-slate-700 hover:bg-slate-50 hover:border-slate-300 rounded-lg transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Reset Completed
              </button>
            )}
          </div>
        )}
        
        <div className="p-6 overflow-y-auto flex-1 space-y-3 bg-slate-50/50">
          {resetNotice && (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-xl flex items-center gap-2 text-emerald-700 text-sm font-medium">
              <CheckCircle2 className="w-4 h-4 shrink-0" />
              All completed library puzzles have been reset and can now be replayed.
            </div>
          )}

          {puzzles.length === 0 ? (
            <div className="text-center py-12">
              <Library className="w-12 h-12 text-slate-300 mx-auto mb-3" />
              <p className="text-slate-500 font-medium">No saved puzzles yet.</p>
              <p className="text-sm text-slate-400 mt-1">Generate a daily, random, or custom puzzle to save it here.</p>
            </div>
          ) : (
            puzzles.map(p => {
              const isCompleted = completedSet.has(p.id);
              return (
                <div key={p.id} className="flex items-center justify-between p-4 bg-white border border-slate-200 rounded-xl hover:border-primary-300 hover:shadow-sm transition-all">
                  <div>
                    <h3 className="font-bold text-slate-800">{p.theme}</h3>
                    <p className="text-sm text-slate-500 mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>{p.clues.length} clues • {p.hiddenMessage.length} letter message</span>
                      {isCompleted && (
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700">
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Completed
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <button 
                      onClick={() => onSelect(p)} 
                      className="flex items-center gap-1 px-3 py-2 bg-primary-50 text-primary-600 hover:bg-primary-100 rounded-lg transition-colors font-medium text-sm"
                    >
                      <Play className="w-4 h-4" />
                      Play
                    </button>
                    <button 
                      onClick={() => onEdit(p)} 
                      className="p-2 text-slate-400 hover:text-blue-600 hover:bg-blue-50 rounded-lg transition-colors"
                      title="Edit Puzzle"
                    >
                      <svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></svg>
                    </button>
                    <button 
                      onClick={() => onDelete(p.id)} 
                      className="p-2 text-slate-400 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors"
                      title="Delete Puzzle"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
