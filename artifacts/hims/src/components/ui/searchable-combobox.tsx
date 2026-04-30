import * as React from "react";
import { Check, ChevronsUpDown, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { cn } from "@/lib/utils";

export interface ComboboxOption {
  value: string;
  label: string;
  hint?: string;
}

interface SearchableComboboxProps {
  options: ComboboxOption[];
  value: string;
  onChange: (val: string) => void;
  placeholder?: string;
  searchPlaceholder?: string;
  emptyText?: string;
  allLabel?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  disabled?: boolean;
  className?: string;
  triggerClassName?: string;
  contentClassName?: string;
  testId?: string;
}

export function SearchableCombobox({
  options,
  value,
  onChange,
  placeholder = "Select…",
  searchPlaceholder = "Search…",
  emptyText = "No matches.",
  allLabel,
  ariaLabel,
  ariaLabelledBy,
  disabled,
  className,
  triggerClassName,
  contentClassName,
  testId,
}: SearchableComboboxProps) {
  const [open, setOpen] = React.useState(false);
  const selected = React.useMemo(
    () => options.find((o) => o.value === value),
    [options, value],
  );

  const displayLabel = value === ""
    ? (allLabel ?? placeholder)
    : selected?.label ?? placeholder;

  const handlePick = (next: string) => {
    setOpen(false);
    if (next !== value) onChange(next);
  };

  return (
    <div className={cn("inline-flex items-center gap-1", className)}>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            type="button"
            variant="outline"
            role="combobox"
            aria-expanded={open}
            aria-label={ariaLabelledBy ? undefined : (ariaLabel ?? placeholder)}
            aria-labelledby={ariaLabelledBy}
            disabled={disabled}
            data-testid={testId}
            className={cn(
              "h-8 justify-between gap-2 px-2.5 text-sm font-normal min-w-[180px]",
              triggerClassName,
            )}
          >
            <span className={cn("truncate", value === "" && "text-muted-foreground")}>
              {displayLabel}
            </span>
            <ChevronsUpDown className="h-3.5 w-3.5 opacity-50 shrink-0" />
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className={cn("w-[260px] p-0", contentClassName)}
          align="start"
        >
          <Command
            filter={(val, search) => {
              if (!search) return 1;
              return val.toLowerCase().includes(search.toLowerCase()) ? 1 : 0;
            }}
          >
            <CommandInput placeholder={searchPlaceholder} className="h-9" />
            <CommandList>
              <CommandEmpty>{emptyText}</CommandEmpty>
              <CommandGroup>
                {allLabel !== undefined && (
                  <CommandItem
                    value={`__all__ ${allLabel}`}
                    onSelect={() => handlePick("")}
                    data-testid={testId ? `${testId}-option-all` : undefined}
                  >
                    <Check className={cn("mr-2 h-4 w-4", value === "" ? "opacity-100" : "opacity-0")} />
                    <span className="truncate">{allLabel}</span>
                  </CommandItem>
                )}
                {options.map((opt) => (
                  <CommandItem
                    key={opt.value}
                    value={`${opt.label} ${opt.hint ?? ""} ${opt.value}`}
                    onSelect={() => handlePick(opt.value)}
                    data-testid={testId ? `${testId}-option-${opt.value}` : undefined}
                  >
                    <Check className={cn("mr-2 h-4 w-4", value === opt.value ? "opacity-100" : "opacity-0")} />
                    <span className="truncate">{opt.label}</span>
                    {opt.hint && (
                      <span className="ml-auto text-[10px] text-muted-foreground">{opt.hint}</span>
                    )}
                  </CommandItem>
                ))}
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>
      {value !== "" && !disabled && (
        <button
          type="button"
          aria-label={`Clear ${ariaLabel ?? placeholder}`}
          onClick={() => onChange("")}
          data-testid={testId ? `${testId}-clear` : undefined}
          className="text-gray-400 hover:text-gray-600 p-0.5"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      )}
    </div>
  );
}
