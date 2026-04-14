import { useState } from "react";
import { Sparkles, ChevronDown, ChevronUp } from "lucide-react";
import WidgetWrapper from "./WidgetWrapper";

export default function AiNarrativeCard(props: any) {
  const { widget, data, isLoading, error, onRefresh, onDrillDown, isDesignMode, onConfigClick } = props;
  const [expanded, setExpanded] = useState(false);
  const narrative = data?.narrative || "";
  const preview = narrative.slice(0, 200);
  const hasMore = narrative.length > 200;

  return (
    <WidgetWrapper widget={widget} data={data} isLoading={isLoading} error={error} onRefresh={onRefresh} onDrillDown={onDrillDown} isDesignMode={isDesignMode} onConfigClick={onConfigClick}>
      <div className="h-full flex flex-col">
        <div className="flex items-center gap-1.5 mb-2 flex-shrink-0">
          <div className="w-5 h-5 rounded-full bg-purple-100 flex items-center justify-center">
            <Sparkles size={10} className="text-purple-600" />
          </div>
          <span className="text-[10px] font-medium text-purple-600">AI Morning Brief</span>
          <span className="text-[9px] text-gray-400 ml-auto">
            Generated {new Date().toLocaleTimeString("en-IN", { hour: "2-digit", minute: "2-digit" })}
          </span>
        </div>
        <div className="flex-1 overflow-y-auto">
          <p className="text-[11px] text-gray-600 leading-relaxed whitespace-pre-line">
            {expanded ? narrative : preview}
            {!expanded && hasMore && "..."}
          </p>
        </div>
        {hasMore && (
          <button
            onClick={(e) => { e.stopPropagation(); setExpanded(!expanded); }}
            className="flex items-center gap-1 text-[10px] text-purple-500 hover:text-purple-700 mt-1 flex-shrink-0"
          >
            {expanded ? <><ChevronUp size={11} />Show less</> : <><ChevronDown size={11} />Read full brief</>}
          </button>
        )}
      </div>
    </WidgetWrapper>
  );
}
