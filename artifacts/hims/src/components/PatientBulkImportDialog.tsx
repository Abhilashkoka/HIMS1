import { useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { getListPatientsQueryKey } from "@workspace/api-client-react";
import { validateAadhaar, validateAbhaId } from "@workspace/shared";
import { Upload, FileText, AlertCircle, CheckCircle2, XCircle, X } from "lucide-react";

import { authFetch } from "@/lib/authFetch";
import { useToast } from "@/hooks/use-toast";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";

const API = import.meta.env.VITE_API_URL || "/api";

const IGNORE = "__ignore__";
const MAX_ROWS = 500;
const PREVIEW_ROWS = 25;

type PatientFieldKey =
  | "firstName"
  | "lastName"
  | "dateOfBirth"
  | "gender"
  | "phone"
  | "email"
  | "address"
  | "bloodGroup"
  | "aadhaarNumber"
  | "abhaId"
  | "emergencyContact"
  | "emergencyPhone"
  | "allergies"
  | "medicalHistory"
  | "insuranceProvider"
  | "insuranceId"
  | "registeredAt";

interface FieldDef {
  key: PatientFieldKey;
  label: string;
  required?: boolean;
  // header substrings (normalized) used to auto-map a CSV column
  synonyms: string[];
}

const PATIENT_FIELDS: FieldDef[] = [
  { key: "firstName", label: "First name", required: true, synonyms: ["firstname", "first", "fname", "givenname"] },
  { key: "lastName", label: "Last name", required: true, synonyms: ["lastname", "last", "lname", "surname", "familyname"] },
  { key: "dateOfBirth", label: "Date of birth", required: true, synonyms: ["dateofbirth", "dob", "birthdate", "birthday"] },
  { key: "gender", label: "Gender", required: true, synonyms: ["gender", "sex"] },
  { key: "phone", label: "Phone", required: true, synonyms: ["phone", "mobile", "contact", "phonenumber", "cell"] },
  { key: "email", label: "Email", synonyms: ["email", "emailaddress", "mail"] },
  { key: "address", label: "Address", synonyms: ["address", "addr"] },
  { key: "bloodGroup", label: "Blood group", synonyms: ["bloodgroup", "blood", "bloodtype"] },
  { key: "aadhaarNumber", label: "Aadhaar number", synonyms: ["aadhaar", "aadhar", "aadhaarnumber", "uid"] },
  { key: "abhaId", label: "ABHA ID", synonyms: ["abha", "abhaid", "healthid"] },
  { key: "emergencyContact", label: "Emergency contact", synonyms: ["emergencycontact", "emergencyname", "kin", "nextofkin"] },
  { key: "emergencyPhone", label: "Emergency phone", synonyms: ["emergencyphone", "emergencymobile", "emergencycontactnumber"] },
  { key: "allergies", label: "Allergies", synonyms: ["allergies", "allergy"] },
  { key: "medicalHistory", label: "Medical history", synonyms: ["medicalhistory", "history", "pasthistory"] },
  { key: "insuranceProvider", label: "Insurance provider", synonyms: ["insuranceprovider", "insurer", "insurance"] },
  { key: "insuranceId", label: "Insurance ID", synonyms: ["insuranceid", "policynumber", "policyid", "policy"] },
  { key: "registeredAt", label: "Registered on", synonyms: ["registeredon", "registeredat", "registrationdate", "registered", "enrolldate", "dateregistered", "createdon"] },
];

const REQUIRED_KEYS = PATIENT_FIELDS.filter((f) => f.required).map((f) => f.key);

function normalizeHeader(h: string): string {
  return h.toLowerCase().replace(/[^a-z0-9]/g, "");
}

// Minimal RFC-4180-ish CSV parser that handles quoted fields, escaped
// quotes ("") and both \n and \r\n line endings.
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let cur: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 2;
          continue;
        }
        inQuotes = false;
        i++;
        continue;
      }
      field += c;
      i++;
      continue;
    }
    if (c === '"') {
      inQuotes = true;
      i++;
      continue;
    }
    if (c === ",") {
      cur.push(field);
      field = "";
      i++;
      continue;
    }
    if (c === "\r") {
      i++;
      continue;
    }
    if (c === "\n") {
      cur.push(field);
      rows.push(cur);
      cur = [];
      field = "";
      i++;
      continue;
    }
    field += c;
    i++;
  }
  if (field.length > 0 || cur.length > 0) {
    cur.push(field);
    rows.push(cur);
  }
  // Drop fully-empty rows (trailing newline / blank lines).
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function normalizeGender(v: string): "male" | "female" | "other" | null {
  const s = v.trim().toLowerCase();
  if (["m", "male", "man"].includes(s)) return "male";
  if (["f", "female", "woman"].includes(s)) return "female";
  if (["o", "other", "others"].includes(s)) return "other";
  return null;
}

