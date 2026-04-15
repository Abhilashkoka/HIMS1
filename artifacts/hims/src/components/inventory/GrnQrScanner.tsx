import { useState, useRef, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  QrCode, Camera, CameraOff, CheckCircle, XCircle, AlertTriangle,
  Clock, Copy, X, ScanLine, History,
} from "lucide-react";

interface ScannedItem {
  qr_uid: string;
  po_number?: string;
  item_name?: string;
  item_code?: string;
  sku_code?: string;
  batch_number?: string;
  expiry_date?: string;
  dispatch_qty?: number;
  quantity?: number;
  vendor_name?: string;
  serial_number?: string;
  [key: string]: any;
}

interface ScanLogEntry {
  id: string;
  timestamp: Date;
  qrData: string;
  parsedData: ScannedItem | null;
  result: "valid" | "duplicate" | "po_mismatch" | "expired" | "quantity_exceed" | "parse_error";
  message: string;
}

interface GrnQrScannerProps {
  onItemScanned: (item: ScannedItem) => void;
  existingItems: Array<{ itemCode?: string; batchNo?: string; itemId?: number }>;
  poNumber?: string;
  vendorId?: string;
}

const RESULT_CONFIG: Record<string, { icon: React.ReactNode; color: string; bgColor: string; label: string }> = {
  valid: { icon: <CheckCircle className="h-5 w-5" />, color: "text-green-600", bgColor: "bg-green-50 border-green-200", label: "Valid" },
  duplicate: { icon: <Copy className="h-5 w-5" />, color: "text-amber-600", bgColor: "bg-amber-50 border-amber-200", label: "Duplicate" },
  po_mismatch: { icon: <XCircle className="h-5 w-5" />, color: "text-red-600", bgColor: "bg-red-50 border-red-200", label: "PO Mismatch" },
  expired: { icon: <Clock className="h-5 w-5" />, color: "text-red-600", bgColor: "bg-red-50 border-red-200", label: "Expired" },
  quantity_exceed: { icon: <AlertTriangle className="h-5 w-5" />, color: "text-orange-600", bgColor: "bg-orange-50 border-orange-200", label: "Qty Exceeded" },
  parse_error: { icon: <XCircle className="h-5 w-5" />, color: "text-gray-600", bgColor: "bg-gray-50 border-gray-200", label: "Invalid QR" },
};

