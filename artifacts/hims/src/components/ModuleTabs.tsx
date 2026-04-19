import { type ReactNode } from "react";
import { useAppearance } from "@/contexts/AppearanceContext";
import {
  TabStyleId,
  DEFAULT_GLOBAL_TAB_STYLE,
} from "@/lib/tab-styles";

export interface ModuleTabItem {
  id: string;
  label: ReactNode;
  /** Optional grouping key. A vertical separator is rendered between groups. */
  group?: string;
  /** Optional badge (e.g. count) shown next to the label. */
  badge?: ReactNode;
  /** Disable this tab. */
  disabled?: boolean;
}

export interface ModuleTabsProps {
  /** Stable module identifier used to look up the configured style. */
  moduleId: string;
  tabs: ModuleTabItem[];
  value: string;
  onChange: (id: string) => void;
  /** Override the configured style (e.g. for previews). */
  styleOverride?: TabStyleId;
  /** Optional className for the container. */
  className?: string;
}

function resolveStyle(spec: ReturnType<typeof useAppearance>["spec"], moduleId: string): TabStyleId {
  if (spec.tabStyleMode === "per_module" && spec.moduleTabStyles && spec.moduleTabStyles[moduleId]) {
    return spec.moduleTabStyles[moduleId];
  }
  return spec.globalTabStyle || DEFAULT_GLOBAL_TAB_STYLE;
}

export function ModuleTabs({ moduleId, tabs, value, onChange, styleOverride, className }: ModuleTabsProps) {
  const { spec } = useAppearance();
  const variant: TabStyleId = styleOverride ?? resolveStyle(spec, moduleId);
  return <ModuleTabsView variant={variant} tabs={tabs} value={value} onChange={onChange} className={className} />;
}

// Stateless renderer used both by ModuleTabs (live) and the settings preview.
export function ModuleTabsView({
  variant,
  tabs,
  value,
  onChange,
  className,
}: {
  variant: TabStyleId;
  tabs: ModuleTabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}) {
  switch (variant) {
    case "segmented":
      return <SegmentedTabs tabs={tabs} value={value} onChange={onChange} className={className} />;
    case "boxed":
      return <BoxedTabs tabs={tabs} value={value} onChange={onChange} className={className} />;
    case "folder":
      return <FolderTabs tabs={tabs} value={value} onChange={onChange} className={className} />;
    case "minimal":
      return <MinimalTabs tabs={tabs} value={value} onChange={onChange} className={className} />;
    case "underline":
    default:
      return <UnderlineTabs tabs={tabs} value={value} onChange={onChange} className={className} />;
  }
}

// ---- Variants ----

interface BaseProps {
  tabs: ModuleTabItem[];
  value: string;
  onChange: (id: string) => void;
  className?: string;
}

function withGroupSeparators(tabs: ModuleTabItem[]) {
  return tabs.map((t, i) => ({
    tab: t,
    showSeparator: i > 0 && tabs[i - 1].group !== t.group,
  }));
}

