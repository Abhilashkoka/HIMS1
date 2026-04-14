import { Save, RotateCcw, X, EyeOff } from "lucide-react";

interface PersonaliseToolbarProps {
  isDirty: boolean;
  isSaving: boolean;
  onSave: () => void;
  onReset: () => void;
  onExit: () => void;
  hiddenCount: number;
}

export default function PersonaliseToolbar({ isDirty, isSaving, onSave, onReset, onExit, hiddenCount }: PersonaliseToolbarProps) {
  return (
    <div className="flex items-center gap-3 px-4 py-2.5 bg-amber-50 border-b border-amber-200 mb-3">
      <span className="text-xs font-bold text-amber-700 flex-1">Personalise Mode</span>
      {hiddenCount > 0 && (
        <span className="flex items-center gap-1 text-[11px] text-purple-600">
          <EyeOff size={11} /> {hiddenCount} hidden
        </span>
      )}
      <button onClick={onReset} className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:border-red-300 hover:text-red-600 transition-colors">
        <RotateCcw size={11} /> Reset to default
      </button>
      <button onClick={onSave} disabled={!isDirty || isSaving} className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-white bg-amber-500 hover:bg-amber-600 rounded-lg disabled:opacity-50 transition-colors">
        <Save size={11} className={isSaving ? "animate-pulse" : ""} /> {isSaving ? "Saving..." : "Save my layout"}
      </button>
      <button onClick={onExit} className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors">
        <X size={11} /> Exit personalise
      </button>
    </div>
  );
}
