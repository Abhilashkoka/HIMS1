import { authFetch } from "@/lib/authFetch";
import { useState, useRef, useCallback, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { HexColorPicker } from "react-colorful";
import {
  QrCode, Type, Minus, Image, Trash2, Plus, Save, Eye, Settings,
  AlignLeft, Copy, ArrowLeft, Search, Star, X, GripVertical,
} from "lucide-react";

const API = import.meta.env.VITE_API_URL || "/api";
const MM_TO_PX = 3.78;

function authHeaders(json = false): Record<string, string> {
  const token = localStorage.getItem("hims_access_token") || "";
  const h: Record<string, string> = { Authorization: `Bearer ${token}` };
  if (json) h["Content-Type"] = "application/json";
  return h;
}

const FIELD_LIBRARY = {
  auto_fields: [
    { key: "po_number", label: "PO Number", source: "auto" as const },
    { key: "sku_code", label: "SKU / Item Code", source: "auto" as const },
    { key: "item_name", label: "Item Name", source: "auto" as const },
    { key: "item_code", label: "Item Code", source: "auto" as const },
    { key: "vendor_name", label: "Vendor Name", source: "auto" as const },
    { key: "vendor_code", label: "Vendor Code", source: "auto" as const },
    { key: "unit_price", label: "Unit Price (₹)", source: "auto" as const },
    { key: "uom", label: "Unit of Measure", source: "auto" as const },
    { key: "hospital_name", label: "Hospital Name", source: "auto" as const },
    { key: "qr_uid", label: "QR UID", source: "auto" as const },
    { key: "generated_date", label: "Print Date", source: "auto" as const },
  ],
  vendor_fields: [
    { key: "batch_number", label: "Batch Number", source: "vendor_input" as const, required: true },
    { key: "lot_number", label: "Lot Number", source: "vendor_input" as const },
    { key: "expiry_date", label: "Expiry Date", source: "vendor_input" as const, required: true, category: ["medicine", "surgical_consumable", "lab_reagent"] },
    { key: "manufactured_date", label: "Mfg Date", source: "vendor_input" as const },
    { key: "dispatch_qty", label: "Dispatch Qty", source: "vendor_input" as const, required: true },
    { key: "carton_number", label: "Carton #", source: "vendor_input" as const },
    { key: "serial_number", label: "Serial Number", source: "vendor_input" as const, category: ["medical_equipment", "implant"] },
    { key: "udi_code", label: "UDI Code", source: "vendor_input" as const, category: ["implant", "medical_equipment"] },
    { key: "invoice_number", label: "Invoice No", source: "vendor_input" as const },
    { key: "mrp", label: "MRP (₹)", source: "vendor_input" as const, category: ["medicine"] },
    { key: "storage_condition", label: "Storage", source: "vendor_input" as const, category: ["medicine", "lab_reagent"] },
  ],
};

const ELEMENT_TYPES: Record<string, { icon: React.ReactNode; label: string; color: string }> = {
  qr_code: { icon: <QrCode size={14} />, label: "QR Code", color: "blue" },
  text: { icon: <Type size={14} />, label: "Text Field", color: "green" },
  static_text: { icon: <AlignLeft size={14} />, label: "Static Text", color: "gray" },
  divider: { icon: <Minus size={14} />, label: "Divider Line", color: "gray" },
  logo: { icon: <Image size={14} />, label: "Hospital Logo", color: "purple" },
};

const PRODUCT_CATEGORIES = [
  { value: "medicine", label: "Medicine" },
  { value: "surgical_consumable", label: "Surgical Consumable" },
  { value: "medical_equipment", label: "Medical Equipment" },
  { value: "implant", label: "Implant" },
  { value: "lab_reagent", label: "Lab Reagent" },
  { value: "general_store", label: "General Store" },
  { value: "it_asset", label: "IT Asset" },
  { value: "linen", label: "Linen" },
];

interface TemplateElement {
  id: string;
  type: string;
  field_key?: string;
  x_mm: number;
  y_mm: number;
  size_mm?: number;
  error_correction?: string;
  color?: string;
  background?: string;
  font_size?: number;
  font_weight?: string;
  width_mm?: number;
  height_mm?: number;
  prefix?: string;
  suffix?: string;
  truncate?: number;
  text?: string;
  line_width?: number;
}

interface TemplateData {
  id?: number;
  template_name: string;
  product_category: string;
  label_width_mm: number;
  label_height_mm: number;
  sticker_count_rule: string;
  custom_sticker_formula?: string;
  print_format: string;
  labels_per_row: number;
  labels_per_page: number;
  gs1_compliant: boolean;
  gs1_company_prefix?: string;
  is_default_for_category?: boolean;
  qr_data_fields: Array<{ field_key: string; label: string; source: string; required: boolean }>;
  label_layout: {
    background_color: string;
    border: boolean;
    border_color: string;
    border_width: number;
    elements: TemplateElement[];
  };
}

const defaultTemplate = (): TemplateData => ({
  template_name: "",
  product_category: "medicine",
  label_width_mm: 70,
  label_height_mm: 40,
  sticker_count_rule: "per_batch",
  print_format: "A4_sheet",
  labels_per_row: 3,
  labels_per_page: 12,
  gs1_compliant: false,
  qr_data_fields: [],
  label_layout: {
    background_color: "#FFFFFF",
    border: true,
    border_color: "#CCCCCC",
    border_width: 0.5,
    elements: [],
  },
});

export function TemplateDesigner({ existingTemplate, onSave, onCancel }: { existingTemplate?: TemplateData | null; onSave: () => void; onCancel: () => void }) {
  const [template, setTemplate] = useState<TemplateData>(existingTemplate || defaultTemplate());
  const [selectedElementId, setSelectedElementId] = useState<string | null>(null);
  const [activePanel, setActivePanel] = useState<"canvas" | "fields" | "settings">("canvas");
  const [previewMode, setPreviewMode] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragOffset, setDragOffset] = useState({ x: 0, y: 0 });
  const [showColorPicker, setShowColorPicker] = useState<string | null>(null);
  const [nudgeAnnouncement, setNudgeAnnouncement] = useState("");
  const [isAltResizeMode, setIsAltResizeMode] = useState(false);
  const canvasRef = useRef<HTMLDivElement>(null);
  const undoStackRef = useRef<Array<{ id: string; prev: TemplateElement }>>([]);
  const MAX_UNDO = 20;

  const pushUndo = (el: TemplateElement) => {
    undoStackRef.current.push({ id: el.id, prev: { ...el } });
    if (undoStackRef.current.length > MAX_UNDO) undoStackRef.current.shift();
  };

  useEffect(() => {
    if (!selectedElementId) {
      setIsAltResizeMode(false);
      return;
    }
    const onKeyDown = (e: KeyboardEvent) => { if (e.altKey) setIsAltResizeMode(true); };
    const onKeyUp = (e: KeyboardEvent) => { if (e.key === "Alt" || !e.altKey) setIsAltResizeMode(false); };
    const reset = () => setIsAltResizeMode(false);
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    window.addEventListener("blur", reset);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
      window.removeEventListener("blur", reset);
    };
  }, [selectedElementId]);

  const canvasW = template.label_width_mm * MM_TO_PX;
  const canvasH = template.label_height_mm * MM_TO_PX;
  const elements = template.label_layout.elements || [];
  const selectedElement = elements.find((e) => e.id === selectedElementId);

  const saveMutation = useMutation({
    mutationFn: (data: TemplateData) => {
      const url = data.id ? `${API}/inventory/qr-templates/${data.id}` : `${API}/inventory/qr-templates`;
      const method = data.id ? "PUT" : "POST";
      return authFetch(url, { method, headers: authHeaders(true), body: JSON.stringify(data) }).then((r) => {
        if (!r.ok) throw new Error("Failed");
        return r.json();
      });
    },
    onSuccess: () => onSave(),
  });

  const updateLayout = (changes: Partial<TemplateData["label_layout"]>) => {
    setTemplate((prev) => ({ ...prev, label_layout: { ...prev.label_layout, ...changes } }));
  };

  const addElement = (type: string, fieldKey?: string) => {
    const newEl: TemplateElement = {
      id: `el_${Date.now()}`,
      type,
      field_key: fieldKey,
      x_mm: template.label_width_mm / 2 - 8,
      y_mm: template.label_height_mm / 2 - 4,
      ...(type === "qr_code" ? { size_mm: 20, error_correction: "M", color: "#000000", background: "#FFFFFF" } : {}),
      ...(type === "text" ? { font_size: 7, font_weight: "normal", color: "#000000", width_mm: 30, prefix: "", suffix: "", truncate: 0 } : {}),
      ...(type === "static_text" ? { text: "Enter text", font_size: 7, color: "#888888", width_mm: 30 } : {}),
      ...(type === "divider" ? { width_mm: template.label_width_mm - 10, color: "#CCCCCC", line_width: 0.5 } : {}),
      ...(type === "logo" ? { width_mm: 20, height_mm: 10 } : {}),
    };
    updateLayout({ elements: [...elements, newEl] });
    setSelectedElementId(newEl.id);
  };

  const updateElement = (id: string, changes: Partial<TemplateElement>) => {
    updateLayout({ elements: elements.map((el) => (el.id === id ? { ...el, ...changes } : el)) });
  };

  const deleteElement = (id: string) => {
    updateLayout({ elements: elements.filter((e) => e.id !== id) });
    setSelectedElementId(null);
  };

  const duplicateElement = (id: string) => {
    const el = elements.find((e) => e.id === id);
    if (!el) return;
    const copy = { ...el, id: `el_${Date.now()}`, x_mm: el.x_mm + 3, y_mm: el.y_mm + 3 };
    updateLayout({ elements: [...elements, copy] });
    setSelectedElementId(copy.id);
  };

  const handleMouseDown = (e: React.MouseEvent, elId: string) => {
    e.stopPropagation();
    setSelectedElementId(elId);
    setIsDragging(true);
    const canvas = canvasRef.current!.getBoundingClientRect();
    const el = elements.find((x) => x.id === elId)!;
    setDragOffset({ x: e.clientX - canvas.left - el.x_mm * MM_TO_PX, y: e.clientY - canvas.top - el.y_mm * MM_TO_PX });
  };

  const handleMouseMove = useCallback(
    (e: React.MouseEvent) => {
      if (!isDragging || !selectedElementId || !canvasRef.current) return;
      const canvas = canvasRef.current.getBoundingClientRect();
      const newX = Math.max(0, Math.min((e.clientX - canvas.left - dragOffset.x) / MM_TO_PX, template.label_width_mm - 5));
      const newY = Math.max(0, Math.min((e.clientY - canvas.top - dragOffset.y) / MM_TO_PX, template.label_height_mm - 3));
      updateElement(selectedElementId, { x_mm: parseFloat(newX.toFixed(1)), y_mm: parseFloat(newY.toFixed(1)) });
    },
    [isDragging, selectedElementId, dragOffset, template.label_width_mm, template.label_height_mm]
  );

  const handleMouseUp = () => setIsDragging(false);

  const elementLabel = (el: TemplateElement): string => {
    if (el.type === "text") {
      const allFields = [...FIELD_LIBRARY.auto_fields, ...FIELD_LIBRARY.vendor_fields];
      const field = allFields.find((f) => f.key === el.field_key);
      return field?.label || el.field_key || "Text field";
    }
    if (el.type === "static_text") return el.text || "Static text";
    return ELEMENT_TYPES[el.type]?.label || el.type;
  };

  const nudgeElement = (id: string, dx: number, dy: number) => {
    const el = elements.find((e) => e.id === id);
    if (!el) return;
    const newX = parseFloat(Math.max(0, Math.min(el.x_mm + dx, template.label_width_mm - 5)).toFixed(1));
    const newY = parseFloat(Math.max(0, Math.min(el.y_mm + dy, template.label_height_mm - 3)).toFixed(1));
    if (newX === el.x_mm && newY === el.y_mm) return;
    pushUndo(el);
    updateElement(id, { x_mm: newX, y_mm: newY });
    setNudgeAnnouncement(`${elementLabel(el)} at X ${newX.toFixed(1)}mm, Y ${newY.toFixed(1)}mm.`);
  };

  const resizeElement = (id: string, dw: number, dh: number) => {
    const el = elements.find((e) => e.id === id);
    if (!el) return;
    const changes: Partial<TemplateElement> = {};
    let announced = false;

    if (el.type === "qr_code") {
      const delta = dw !== 0 ? dw : dh;
      const cur = el.size_mm || 20;
      const next = Math.max(10, Math.min(cur + delta, 35));
      if (next === cur) return;
      changes.size_mm = next;
      pushUndo(el);
      updateElement(id, changes);
      setNudgeAnnouncement(`${elementLabel(el)} size ${next}mm.`);
      return;
    }

    if (dw !== 0 && el.width_mm !== undefined) {
      const cur = el.width_mm;
      const next = parseFloat(Math.max(5, Math.min(cur + dw, template.label_width_mm)).toFixed(1));
      if (next !== cur) { changes.width_mm = next; announced = true; }
    }

    if (dh !== 0 && el.height_mm !== undefined) {
      const cur = el.height_mm;
      const next = parseFloat(Math.max(5, Math.min(cur + dh, template.label_height_mm)).toFixed(1));
      if (next !== cur) { changes.height_mm = next; announced = true; }
    }

    if (dh !== 0 && el.type === "divider" && el.line_width !== undefined) {
      const cur = el.line_width;
      const next = parseFloat(Math.max(0.25, Math.min(cur + dh * 0.25, 3)).toFixed(2));
      if (next !== cur) { changes.line_width = next; announced = true; }
    }

    if (!announced) return;
    pushUndo(el);
    updateElement(id, changes);

    const updatedEl = { ...el, ...changes };
    const parts: string[] = [elementLabel(el)];
    if (updatedEl.width_mm !== undefined) parts.push(`width ${updatedEl.width_mm.toFixed(1)}mm`);
    if (updatedEl.height_mm !== undefined) parts.push(`height ${updatedEl.height_mm.toFixed(1)}mm`);
    if (el.type === "divider" && updatedEl.line_width !== undefined) parts.push(`thickness ${updatedEl.line_width}mm`);
    setNudgeAnnouncement(parts.join(", ") + ".");
  };

  const undoLast = (elId: string) => {
    const last = undoStackRef.current.pop();
    if (!last) {
      setNudgeAnnouncement("Nothing to undo.");
      return;
    }
    const el = elements.find((e) => e.id === last.id);
    if (!el) {
      setNudgeAnnouncement("Nothing to undo.");
      return;
    }
    updateElement(last.id, {
      x_mm: last.prev.x_mm,
      y_mm: last.prev.y_mm,
      size_mm: last.prev.size_mm,
      width_mm: last.prev.width_mm,
      height_mm: last.prev.height_mm,
      line_width: last.prev.line_width,
    });
    setSelectedElementId(last.id);
    const parts: string[] = [`Undo. ${elementLabel(el)}`, `X ${last.prev.x_mm.toFixed(1)}mm`, `Y ${last.prev.y_mm.toFixed(1)}mm`];
    if (last.prev.size_mm !== undefined) parts.push(`size ${last.prev.size_mm}mm`);
    if (last.prev.width_mm !== undefined) parts.push(`width ${last.prev.width_mm.toFixed(1)}mm`);
    if (last.prev.height_mm !== undefined) parts.push(`height ${last.prev.height_mm.toFixed(1)}mm`);
    if (last.prev.line_width !== undefined) parts.push(`thickness ${last.prev.line_width}mm`);
    setNudgeAnnouncement(parts.join(", ") + ".");
  };

  const handleElementKeyDown = (e: React.KeyboardEvent<HTMLDivElement>, elId: string) => {
    if ((e.ctrlKey || e.metaKey) && (e.key === "z" || e.key === "Z") && !e.shiftKey) {
      e.preventDefault();
      e.stopPropagation();
      undoLast(elId);
      return;
    }
    const step = e.shiftKey ? 5 : 1;
    if (e.altKey && e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); resizeElement(elId, -step, 0); return; }
    if (e.altKey && e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); resizeElement(elId, step, 0); return; }
    if (e.altKey && e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); resizeElement(elId, 0, -step); return; }
    if (e.altKey && e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); resizeElement(elId, 0, step); return; }
    if (e.key === "ArrowLeft") { e.preventDefault(); e.stopPropagation(); nudgeElement(elId, -step, 0); return; }
    if (e.key === "ArrowRight") { e.preventDefault(); e.stopPropagation(); nudgeElement(elId, step, 0); return; }
    if (e.key === "ArrowUp") { e.preventDefault(); e.stopPropagation(); nudgeElement(elId, 0, -step); return; }
    if (e.key === "ArrowDown") { e.preventDefault(); e.stopPropagation(); nudgeElement(elId, 0, step); return; }
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setSelectedElementId(null);
      setNudgeAnnouncement("");
      (e.currentTarget as HTMLDivElement).blur();
    }
  };

  const a11yProps = (el: TemplateElement) => ({
    tabIndex: 0,
    role: "button" as const,
    "aria-label": `${elementLabel(el)} at X ${el.x_mm.toFixed(1)}mm, Y ${el.y_mm.toFixed(1)}mm. Arrow keys nudge 1mm, Shift+arrow 5mm. Alt+arrow resize 1mm, Shift+Alt+arrow 5mm. Control+Z to undo. Escape to deselect.`,
    "aria-pressed": el.id === selectedElementId,
    "aria-keyshortcuts": "ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Alt+ArrowUp Alt+ArrowDown Alt+ArrowLeft Alt+ArrowRight Shift+Alt+ArrowUp Shift+Alt+ArrowDown Shift+Alt+ArrowLeft Shift+Alt+ArrowRight Control+Z Escape",
    onFocus: () => setSelectedElementId(el.id),
    onKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => handleElementKeyDown(e, el.id),
    "data-testid": `qr-canvas-element-${el.id}`,
  });

  const renderCanvasElement = (el: TemplateElement) => {
    const isSelected = el.id === selectedElementId;
    const resizeHint = isSelected && isAltResizeMode;
    const left = el.x_mm * MM_TO_PX;
    const top = el.y_mm * MM_TO_PX;
    const selStyle = isSelected
      ? resizeHint
        ? { outline: "2px dashed #F59E0B", outlineOffset: "2px" }
        : { outline: "2px solid #3B82F6", outlineOffset: "1px" }
      : {};
    const moveCursor = isDragging ? "grabbing" : "grab";
    const elCursor = resizeHint ? "nwse-resize" : moveCursor;

    if (el.type === "qr_code") {
      const sz = (el.size_mm || 20) * MM_TO_PX;
      return (
        <div key={el.id} {...a11yProps(el)} style={{ position: "absolute", left, top, width: sz, height: sz, background: el.background || "#FFF", border: "1px solid #ddd", display: "flex", alignItems: "center", justifyContent: "center", cursor: elCursor, ...selStyle }} onMouseDown={(e) => handleMouseDown(e, el.id)}>
          <QrCode size={Math.max(16, (el.size_mm! - 4) * MM_TO_PX)} color={el.color || "#000"} />
        </div>
      );
    }
    if (el.type === "text" || el.type === "static_text") {
      const allFields = [...FIELD_LIBRARY.auto_fields, ...FIELD_LIBRARY.vendor_fields];
      const field = allFields.find((f) => f.key === el.field_key);
      const displayText = el.type === "static_text" ? el.text : (el.prefix || "") + (field?.label || el.field_key || "Field") + (el.suffix || "");
      return (
        <div key={el.id} {...a11yProps(el)} style={{ position: "absolute", left, top, width: (el.width_mm || 30) * MM_TO_PX, fontSize: `${el.font_size || 7}pt`, fontWeight: el.font_weight || "normal", color: el.color || "#000", cursor: elCursor, whiteSpace: "nowrap", overflow: "hidden", userSelect: "none", ...selStyle }} onMouseDown={(e) => handleMouseDown(e, el.id)}>
          {displayText}
        </div>
      );
    }
    if (el.type === "divider") {
      return <div key={el.id} {...a11yProps(el)} style={{ position: "absolute", left, top, width: (el.width_mm || 40) * MM_TO_PX, height: Math.max(1, (el.line_width || 0.5) * MM_TO_PX), background: el.color || "#CCC", cursor: elCursor, ...selStyle }} onMouseDown={(e) => handleMouseDown(e, el.id)} />;
    }
    if (el.type === "logo") {
      return (
        <div key={el.id} {...a11yProps(el)} style={{ position: "absolute", left, top, width: (el.width_mm || 20) * MM_TO_PX, height: (el.height_mm || 10) * MM_TO_PX, border: "1px dashed #9CA3AF", display: "flex", alignItems: "center", justifyContent: "center", cursor: elCursor, ...selStyle }} onMouseDown={(e) => handleMouseDown(e, el.id)}>
          <Image size={14} className="text-gray-400" />
        </div>
      );
    }
    return null;
  };

  const renderPropertiesPanel = () => {
    if (!selectedElement) {
      return <div className="text-center py-8 text-xs text-muted-foreground">Click an element on the canvas to edit its properties</div>;
    }
    const el = selectedElement;
    return (
      <div className="space-y-3 p-3">
        <div className="flex items-center justify-between">
          <p className="text-xs font-bold">{ELEMENT_TYPES[el.type]?.label}</p>
          <div className="flex gap-1">
            <button onClick={() => duplicateElement(el.id)} className="p-1 text-muted-foreground hover:text-blue-600 rounded"><Copy size={13} /></button>
            <button onClick={() => deleteElement(el.id)} className="p-1 text-muted-foreground hover:text-red-600 rounded"><Trash2 size={13} /></button>
          </div>
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div><label className="text-[10px] text-muted-foreground block mb-0.5">X (mm)</label><Input type="number" value={el.x_mm} step={0.5} min={0} max={template.label_width_mm} onChange={(e) => updateElement(el.id, { x_mm: parseFloat(e.target.value) || 0 })} className="h-7 text-xs" /></div>
          <div><label className="text-[10px] text-muted-foreground block mb-0.5">Y (mm)</label><Input type="number" value={el.y_mm} step={0.5} min={0} max={template.label_height_mm} onChange={(e) => updateElement(el.id, { y_mm: parseFloat(e.target.value) || 0 })} className="h-7 text-xs" /></div>
        </div>
        {el.type === "qr_code" && (
          <>
            <div>
              <label className="text-[10px] text-muted-foreground block mb-0.5">Size (mm)</label>
              <input type="range" value={el.size_mm || 20} min={10} max={35} step={1} onChange={(e) => updateElement(el.id, { size_mm: parseInt(e.target.value) })} className="w-full" />
              <span className="text-[10px] text-muted-foreground">{el.size_mm || 20}mm</span>
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground block mb-0.5">Error Correction</label>
              <select value={el.error_correction || "M"} onChange={(e) => updateElement(el.id, { error_correction: e.target.value })} className="w-full text-xs border rounded-lg px-2 py-1 outline-none">
                <option value="L">L — 7% recovery</option>
                <option value="M">M — 15% recovery</option>
                <option value="Q">Q — 25% recovery</option>
                <option value="H">H — 30% recovery</option>
              </select>
            </div>
          </>
        )}
        {(el.type === "text" || el.type === "static_text") && (
          <>
            {el.type === "text" && (
              <>
                <div>
                  <label className="text-[10px] text-muted-foreground block mb-0.5">Data Field</label>
                  <select value={el.field_key || ""} onChange={(e) => updateElement(el.id, { field_key: e.target.value })} className="w-full text-xs border rounded-lg px-2 py-1 outline-none">
                    <option value="">Select field...</option>
                    <optgroup label="Auto Fields (from PO)">
                      {FIELD_LIBRARY.auto_fields.map((f) => (<option key={f.key} value={f.key}>{f.label}</option>))}
                    </optgroup>
                    <optgroup label="Vendor Input">
                      {FIELD_LIBRARY.vendor_fields.filter((f) => !f.category || f.category.includes(template.product_category)).map((f) => (<option key={f.key} value={f.key}>{f.label}</option>))}
                    </optgroup>
                  </select>
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div><label className="text-[10px] text-muted-foreground block mb-0.5">Prefix</label><Input type="text" value={el.prefix || ""} onChange={(e) => updateElement(el.id, { prefix: e.target.value })} placeholder="e.g. Batch: " className="h-7 text-xs" /></div>
                  <div><label className="text-[10px] text-muted-foreground block mb-0.5">Suffix</label><Input type="text" value={el.suffix || ""} onChange={(e) => updateElement(el.id, { suffix: e.target.value })} className="h-7 text-xs" /></div>
                </div>
              </>
            )}
            {el.type === "static_text" && (
              <div><label className="text-[10px] text-muted-foreground block mb-0.5">Text</label><Input type="text" value={el.text || ""} onChange={(e) => updateElement(el.id, { text: e.target.value })} className="h-7 text-xs" /></div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <div><label className="text-[10px] text-muted-foreground block mb-0.5">Font size (pt)</label><Input type="number" value={el.font_size || 7} min={5} max={24} onChange={(e) => updateElement(el.id, { font_size: parseInt(e.target.value) })} className="h-7 text-xs" /></div>
              <div><label className="text-[10px] text-muted-foreground block mb-0.5">Width (mm)</label><Input type="number" value={el.width_mm || 30} min={5} max={template.label_width_mm} onChange={(e) => updateElement(el.id, { width_mm: parseFloat(e.target.value) })} className="h-7 text-xs" /></div>
            </div>
            <div>
              <label className="text-[10px] text-muted-foreground block mb-0.5">Font weight</label>
              <select value={el.font_weight || "normal"} onChange={(e) => updateElement(el.id, { font_weight: e.target.value })} className="w-full text-xs border rounded-lg px-2 py-1 outline-none">
                <option value="normal">Normal</option>
                <option value="bold">Bold</option>
              </select>
            </div>
          </>
        )}
        {el.type === "divider" && (
          <div className="grid grid-cols-2 gap-2">
            <div><label className="text-[10px] text-muted-foreground block mb-0.5">Width (mm)</label><Input type="number" value={el.width_mm || 40} min={5} max={template.label_width_mm} onChange={(e) => updateElement(el.id, { width_mm: parseFloat(e.target.value) })} className="h-7 text-xs" /></div>
            <div><label className="text-[10px] text-muted-foreground block mb-0.5">Thickness</label><Input type="number" value={el.line_width || 0.5} min={0.25} max={3} step={0.25} onChange={(e) => updateElement(el.id, { line_width: parseFloat(e.target.value) })} className="h-7 text-xs" /></div>
          </div>
        )}
        {el.type === "logo" && (
          <div className="grid grid-cols-2 gap-2">
            <div><label className="text-[10px] text-muted-foreground block mb-0.5">Width (mm)</label><Input type="number" value={el.width_mm || 20} min={5} max={template.label_width_mm} onChange={(e) => updateElement(el.id, { width_mm: parseFloat(e.target.value) })} className="h-7 text-xs" /></div>
            <div><label className="text-[10px] text-muted-foreground block mb-0.5">Height (mm)</label><Input type="number" value={el.height_mm || 10} min={5} max={template.label_height_mm} onChange={(e) => updateElement(el.id, { height_mm: parseFloat(e.target.value) })} className="h-7 text-xs" /></div>
          </div>
        )}
        <div>
          <label className="text-[10px] text-muted-foreground block mb-1">Color</label>
          <div className="flex items-center gap-2">
            <button className="w-6 h-6 rounded border border-gray-300" style={{ background: el.color || "#000" }} onClick={() => setShowColorPicker(showColorPicker === el.id ? null : el.id)} />
            <span className="text-[10px] text-muted-foreground font-mono">{el.color || "#000000"}</span>
          </div>
          {showColorPicker === el.id && (
            <div className="mt-2"><HexColorPicker color={el.color || "#000000"} onChange={(c) => updateElement(el.id, { color: c })} /></div>
          )}
        </div>
      </div>
    );
  };

  const renderDataFieldsPanel = () => {
    const selectedFieldKeys = new Set(template.qr_data_fields.map((f) => f.field_key));
    const toggleField = (f: any, checked: boolean) => {
      let fields = [...template.qr_data_fields];
      if (checked) {
        fields.push({ field_key: f.key, label: f.label, source: f.source, required: !!f.required });
      } else {
        fields = fields.filter((x) => x.field_key !== f.key);
      }
      setTemplate((prev) => ({ ...prev, qr_data_fields: fields }));
    };

    return (
      <div className="p-3 space-y-4">
        <p className="text-[11px] text-muted-foreground">Select which fields are encoded inside the QR code. Vendors must fill all required vendor fields.</p>
        <div>
          <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-2">Auto Fields (from PO)</p>
          <div className="space-y-1.5">
            {FIELD_LIBRARY.auto_fields.map((f) => (
              <label key={f.key} className="flex items-center gap-2 cursor-pointer">
                <input type="checkbox" checked={selectedFieldKeys.has(f.key)} onChange={(e) => toggleField(f, e.target.checked)} className="rounded" />
                <span className="text-[11px]">{f.label}</span>
                <span className="text-[9px] text-green-600 bg-green-50 px-1 rounded-full ml-auto">auto</span>
              </label>
            ))}
          </div>
        </div>
        <div>
          <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-2">Vendor Input Fields</p>
          <div className="space-y-1.5">
            {FIELD_LIBRARY.vendor_fields
              .filter((f) => !f.category || f.category.includes(template.product_category))
              .map((f) => (
                <label key={f.key} className="flex items-center gap-2 cursor-pointer">
                  <input type="checkbox" checked={selectedFieldKeys.has(f.key)} onChange={(e) => toggleField(f, e.target.checked)} className="rounded" />
                  <span className="text-[11px]">{f.label}{f.required && <span className="text-red-500 ml-0.5">*</span>}</span>
                  <span className="text-[9px] text-blue-600 bg-blue-50 px-1 rounded-full ml-auto">vendor</span>
                </label>
              ))}
          </div>
        </div>
      </div>
    );
  };

  const renderSettingsPanel = () => (
    <div className="p-3 space-y-4">
      <div>
        <label className="text-[10px] text-muted-foreground block mb-0.5">Sticker Count Rule</label>
        <select value={template.sticker_count_rule} onChange={(e) => setTemplate((p) => ({ ...p, sticker_count_rule: e.target.value }))} className="w-full text-xs border rounded-lg px-2 py-1 outline-none">
          <option value="per_unit">Per Unit</option>
          <option value="per_carton">Per Carton</option>
          <option value="per_batch">Per Batch</option>
          <option value="per_item">Per Item</option>
          <option value="custom">Custom Formula</option>
        </select>
      </div>
      {template.sticker_count_rule === "custom" && (
        <div><label className="text-[10px] text-muted-foreground block mb-0.5">Custom Formula</label><Input value={template.custom_sticker_formula || ""} onChange={(e) => setTemplate((p) => ({ ...p, custom_sticker_formula: e.target.value }))} className="h-7 text-xs" placeholder='e.g. CEIL(quantity / carton_size)' /></div>
      )}
      <div>
        <label className="text-[10px] text-muted-foreground block mb-0.5">Print Format</label>
        <select value={template.print_format} onChange={(e) => setTemplate((p) => ({ ...p, print_format: e.target.value }))} className="w-full text-xs border rounded-lg px-2 py-1 outline-none">
          <option value="A4_sheet">A4 Sheet</option>
          <option value="A5_sheet">A5 Sheet</option>
          <option value="thermal_roll">Thermal Roll</option>
          <option value="custom">Custom</option>
        </select>
      </div>
      <div className="grid grid-cols-2 gap-2">
        <div><label className="text-[10px] text-muted-foreground block mb-0.5">Labels/Row</label><Input type="number" value={template.labels_per_row} min={1} max={10} onChange={(e) => setTemplate((p) => ({ ...p, labels_per_row: parseInt(e.target.value) || 3 }))} className="h-7 text-xs" /></div>
        <div><label className="text-[10px] text-muted-foreground block mb-0.5">Labels/Page</label><Input type="number" value={template.labels_per_page} min={1} max={50} onChange={(e) => setTemplate((p) => ({ ...p, labels_per_page: parseInt(e.target.value) || 12 }))} className="h-7 text-xs" /></div>
      </div>
      <div className="flex items-center justify-between">
        <label className="text-[11px]">GS1 Compliance</label>
        <input type="checkbox" checked={template.gs1_compliant} onChange={(e) => setTemplate((p) => ({ ...p, gs1_compliant: e.target.checked }))} />
      </div>
      {template.gs1_compliant && (
        <div><label className="text-[10px] text-muted-foreground block mb-0.5">GS1 Company Prefix</label><Input value={template.gs1_company_prefix || ""} onChange={(e) => setTemplate((p) => ({ ...p, gs1_company_prefix: e.target.value }))} className="h-7 text-xs" placeholder="e.g. 0890462" /></div>
      )}
      <div>
        <label className="text-[10px] text-muted-foreground block mb-1">Background Color</label>
        <div className="flex items-center gap-2">
          <button className="w-6 h-6 rounded border border-gray-300" style={{ background: template.label_layout.background_color }} onClick={() => setShowColorPicker(showColorPicker === "bg" ? null : "bg")} />
          <span className="text-[10px] text-muted-foreground font-mono">{template.label_layout.background_color}</span>
        </div>
        {showColorPicker === "bg" && (
          <div className="mt-2"><HexColorPicker color={template.label_layout.background_color} onChange={(c) => updateLayout({ background_color: c })} /></div>
        )}
      </div>
      <div className="flex items-center justify-between">
        <label className="text-[11px]">Default for Category</label>
        <input type="checkbox" checked={template.is_default_for_category || false} onChange={(e) => setTemplate((p) => ({ ...p, is_default_for_category: e.target.checked }))} />
      </div>
    </div>
  );

  const handleSave = () => {
    if (!template.template_name) return;
    saveMutation.mutate(template);
  };

  return (
    <div className="flex flex-col h-[calc(100vh-200px)] bg-white overflow-hidden border rounded-lg">
      <div className="flex items-center gap-3 px-4 py-2.5 border-b bg-muted/30 flex-shrink-0">
        <Button variant="ghost" size="sm" onClick={onCancel}><ArrowLeft className="h-3.5 w-3.5 mr-1" />Back</Button>
        <div className="flex items-center gap-2 flex-1 min-w-0">
          <QrCode size={16} className="text-blue-600 flex-shrink-0" />
          <Input value={template.template_name} onChange={(e) => setTemplate((p) => ({ ...p, template_name: e.target.value }))} placeholder="Template name..." className="text-sm font-bold bg-transparent border-0 shadow-none focus-visible:ring-0 flex-1" />
        </div>
        <Select value={template.product_category} onValueChange={(v) => setTemplate((p) => ({ ...p, product_category: v }))}>
          <SelectTrigger className="w-[180px] h-8 text-xs"><SelectValue /></SelectTrigger>
          <SelectContent>{PRODUCT_CATEGORIES.map((c) => (<SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>))}</SelectContent>
        </Select>
        <div className="flex items-center gap-1 border-l pl-3">
          <Input type="number" value={template.label_width_mm} onChange={(e) => setTemplate((p) => ({ ...p, label_width_mm: parseFloat(e.target.value) || 70 }))} className="w-14 h-7 text-xs text-center" min={20} max={200} />
          <span className="text-xs text-muted-foreground">×</span>
          <Input type="number" value={template.label_height_mm} onChange={(e) => setTemplate((p) => ({ ...p, label_height_mm: parseFloat(e.target.value) || 40 }))} className="w-14 h-7 text-xs text-center" min={15} max={150} />
          <span className="text-xs text-muted-foreground">mm</span>
        </div>
        <Button variant={previewMode ? "default" : "outline"} size="sm" onClick={() => setPreviewMode(!previewMode)}><Eye className="h-3.5 w-3.5 mr-1" />{previewMode ? "Edit" : "Preview"}</Button>
        <Button size="sm" onClick={handleSave} disabled={!template.template_name || saveMutation.isPending}><Save className="h-3.5 w-3.5 mr-1" />{saveMutation.isPending ? "Saving..." : "Save"}</Button>
      </div>

      <div className="flex flex-1 overflow-hidden">
        {!previewMode && (
          <div className="w-48 border-r flex-shrink-0 overflow-y-auto bg-muted/10">
            <div className="p-3">
              <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-2">Add Elements</p>
              <div className="space-y-1">
                {Object.entries(ELEMENT_TYPES).map(([key, et]) => (
                  <button key={key} onClick={() => addElement(key)} className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded hover:bg-muted transition-colors text-left">
                    {et.icon}<span>{et.label}</span>
                  </button>
                ))}
              </div>
            </div>
            <div className="border-t p-3">
              <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-2">Quick Add Text</p>
              <div className="space-y-1 max-h-40 overflow-y-auto">
                {[...FIELD_LIBRARY.auto_fields, ...FIELD_LIBRARY.vendor_fields]
                  .filter((f) => !("category" in f) || (f as any).category.includes(template.product_category))
                  .map((f) => (
                    <button key={f.key} onClick={() => addElement("text", f.key)} className="w-full flex items-center gap-1 px-2 py-1 text-[10px] rounded hover:bg-muted transition-colors text-left">
                      <Plus size={10} className="flex-shrink-0" /><span className="truncate">{f.label}</span>
                      <span className={`text-[8px] px-1 rounded-full ml-auto ${f.source === "auto" ? "bg-green-50 text-green-600" : "bg-blue-50 text-blue-600"}`}>{f.source === "auto" ? "auto" : "vendor"}</span>
                    </button>
                  ))}
              </div>
            </div>
            {elements.length > 0 && (
              <div className="border-t p-3">
                <p className="text-[10px] font-bold text-muted-foreground uppercase tracking-wide mb-2">Layers ({elements.length})</p>
                <div className="space-y-0.5">
                  {elements.map((el) => (
                    <button key={el.id} onClick={() => setSelectedElementId(el.id)} className={`w-full flex items-center gap-1.5 px-2 py-1 text-[10px] rounded transition-colors text-left ${el.id === selectedElementId ? "bg-blue-50 text-blue-700" : "hover:bg-muted"}`}>
                      {ELEMENT_TYPES[el.type]?.icon}
                      <span className="truncate flex-1">{el.type === "text" ? (el.field_key || "Text") : el.type === "static_text" ? (el.text || "Static") : ELEMENT_TYPES[el.type]?.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        <div className="flex-1 flex flex-col items-center justify-center bg-gray-50 overflow-auto p-8" onMouseMove={handleMouseMove} onMouseUp={handleMouseUp} onMouseLeave={handleMouseUp}>
          <div
            role="status"
            aria-live="polite"
            aria-atomic="true"
            className="sr-only"
            data-testid="sr-qr-template-designer-announcement"
          >
            {nudgeAnnouncement}
          </div>
          <div
            ref={canvasRef}
            style={{
              width: canvasW,
              height: canvasH,
              background: template.label_layout.background_color,
              border: template.label_layout.border ? `${template.label_layout.border_width}px solid ${template.label_layout.border_color}` : "1px dashed #ddd",
              position: "relative",
              boxShadow: "0 2px 8px rgba(0,0,0,0.1)",
              transform: "scale(2)",
              transformOrigin: "center center",
            }}
            onClick={() => { if (!isDragging) setSelectedElementId(null); }}
          >
            {elements.map(renderCanvasElement)}
          </div>
          {selectedElement && (
            <p
              className="text-xs text-muted-foreground text-center mt-4"
              data-testid="qr-template-keyboard-hint"
            >
              Arrow keys nudge 1mm · Shift+Arrow 5mm · Alt+Arrow resize 1mm · Shift+Alt+Arrow 5mm
            </p>
          )}
        </div>

        {!previewMode && (
          <div className="w-56 border-l flex-shrink-0 overflow-y-auto bg-muted/10">
            <div className="flex border-b">
              {(["canvas", "fields", "settings"] as const).map((tab) => (
                <button key={tab} onClick={() => setActivePanel(tab)} className={`flex-1 py-2 text-[10px] font-medium border-b-2 transition-colors ${activePanel === tab ? "border-primary text-primary" : "border-transparent text-muted-foreground"}`}>
                  {tab === "canvas" ? "Properties" : tab === "fields" ? "QR Data" : "Settings"}
                </button>
              ))}
            </div>
            {activePanel === "canvas" && renderPropertiesPanel()}
            {activePanel === "fields" && renderDataFieldsPanel()}
            {activePanel === "settings" && renderSettingsPanel()}
          </div>
        )}
      </div>
    </div>
  );
}

export default function QrTemplatesTab() {
  const [view, setView] = useState<"list" | "create" | "edit">("list");
  const [editTemplate, setEditTemplate] = useState<TemplateData | null>(null);
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("all");
  const qc = useQueryClient();

  const { data: templates = [], isLoading } = useQuery<any[]>({
    queryKey: ["qr-templates"],
    queryFn: () => authFetch(`${API}/inventory/qr-templates`, { headers: authHeaders() }).then((r) => { if (!r.ok) return []; return r.json(); }).then((d) => Array.isArray(d) ? d : []),
  });

  const deleteMutation = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/inventory/qr-templates/${id}`, { method: "DELETE", headers: authHeaders() }).then((r) => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["qr-templates"] }),
  });

  const setDefaultMutation = useMutation({
    mutationFn: (id: number) => authFetch(`${API}/inventory/qr-templates/${id}/set-default`, { method: "PATCH", headers: authHeaders() }).then((r) => { if (!r.ok) throw new Error("Failed"); return r.json(); }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["qr-templates"] }),
  });

  if (view === "create") {
    return <TemplateDesigner onSave={() => { qc.invalidateQueries({ queryKey: ["qr-templates"] }); setView("list"); }} onCancel={() => setView("list")} />;
  }
  if (view === "edit" && editTemplate) {
    return <TemplateDesigner existingTemplate={editTemplate} onSave={() => { qc.invalidateQueries({ queryKey: ["qr-templates"] }); setView("list"); setEditTemplate(null); }} onCancel={() => { setView("list"); setEditTemplate(null); }} />;
  }

  const filtered = (templates || []).filter((t: any) => {
    if (search && !t.templateName?.toLowerCase().includes(search.toLowerCase())) return false;
    if (categoryFilter !== "all" && t.productCategory !== categoryFilter) return false;
    return true;
  });

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3 flex-1">
          <div className="relative flex-1 max-w-sm">
            <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
            <Input placeholder="Search templates..." value={search} onChange={(e) => setSearch(e.target.value)} className="pl-9" />
          </div>
          <Select value={categoryFilter} onValueChange={setCategoryFilter}>
            <SelectTrigger className="w-[180px]"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="all">All Categories</SelectItem>
              {PRODUCT_CATEGORIES.map((c) => (<SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>))}
            </SelectContent>
          </Select>
          <p className="text-sm text-muted-foreground">{filtered.length} templates</p>
        </div>
        <Button size="sm" onClick={() => setView("create")}><Plus className="h-4 w-4 mr-1" />New Template</Button>
      </div>

      {isLoading ? (
        <div className="text-center py-12 text-muted-foreground">Loading templates...</div>
      ) : filtered.length === 0 ? (
        <div className="text-center py-12">
          <QrCode className="h-12 w-12 mx-auto text-muted-foreground/30 mb-3" />
          <p className="text-muted-foreground">No QR templates yet</p>
          <p className="text-xs text-muted-foreground mt-1">Create a template to define label layouts for vendor QR codes</p>
          <Button size="sm" className="mt-4" onClick={() => setView("create")}><Plus className="h-4 w-4 mr-1" />Create Template</Button>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.map((t: any) => (
            <div key={t.id} className="border rounded-lg p-4 hover:shadow-md transition-shadow">
              <div className="flex items-start justify-between mb-2">
                <div>
                  <h4 className="text-sm font-semibold flex items-center gap-1.5">
                    {t.templateName}
                    {t.isDefaultForCategory && <Star className="h-3.5 w-3.5 text-amber-500 fill-amber-500" />}
                  </h4>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 capitalize">{(t.productCategory || "").replace(/_/g, " ")}</span>
                </div>
                <div className="flex gap-1">
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0" onClick={() => { setEditTemplate(t); setView("edit"); }}><Eye className="h-3.5 w-3.5" /></Button>
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-red-600 hover:text-red-700" onClick={() => { if (confirm("Delete this template?")) deleteMutation.mutate(t.id); }}><Trash2 className="h-3.5 w-3.5" /></Button>
                </div>
              </div>
              <div className="flex items-center gap-3 text-[10px] text-muted-foreground mt-3">
                <span>{t.labelWidthMm || 70}×{t.labelHeightMm || 40}mm</span>
                <span>{t.printFormat?.replace(/_/g, " ") || "A4"}</span>
                <span>{t.stickerCountRule?.replace(/_/g, " ") || "per batch"}</span>
              </div>
              <div className="flex items-center gap-2 mt-3">
                <Button variant="outline" size="sm" className="h-6 text-[10px]" onClick={() => { setEditTemplate(t); setView("edit"); }}>Edit</Button>
                {!t.isDefaultForCategory && (
                  <Button variant="outline" size="sm" className="h-6 text-[10px]" onClick={() => setDefaultMutation.mutate(t.id)}>Set Default</Button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