function UnderlineTabs({ tabs, value, onChange, className }: BaseProps) {
  return (
    <div className={`border-b bg-background overflow-x-auto ${className || ""}`}>
      <div className="flex gap-0.5 min-w-max">
        {withGroupSeparators(tabs).map(({ tab: t, showSeparator }) => (
          <span key={t.id} className="flex items-center">
            {showSeparator && <span className="mx-1 text-muted-foreground/40">|</span>}
            <button
              onClick={() => !t.disabled && onChange(t.id)}
              disabled={t.disabled}
              className={`px-3 py-3 text-sm font-medium border-b-2 transition-colors whitespace-nowrap disabled:opacity-50 ${
                value === t.id
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
              {t.badge != null && <span className="ml-1.5">{t.badge}</span>}
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

function SegmentedTabs({ tabs, value, onChange, className }: BaseProps) {
  return (
    <div className={`bg-background overflow-x-auto px-3 py-2 ${className || ""}`}>
      <div className="inline-flex bg-muted rounded-md p-0.5 gap-0.5 min-w-max">
        {withGroupSeparators(tabs).map(({ tab: t, showSeparator }) => (
          <span key={t.id} className="flex items-center">
            {showSeparator && <span className="mx-1 h-4 w-px bg-border" />}
            <button
              onClick={() => !t.disabled && onChange(t.id)}
              disabled={t.disabled}
              className={`px-3 py-1.5 text-sm rounded transition-colors whitespace-nowrap disabled:opacity-50 ${
                value === t.id
                  ? "bg-background text-foreground shadow-sm font-medium"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {t.label}
              {t.badge != null && <span className="ml-1.5">{t.badge}</span>}
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

function BoxedTabs({ tabs, value, onChange, className }: BaseProps) {
  return (
    <div className={`bg-background px-3 py-2 overflow-x-auto ${className || ""}`}>
      <div className="flex gap-1 bg-muted/50 rounded-lg p-1 min-w-max">
        {withGroupSeparators(tabs).map(({ tab: t, showSeparator }) => (
          <span key={t.id} className="flex items-center">
            {showSeparator && <span className="mx-1 h-5 w-px bg-border" />}
            <button
              onClick={() => !t.disabled && onChange(t.id)}
              disabled={t.disabled}
              className={`px-3 py-1.5 text-sm rounded-md transition-colors whitespace-nowrap disabled:opacity-50 ${
                value === t.id
                  ? "bg-background text-foreground shadow-sm font-medium"
                  : "text-muted-foreground hover:text-foreground hover:bg-background/60"
              }`}
            >
              {t.label}
              {t.badge != null && <span className="ml-1.5">{t.badge}</span>}
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

// Folder tabs use the theme's primary color as a top accent on the active
// tab so they pick up the customer's brand color from Appearance > Colors.
function FolderTabs({ tabs, value, onChange, className }: BaseProps) {
  return (
    <div className={`border-b bg-muted/30 px-3 pt-2 overflow-x-auto ${className || ""}`}>
      <div className="flex gap-0.5 min-w-max -mb-px">
        {withGroupSeparators(tabs).map(({ tab: t, showSeparator }) => (
          <span key={t.id} className="flex items-center">
            {showSeparator && <span className="mx-1 self-end text-muted-foreground/40 mb-2">|</span>}
            <button
              onClick={() => !t.disabled && onChange(t.id)}
              disabled={t.disabled}
              style={value === t.id ? { borderTopColor: "hsl(var(--primary))" } : undefined}
              className={`px-4 py-2 text-sm rounded-t-md border border-b-0 transition-colors whitespace-nowrap disabled:opacity-50 ${
                value === t.id
                  ? "bg-background border-x-border border-t-2 text-primary font-medium shadow-[0_-1px_0_hsl(var(--primary))]"
                  : "bg-transparent border-transparent text-muted-foreground hover:text-foreground hover:bg-background/60"
              }`}
            >
              {t.label}
              {t.badge != null && <span className="ml-1.5">{t.badge}</span>}
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}

function MinimalTabs({ tabs, value, onChange, className }: BaseProps) {
  return (
    <div className={`bg-background px-4 py-3 overflow-x-auto ${className || ""}`}>
      <div className="flex gap-5 min-w-max items-center">
        {withGroupSeparators(tabs).map(({ tab: t, showSeparator }) => (
          <span key={t.id} className="flex items-center">
            {showSeparator && <span className="mr-5 text-muted-foreground/40">·</span>}
            <button
              onClick={() => !t.disabled && onChange(t.id)}
              disabled={t.disabled}
              className={`text-sm transition-colors whitespace-nowrap disabled:opacity-50 inline-flex items-center gap-1.5 ${
                value === t.id
                  ? "text-primary font-semibold"
                  : "text-muted-foreground hover:text-foreground"
              }`}
            >
              {value === t.id && <span className="h-1.5 w-1.5 rounded-full bg-primary" />}
              {t.label}
              {t.badge != null && <span className="ml-1">{t.badge}</span>}
            </button>
          </span>
        ))}
      </div>
    </div>
  );
}
