import { useState } from "react";
import { Check, ChevronsUpDown, Briefcase } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList,
} from "@/components/ui/command";
import { useEntity } from "@/contexts/EntityContext";
import { cn } from "@/lib/utils";

export function EntitySwitcher() {
  const { selectedEntityId, setSelectedEntityId, canSwitch, options, selectedEntity, organization } = useEntity();
  const [open, setOpen] = useState(false);

  if (!canSwitch && !selectedEntity) return null;
  const label = selectedEntity?.name || organization?.name || "Entity";

  // If only one entity is available we still show a small read-only badge.
  if (!canSwitch) {
    return (
      <div className="flex items-center gap-1.5 px-2 h-8 rounded-md border bg-muted/30 text-xs font-medium max-w-[220px]" data-testid="entity-badge">
        <Briefcase className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
        <span className="truncate">{label}</span>
      </div>
    );
  }

  const handlePick = (id: number) => {
    setOpen(false);
    if (id === selectedEntityId) return;
    setSelectedEntityId(id);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label="Select entity"
          data-testid="entity-switcher-trigger"
          className="h-8 gap-2 px-2.5 text-xs font-medium max-w-[220px]"
        >
          <Briefcase className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
          <span className="truncate">{label}</span>
          <ChevronsUpDown className="h-3.5 w-3.5 opacity-50 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-[280px] p-0" align="end">
        <Command>
          <CommandInput placeholder="Search entities…" className="h-9" />
          <CommandList>
            <CommandEmpty>No entity found.</CommandEmpty>
            <CommandGroup heading={organization?.name || "Entities"}>
              {options.map(e => (
                <CommandItem
                  key={e.id}
                  value={`${e.name} ${e.shortCode} ${e.id}`}
                  onSelect={() => handlePick(e.id)}
                  data-testid={`entity-option-${e.id}`}
                >
                  <Check className={cn("mr-2 h-4 w-4", selectedEntityId === e.id ? "opacity-100" : "opacity-0")} />
                  <div className="flex-1 min-w-0">
                    <div className="truncate font-medium">{e.name}</div>
                    <div className="text-[10px] text-muted-foreground truncate">{e.shortCode} · {e.role}</div>
                  </div>
                </CommandItem>
              ))}
            </CommandGroup>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
