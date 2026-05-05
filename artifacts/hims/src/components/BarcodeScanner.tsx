import { useState, useRef, useEffect, useCallback } from "react";
import type { Html5Qrcode as Html5QrcodeType } from "html5-qrcode";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { ScanLine, Camera, X, Loader2 } from "lucide-react";

interface BarcodeScannerProps {
  onScan: (code: string) => void;
  buttonVariant?: "default" | "outline" | "ghost";
  buttonSize?: "default" | "sm" | "icon";
  buttonClassName?: string;
  label?: string;
  showLabel?: boolean;
}

export function BarcodeScanner({
  onScan,
  buttonVariant = "outline",
  buttonSize = "sm",
  buttonClassName = "",
  label = "Scan",
  showLabel = true,
}: BarcodeScannerProps) {
  const [open, setOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState("");
  const [lastScanned, setLastScanned] = useState("");
  const scannerRef = useRef<Html5QrcodeType | null>(null);
  const containerId = useRef(`scanner-${Math.random().toString(36).slice(2)}`);

  const stopScanner = useCallback(async () => {
    if (scannerRef.current) {
      try {
        const state = scannerRef.current.getState();
        if (state === 2) {
          await scannerRef.current.stop();
        }
      } catch {}
      try {
        scannerRef.current.clear();
      } catch {}
      scannerRef.current = null;
    }
    setScanning(false);
  }, []);

  const startScanner = useCallback(async () => {
    setError("");
    setLastScanned("");
    setScanning(true);

    await new Promise(r => setTimeout(r, 300));

    const el = document.getElementById(containerId.current);
    if (!el) {
      setError("Scanner container not found");
      setScanning(false);
      return;
    }

    try {
      const { Html5Qrcode } = await import("html5-qrcode");
      const scanner = new Html5Qrcode(containerId.current);
      scannerRef.current = scanner;

      await scanner.start(
        { facingMode: "environment" },
        {
          fps: 10,
          qrbox: { width: 280, height: 180 },
          aspectRatio: 1.5,
        },
        (decodedText) => {
          setLastScanned(decodedText);
          onScan(decodedText);
          stopScanner();
          setOpen(false);
        },
        () => {}
      );
    } catch (err: any) {
      setScanning(false);
      if (err?.toString?.().includes("NotAllowedError") || err?.toString?.().includes("Permission")) {
        setError("Camera access denied. Please allow camera permissions in your browser settings and try again.");
      } else if (err?.toString?.().includes("NotFoundError")) {
        setError("No camera found on this device.");
      } else {
        setError(err?.message || "Could not start camera. Make sure you are using HTTPS and have a camera available.");
      }
    }
  }, [onScan, stopScanner]);

  useEffect(() => {
    if (open) {
      startScanner();
    }
    return () => {
      stopScanner();
    };
  }, [open, startScanner, stopScanner]);

  const handleClose = () => {
    stopScanner();
    setOpen(false);
  };

  return (
    <>
      <Button
        type="button"
        variant={buttonVariant}
        size={buttonSize}
        className={buttonClassName}
        onClick={() => setOpen(true)}
        title="Scan barcode or QR code"
      >
        <ScanLine className="h-4 w-4" />
        {showLabel && <span className="ml-1.5">{label}</span>}
      </Button>

      <Dialog open={open} onOpenChange={v => { if (!v) handleClose(); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Camera className="h-4 w-4" />
              Scan Barcode / QR Code
            </DialogTitle>
          </DialogHeader>

          <div className="space-y-3">
            <div
              id={containerId.current}
              className="w-full rounded-lg overflow-hidden bg-black/5 border"
              style={{ minHeight: 280 }}
            />

            {scanning && (
              <div className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                Point your camera at a barcode or QR code...
              </div>
            )}

            {error && (
              <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700">
                {error}
              </div>
            )}

            {lastScanned && (
              <div className="bg-green-50 border border-green-200 rounded-lg p-3 text-xs text-green-700">
                Scanned: <span className="font-mono font-medium">{lastScanned}</span>
              </div>
            )}

            <div className="flex items-center justify-between pt-1">
              <p className="text-[10px] text-muted-foreground">
                Supports 1D barcodes (Code 128, EAN, UPC) and 2D codes (QR, Data Matrix)
              </p>
              <Button variant="outline" size="sm" onClick={handleClose}>
                <X className="h-3 w-3 mr-1" />Close
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

interface ManualBarcodeInputProps {
  onSubmit: (code: string) => void;
  placeholder?: string;
  className?: string;
}

export function ManualBarcodeInput({ onSubmit, placeholder = "Enter or scan barcode...", className = "" }: ManualBarcodeInputProps) {
  const [value, setValue] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && value.trim()) {
      e.preventDefault();
      onSubmit(value.trim());
      setValue("");
    }
  };

  return (
    <div className={`flex items-center gap-1.5 ${className}`}>
      <div className="relative flex-1">
        <ScanLine className="absolute left-2.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground" />
        <input
          ref={inputRef}
          value={value}
          onChange={e => setValue(e.target.value)}
          onKeyDown={handleKeyDown}
          placeholder={placeholder}
          className="w-full h-8 pl-8 pr-3 text-xs border rounded-md bg-background focus:outline-none focus:ring-1 focus:ring-ring font-mono"
        />
      </div>
      {value && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="h-8 px-2 text-xs"
          onClick={() => { onSubmit(value.trim()); setValue(""); }}
        >
          Lookup
        </Button>
      )}
    </div>
  );
}