function isValidDate(v: string): boolean {
  const d = new Date(v);
  return !Number.isNaN(d.getTime());
}

interface RowResult {
  ok: boolean;
  error?: string;
}

export function PatientBulkImportDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [fileName, setFileName] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [mapping, setMapping] = useState<Record<PatientFieldKey, string>>(
    {} as Record<PatientFieldKey, string>,
  );
  const [dragActive, setDragActive] = useState(false);
  const [parseError, setParseError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  // Server result per original row index (only set after an import attempt).
  const [serverResults, setServerResults] = useState<Record<number, RowResult>>({});
  const [summary, setSummary] = useState<{ created: number; failed: number; total: number } | null>(
    null,
  );

  const reset = () => {
    setFileName(null);
    setHeaders([]);
    setRows([]);
    setMapping({} as Record<PatientFieldKey, string>);
    setParseError(null);
    setImporting(false);
    setServerResults({});
    setSummary(null);
  };

  const handleClose = (next: boolean) => {
    if (!next) reset();
    onOpenChange(next);
  };

  // Mapping stores the column *index* (as a string) rather than the header
  // name so files with duplicate header labels map unambiguously.
  const autoMap = (hdrs: string[]): Record<PatientFieldKey, string> => {
    const result = {} as Record<PatientFieldKey, string>;
    const used = new Set<number>();
    for (const field of PATIENT_FIELDS) {
      let matchIdx = -1;
      for (let i = 0; i < hdrs.length; i++) {
        if (used.has(i)) continue;
        const nh = normalizeHeader(hdrs[i]);
        if (field.synonyms.some((s) => nh === s || nh.includes(s))) {
          matchIdx = i;
          break;
        }
      }
      if (matchIdx >= 0) {
        result[field.key] = String(matchIdx);
        used.add(matchIdx);
      } else {
        result[field.key] = IGNORE;
      }
    }
    return result;
  };

  const loadFile = (file: File) => {
    setParseError(null);
    setServerResults({});
    setSummary(null);
    const reader = new FileReader();
    reader.onload = () => {
      // Strip a leading UTF-8 BOM so the first header maps cleanly.
      const text = String(reader.result ?? "").replace(/^\uFEFF/, "");
      const parsed = parseCsv(text);
      if (parsed.length < 2) {
        setParseError("The CSV needs a header row and at least one data row.");
        setHeaders([]);
        setRows([]);
        return;
      }
      const [hdr, ...dataRows] = parsed;
      setFileName(file.name);
      setHeaders(hdr);
      setRows(dataRows);
      setMapping(autoMap(hdr));
    };
    reader.onerror = () => setParseError("Could not read the file.");
    reader.readAsText(file);
  };

  const handleFiles = (files: FileList | null) => {
    const file = files?.[0];
    if (!file) return;
    if (!/\.csv$/i.test(file.name) && file.type !== "text/csv") {
      setParseError("Please choose a .csv file.");
      return;
    }
    loadFile(file);
  };

  const colIndex = (key: PatientFieldKey): number => {
    const col = mapping[key];
    if (!col || col === IGNORE) return -1;
    const idx = Number(col);
    return Number.isInteger(idx) && idx >= 0 && idx < headers.length ? idx : -1;
  };

  const cellValue = (row: string[], key: PatientFieldKey): string => {
    const idx = colIndex(key);
    if (idx < 0) return "";
    return (row[idx] ?? "").trim();
  };

  // Per-row client-side validation. Returns a list of human-readable issues.
  const validateRow = (row: string[]): string[] => {
    const issues: string[] = [];
    for (const key of REQUIRED_KEYS) {
      if (colIndex(key) < 0) continue; // unmapped required => column-level error handled separately
      if (!cellValue(row, key)) {
        const label = PATIENT_FIELDS.find((f) => f.key === key)?.label ?? key;
        issues.push(`${label} is required`);
      }
    }
    const dob = cellValue(row, "dateOfBirth");
    if (dob && !isValidDate(dob)) issues.push("Date of birth is not a valid date");

    const genderRaw = cellValue(row, "gender");
    if (genderRaw && normalizeGender(genderRaw) === null) {
      issues.push(`Gender "${genderRaw}" is not male/female/other`);
    }

    const reg = cellValue(row, "registeredAt");
    if (reg) {
      if (!isValidDate(reg)) {
        issues.push("Registered-on date is not valid");
      } else if (new Date(reg).getTime() > Date.now() + 60_000) {
        issues.push("Registered-on date is in the future");
      }
    }

    const aadhaar = cellValue(row, "aadhaarNumber");
    if (aadhaar) {
      const v = validateAadhaar(aadhaar.replace(/\s/g, ""));
      if (!v.valid) issues.push(v.error || "Invalid Aadhaar number");
    }
    const abha = cellValue(row, "abhaId");
    if (abha) {
      const v = validateAbhaId(abha);
      if (!v.valid) issues.push(v.error || "Invalid ABHA ID");
    }
    return issues;
  };

  // Missing required column mappings block the whole import.
  const missingRequiredColumns = useMemo(
    () =>
      headers.length === 0
        ? []
        : REQUIRED_KEYS.filter((key) => colIndex(key) < 0).map(
            (key) => PATIENT_FIELDS.find((f) => f.key === key)?.label ?? key,
          ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [headers, mapping],
  );

  const rowIssues = useMemo(
    () => rows.map((r) => validateRow(r)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, mapping, headers],
  );

  const validRowIndices = useMemo(
    () =>
      missingRequiredColumns.length > 0
        ? []
        : rows.map((_, i) => i).filter((i) => rowIssues[i].length === 0),
    [rows, rowIssues, missingRequiredColumns],
  );

  const errorRowCount = rows.length - validRowIndices.length;

  const buildPayloadRow = (row: string[]): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    for (const field of PATIENT_FIELDS) {
      const val = cellValue(row, field.key);
      if (!val) continue;
      if (field.key === "gender") {
        out.gender = normalizeGender(val) ?? val;
      } else if (field.key === "aadhaarNumber") {
        out.aadhaarNumber = val.replace(/\s/g, "");
      } else {
        out[field.key] = val;
      }
    }
    return out;
  };

  const handleImport = async () => {
    if (validRowIndices.length === 0) return;
    if (validRowIndices.length > MAX_ROWS) {
      toast({
        title: "Too many rows",
        description: `You can import up to ${MAX_ROWS} patients at a time. Please split the file.`,
        variant: "destructive",
      });
      return;
    }
    setImporting(true);
    setSummary(null);
    setServerResults({});

    // Track which original row index each payload entry came from so we can
    // map per-row server results back onto the preview table.
    const sentOriginalIndices = validRowIndices;
    const patients = sentOriginalIndices.map((i) => buildPayloadRow(rows[i]));

    try {
      const res = await authFetch(`${API}/patients/bulk-import`, {
        method: "POST",
        body: JSON.stringify({ patients }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok && res.status !== 207) {
        throw new Error(body?.error || `Import failed (${res.status})`);
      }

      const mapped: Record<number, RowResult> = {};
      if (Array.isArray(body.results)) {
        for (const r of body.results as Array<{ index: number; ok: boolean; error?: string }>) {
          const originalIndex = sentOriginalIndices[r.index];
          if (originalIndex !== undefined) {
            mapped[originalIndex] = { ok: r.ok, error: r.error };
          }
        }
      }
      setServerResults(mapped);
      setSummary({
        created: body.created ?? 0,
        failed: body.failed ?? 0,
        total: body.total ?? patients.length,
      });

      if ((body.created ?? 0) > 0) {
        queryClient.invalidateQueries({ queryKey: getListPatientsQueryKey() });
      }

      toast({
        title: "Import complete",
        description: `${body.created ?? 0} created, ${body.failed ?? 0} failed.`,
        variant: (body.failed ?? 0) > 0 ? "destructive" : undefined,
      });
    } catch (err) {
      toast({
        title: "Import failed",
        description: String(err instanceof Error ? err.message : err),
        variant: "destructive",
      });
    } finally {
      setImporting(false);
    }
  };

  const hasFile = headers.length > 0 && rows.length > 0;
  const importDone = summary !== null;

  return (
    <Dialog open={open} onOpenChange={handleClose}>
      <DialogContent className="max-w-4xl max-h-[90vh] flex flex-col">
        <DialogHeader>
          <DialogTitle>Bulk import patients</DialogTitle>
          <DialogDescription>
            Upload a CSV exported from another system, map the columns to patient
            fields, review any errors, then import.
          </DialogDescription>
        </DialogHeader>

        {!hasFile ? (
          <div className="space-y-3">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setDragActive(true);
              }}
              onDragLeave={() => setDragActive(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragActive(false);
                handleFiles(e.dataTransfer.files);
              }}
              data-testid="bulk-import-dropzone"
              className={`flex w-full flex-col items-center justify-center gap-2 rounded-md border-2 border-dashed p-10 text-center transition-colors ${
                dragActive ? "border-primary bg-primary/5" : "border-muted-foreground/30"
              }`}
            >
              <Upload className="h-8 w-8 text-muted-foreground" />
              <div className="text-sm font-medium">
                Drag a CSV here, or click to choose a file
              </div>
              <div className="text-xs text-muted-foreground">
                First row must be column headers. Up to {MAX_ROWS} patients per import.
              </div>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,text/csv"
              className="hidden"
              data-testid="bulk-import-file-input"
              onChange={(e) => handleFiles(e.target.files)}
            />
            {parseError && (
              <div className="flex items-center gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="h-4 w-4 shrink-0" />
                {parseError}
              </div>
            )}
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm">
                <FileText className="h-4 w-4 text-muted-foreground" />
                <span className="font-medium">{fileName}</span>
                <span className="text-muted-foreground">· {rows.length} rows</span>
              </div>
              {!importDone && (
                <Button variant="ghost" size="sm" onClick={reset} data-testid="bulk-import-clear">
                  <X className="mr-1 h-3 w-3" /> Choose another file
                </Button>
              )}
            </div>

            {!importDone && (
              <div className="space-y-2">
                <div className="text-sm font-medium">Map columns</div>
                <div className="grid grid-cols-2 gap-x-4 gap-y-2 md:grid-cols-3">
                  {PATIENT_FIELDS.map((field) => (
                    <div key={field.key} className="space-y-1">
                      <label className="text-xs text-muted-foreground">
                        {field.label}
                        {field.required && <span className="text-destructive"> *</span>}
                      </label>
                      <Select
                        value={mapping[field.key] ?? IGNORE}
                        onValueChange={(v) =>
                          setMapping((m) => ({ ...m, [field.key]: v }))
                        }
                      >
                        <SelectTrigger
                          className="h-8 text-xs"
                          data-testid={`bulk-map-${field.key}`}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectItem value={IGNORE}>— ignore —</SelectItem>
                          {headers.map((h, i) => (
                            <SelectItem key={`${h}-${i}`} value={String(i)}>
                              {h || `Column ${i + 1}`}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {missingRequiredColumns.length > 0 && (
              <div className="flex items-start gap-2 rounded-md bg-destructive/10 p-3 text-sm text-destructive">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Map a column for every required field before importing:{" "}
                  {missingRequiredColumns.join(", ")}.
                </span>
              </div>
            )}

            {missingRequiredColumns.length === 0 && !importDone && (
              <div className="flex flex-wrap items-center gap-3 text-sm">
                <span className="flex items-center gap-1 text-success">
                  <CheckCircle2 className="h-4 w-4" />
                  {validRowIndices.length} ready
                </span>
                {errorRowCount > 0 && (
                  <span className="flex items-center gap-1 text-destructive">
                    <XCircle className="h-4 w-4" />
                    {errorRowCount} with errors (will be skipped)
                  </span>
                )}
              </div>
            )}

            {importDone && summary && (
              <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 p-3 text-sm">
                <span className="flex items-center gap-1 text-success">
                  <CheckCircle2 className="h-4 w-4" /> {summary.created} created
                </span>
                <span className="flex items-center gap-1 text-destructive">
                  <XCircle className="h-4 w-4" /> {summary.failed} failed
                </span>
                <span className="text-muted-foreground">of {summary.total} submitted</span>
              </div>
            )}

            <div className="min-h-0 flex-1">
              <div className="mb-1 text-xs text-muted-foreground">
                Preview {Math.min(rows.length, PREVIEW_ROWS)} of {rows.length} rows
              </div>
              <ScrollArea className="h-[280px] rounded-md border">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead className="w-10">#</TableHead>
                      <TableHead>First</TableHead>
                      <TableHead>Last</TableHead>
                      <TableHead>DOB</TableHead>
                      <TableHead>Gender</TableHead>
                      <TableHead>Phone</TableHead>
                      <TableHead>Registered on</TableHead>
                      <TableHead>Status</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rows.slice(0, PREVIEW_ROWS).map((row, i) => {
                      const issues = rowIssues[i];
                      const server = serverResults[i];
                      const blocked = missingRequiredColumns.length > 0;
                      return (
                        <TableRow key={i} data-testid={`bulk-row-${i}`}>
                          <TableCell className="text-xs text-muted-foreground">{i + 1}</TableCell>
                          <TableCell className="text-xs">{cellValue(row, "firstName")}</TableCell>
                          <TableCell className="text-xs">{cellValue(row, "lastName")}</TableCell>
                          <TableCell className="text-xs">{cellValue(row, "dateOfBirth")}</TableCell>
                          <TableCell className="text-xs">{cellValue(row, "gender")}</TableCell>
                          <TableCell className="text-xs">{cellValue(row, "phone")}</TableCell>
                          <TableCell className="text-xs">{cellValue(row, "registeredAt")}</TableCell>
                          <TableCell className="text-xs">
                            {server ? (
                              server.ok ? (
                                <Badge className="bg-success hover:bg-success/90">Imported</Badge>
                              ) : (
                                <span className="text-destructive" title={server.error}>
                                  Failed: {server.error}
                                </span>
                              )
                            ) : blocked ? (
                              <span className="text-muted-foreground">—</span>
                            ) : issues.length > 0 ? (
                              <span className="text-destructive" title={issues.join("; ")}>
                                {issues.join("; ")}
                              </span>
                            ) : (
                              <Badge variant="secondary">Ready</Badge>
                            )}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </ScrollArea>
            </div>
          </div>
        )}

        <DialogFooter>
          {importDone ? (
            <Button onClick={() => handleClose(false)} data-testid="bulk-import-done">
              Done
            </Button>
          ) : (
            <>
              <Button variant="outline" onClick={() => handleClose(false)}>
                Cancel
              </Button>
              <Button
                onClick={handleImport}
                disabled={
                  !hasFile ||
                  importing ||
                  missingRequiredColumns.length > 0 ||
                  validRowIndices.length === 0
                }
                data-testid="bulk-import-submit"
              >
                {importing
                  ? "Importing..."
                  : `Import ${validRowIndices.length} patient${validRowIndices.length === 1 ? "" : "s"}`}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
