import { useState } from "react";
import { Check, ChevronsUpDown, Building2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { useBranch } from "@/contexts/BranchContext";
import { cn } from "@/lib/utils";

export function BranchSwitcher() {
  const { selectedBranchId, setSelectedBranchId, canSwitch, options, selectedBranchName } = useBranch();
  const [open, setOpen] = useState(false);

  if (!canSwitch) return null;

  const handlePick = (val: number | null) => {
    setOpen(false);
    if (val === selectedBranchId) return;
    setSelectedBranchId(val);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Select branch"
          data-testid="branch-switcher-trigger"
          className="h-8 gap-2 px-2.5 text-xs font-medium max-w-[220px]"
        >
          <Building2 className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="truncate">{selectedBranchName}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 opacity-50 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[260px] p-0" align="end">
        <Command>
          <CommandInput placeholder="Search branches…" className="h-9" />
          <CommandList>
            <CommandEmpty>No branch found.</CommandEmpty>
            <CommandGroup heading="Scope">
              <CommandItem
                value="all branches"
                onSelect={() => handlePick(null)}
                data-testid="branch-option-all"
              >
                <Check className={cn("mr-2 h-4 w-4", selectedBranchId == null ? "opacity-100" : "opacity-0")} />
                All branches
              </CommandItem>
            </CommandGroup>
            <CommandGroup heading="Branches">
              {options.map(b => (
                <CommandItem
                  key={b.id}
                  value={`${b.name} ${b.id}`}
                  onSelect={() => handlePick(b.id)}
                  data-testid={`branch-option-${b.id}`}
                >
                  <Check className={cn("mr-2 h-4 w-4", selectedBranchId === b.id ? "opacity-100" : "opacity-0")} />
                  <span className="truncate">{b.name}</span>
                  <span className="ml-auto text-[10px] text-muted-foreground">#{b.id}</span>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