export default function GrnQrScanner({ onItemScanned, existingItems, poNumber, vendorId }: GrnQrScannerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [isScanning, setIsScanning] = useState(false);
  const [scanLog, setScanLog] = useState<ScanLogEntry[]>([]);
  const [lastScan, setLastScan] = useState<ScanLogEntry | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const codeReaderRef = useRef<any>(null);
  const scannedUidsRef = useRef<Set<string>>(new Set());

  const stopCamera = useCallback(() => {
    if (codeReaderRef.current) {
      try { codeReaderRef.current.reset(); } catch {}
      codeReaderRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setIsScanning(false);
  }, []);

  const validateScan = useCallback(
    (data: ScannedItem): { result: ScanLogEntry["result"]; message: string } => {
      if (!data.qr_uid && !data.item_code && !data.sku_code) {
        return { result: "parse_error", message: "QR code does not contain valid item data" };
      }

      const uid = data.qr_uid || `${data.item_code}_${data.batch_number}`;
      if (scannedUidsRef.current.has(uid)) {
        return { result: "duplicate", message: `Item ${uid} has already been scanned` };
      }

      if (poNumber && data.po_number && data.po_number !== poNumber) {
        return { result: "po_mismatch", message: `QR is for PO ${data.po_number}, expected ${poNumber}` };
      }

      if (data.expiry_date) {
        const expiry = new Date(data.expiry_date);
        if (expiry < new Date()) {
          return { result: "expired", message: `Item expired on ${data.expiry_date}` };
        }
      }

      const existingMatch = existingItems.find(
        (e) => e.itemCode === data.item_code || e.itemCode === data.sku_code
      );
      if (existingMatch && existingMatch.batchNo === data.batch_number) {
        return { result: "duplicate", message: `Item ${data.item_code} batch ${data.batch_number} already in GRN` };
      }

      return { result: "valid", message: "Item validated successfully" };
    },
    [existingItems, poNumber]
  );

  const processScan = useCallback(
    (rawData: string) => {
      let parsedData: ScannedItem | null = null;
      try {
        parsedData = JSON.parse(rawData);
      } catch {
        const parts = rawData.split("|");
        if (parts.length >= 3) {
          parsedData = {
            qr_uid: parts[0] || "",
            item_code: parts[1] || "",
            item_name: parts[2] || "",
            batch_number: parts[3] || "",
            expiry_date: parts[4] || "",
            dispatch_qty: parseInt(parts[5]) || 1,
          };
        }
      }

      const validation = parsedData ? validateScan(parsedData) : { result: "parse_error" as const, message: "Could not parse QR code data" };

      const logEntry: ScanLogEntry = {
        id: `scan_${Date.now()}`,
        timestamp: new Date(),
        qrData: rawData,
        parsedData,
        result: validation.result,
        message: validation.message,
      };

      setScanLog((prev) => [logEntry, ...prev]);
      setLastScan(logEntry);

      if (validation.result === "valid" && parsedData) {
        const uid = parsedData.qr_uid || `${parsedData.item_code}_${parsedData.batch_number}`;
        scannedUidsRef.current.add(uid);
        onItemScanned(parsedData);
      }
    },
    [validateScan, onItemScanned]
  );

  const startCamera = useCallback(async () => {
    setCameraError(null);
    try {
      const { BrowserMultiFormatReader } = await import("@zxing/library");
      const codeReader = new BrowserMultiFormatReader();
      codeReaderRef.current = codeReader;

      const devices = await codeReader.listVideoInputDevices();
      if (devices.length === 0) {
        setCameraError("No camera found on this device");
        return;
      }

      const backCamera = devices.find((d) => d.label.toLowerCase().includes("back") || d.label.toLowerCase().includes("rear")) || devices[0];

      await codeReader.decodeFromVideoDevice(
        backCamera.deviceId,
        videoRef.current!,
        (result, err) => {
          if (result) {
            const text = result.getText();
            processScan(text);
          }
        }
      );
      setIsScanning(true);
    } catch (err: any) {
      if (err.name === "NotAllowedError") {
        setCameraError("Camera permission denied. Please allow camera access.");
      } else if (err.name === "NotFoundError") {
        setCameraError("No camera found on this device.");
      } else {
        setCameraError(`Camera error: ${err.message}`);
      }
    }
  }, [processScan]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  useEffect(() => {
    if (isOpen && !isScanning) {
      const timer = setTimeout(() => startCamera(), 300);
      return () => clearTimeout(timer);
    }
    if (!isOpen) {
      stopCamera();
    }
    return undefined;
  }, [isOpen]);

  const validScans = scanLog.filter((s) => s.result === "valid").length;
  const totalScans = scanLog.length;

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setIsOpen(true)} className="gap-1.5">
        <QrCode className="h-3.5 w-3.5" />QR Scanner
      </Button>

      <Dialog open={isOpen} onOpenChange={(open) => { if (!open) stopCamera(); setIsOpen(open); }}>
        <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <QrCode className="h-5 w-5 text-blue-600" />
              GRN QR Scanner
              {totalScans > 0 && (
                <span className="text-xs font-normal text-muted-foreground ml-2">{validScans}/{totalScans} valid scans</span>
              )}
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-4">
            <div className="relative bg-black rounded-lg overflow-hidden" style={{ aspectRatio: "4/3" }}>
              <video ref={videoRef} className="w-full h-full object-cover" autoPlay playsInline muted />
              {!isScanning && !cameraError && (
                <div className="absolute inset-0 flex items-center justify-center bg-gray-900/80">
                  <div className="text-center text-white">
                    <Camera className="h-12 w-12 mx-auto mb-2 opacity-50" />
                    <p className="text-sm">Starting camera...</p>
                  </div>
                </div>
              )}
              {cameraError && (
                <div className="absolute inset-0 flex items-center justify-center bg-gray-900/80">
                  <div className="text-center text-white px-6">
                    <CameraOff className="h-12 w-12 mx-auto mb-2 text-red-400" />
                    <p className="text-sm text-red-300">{cameraError}</p>
                    <Button variant="outline" size="sm" onClick={startCamera} className="mt-3">Retry</Button>
                  </div>
                </div>
              )}
              {isScanning && (
                <div className="absolute inset-0 pointer-events-none">
                  <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-48 h-48 border-2 border-blue-400 rounded-lg">
                    <div className="absolute top-0 left-0 w-6 h-6 border-t-3 border-l-3 border-blue-400 rounded-tl-lg" />
                    <div className="absolute top-0 right-0 w-6 h-6 border-t-3 border-r-3 border-blue-400 rounded-tr-lg" />
                    <div className="absolute bottom-0 left-0 w-6 h-6 border-b-3 border-l-3 border-blue-400 rounded-bl-lg" />
                    <div className="absolute bottom-0 right-0 w-6 h-6 border-b-3 border-r-3 border-blue-400 rounded-br-lg" />
                    <div className="absolute top-0 left-0 right-0 h-0.5 bg-blue-400 animate-pulse" style={{ animation: "scanline 2s ease-in-out infinite" }} />
                  </div>
                </div>
              )}
            </div>

            <div className="flex items-center gap-2">
              {isScanning ? (
                <Button variant="outline" size="sm" onClick={stopCamera}><CameraOff className="h-3.5 w-3.5 mr-1" />Stop</Button>
              ) : (
                <Button variant="outline" size="sm" onClick={startCamera}><Camera className="h-3.5 w-3.5 mr-1" />Start</Button>
              )}
              <Button variant="ghost" size="sm" onClick={() => setShowHistory(!showHistory)}>
                <History className="h-3.5 w-3.5 mr-1" />Scan History ({scanLog.length})
              </Button>
              {scanLog.length > 0 && (
                <Button variant="ghost" size="sm" className="ml-auto text-muted-foreground" onClick={() => { setScanLog([]); scannedUidsRef.current.clear(); setLastScan(null); }}>
                  Clear All
                </Button>
              )}
            </div>

            {lastScan && (
              <div className={`border rounded-lg p-3 ${RESULT_CONFIG[lastScan.result]?.bgColor || "bg-gray-50 border-gray-200"}`}>
                <div className="flex items-start gap-2">
                  <div className={RESULT_CONFIG[lastScan.result]?.color || "text-gray-600"}>
                    {RESULT_CONFIG[lastScan.result]?.icon}
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2">
                      <span className={`text-sm font-semibold ${RESULT_CONFIG[lastScan.result]?.color}`}>
                        {RESULT_CONFIG[lastScan.result]?.label}
                      </span>
                    </div>
                    <p className="text-xs mt-0.5">{lastScan.message}</p>
                    {lastScan.parsedData && lastScan.result === "valid" && (
                      <div className="grid grid-cols-2 gap-x-4 gap-y-1 mt-2 text-xs">
                        {lastScan.parsedData.item_name && <div><span className="text-muted-foreground">Item:</span> {lastScan.parsedData.item_name}</div>}
                        {lastScan.parsedData.item_code && <div><span className="text-muted-foreground">Code:</span> {lastScan.parsedData.item_code}</div>}
                        {lastScan.parsedData.batch_number && <div><span className="text-muted-foreground">Batch:</span> {lastScan.parsedData.batch_number}</div>}
                        {lastScan.parsedData.expiry_date && <div><span className="text-muted-foreground">Expiry:</span> {lastScan.parsedData.expiry_date}</div>}
                        {lastScan.parsedData.dispatch_qty && <div><span className="text-muted-foreground">Qty:</span> {lastScan.parsedData.dispatch_qty}</div>}
                        {lastScan.parsedData.serial_number && <div><span className="text-muted-foreground">Serial:</span> {lastScan.parsedData.serial_number}</div>}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            )}

            {showHistory && scanLog.length > 0 && (
              <div className="border rounded-lg overflow-hidden max-h-60 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-muted/50 text-left text-muted-foreground border-b sticky top-0">
                      <th className="p-2">Time</th>
                      <th className="p-2">Result</th>
                      <th className="p-2">Item</th>
                      <th className="p-2">Batch</th>
                      <th className="p-2">Details</th>
                    </tr>
                  </thead>
                  <tbody>
                    {scanLog.map((entry) => (
                      <tr key={entry.id} className="border-b last:border-0 hover:bg-muted/20">
                        <td className="p-2 text-muted-foreground whitespace-nowrap">
                          {entry.timestamp.toLocaleTimeString()}
                        </td>
                        <td className="p-2">
                          <span className={`inline-flex items-center gap-1 ${RESULT_CONFIG[entry.result]?.color}`}>
                            {RESULT_CONFIG[entry.result]?.label}
                          </span>
                        </td>
                        <td className="p-2">{entry.parsedData?.item_name || entry.parsedData?.item_code || "-"}</td>
                        <td className="p-2">{entry.parsedData?.batch_number || "-"}</td>
                        <td className="p-2 text-muted-foreground max-w-[200px] truncate">{entry.message}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
