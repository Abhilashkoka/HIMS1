import { useState, useRef, useCallback, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Camera, RotateCw, X, Check, Loader2, FlipHorizontal, Crop, Move } from "lucide-react";

interface MobileDocScannerProps {
  onCapture: (imageData: string) => void;
  buttonLabel?: string;
  buttonClassName?: string;
  buttonVariant?: "default" | "outline" | "ghost";
  buttonSize?: "default" | "sm" | "icon";
}

interface CropBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function MobileDocScanner({
  onCapture,
  buttonLabel = "Scan Document",
  buttonClassName = "",
  buttonVariant = "outline",
  buttonSize = "default",
}: MobileDocScannerProps) {
  const [open, setOpen] = useState(false);
  const [streaming, setStreaming] = useState(false);
  const [captured, setCaptured] = useState<string | null>(null);
  const [rotation, setRotation] = useState(0);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  const [cropping, setCropping] = useState(false);
  const [cropBox, setCropBox] = useState<CropBox | null>(null);
  const [dragStart, setDragStart] = useState<{ x: number; y: number; handle: string } | null>(null);
  const [cropAnnouncement, setCropAnnouncement] = useState("");
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const imgContainerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const moveHandleRef = useRef<HTMLDivElement>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setStreaming(false);
  }, []);

  const startCamera = useCallback(async () => {
    setError("");
    setCaptured(null);
    setRotation(0);
    setCropping(false);
    setCropBox(null);
    setStarting(true);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "environment", width: { ideal: 1920 }, height: { ideal: 1080 } },
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setStreaming(true);
    } catch (err: unknown) {
      const e = err as { name?: string };
      if (e?.name === "NotAllowedError") {
        setError("Camera access denied. Please allow camera permissions.");
      } else if (e?.name === "NotFoundError") {
        setError("No camera found on this device.");
      } else {
        setError("Could not start camera. Ensure HTTPS and camera availability.");
      }
    }
    setStarting(false);
  }, []);

  const capture = () => {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas) return;

    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.drawImage(video, 0, 0);
    const dataUrl = canvas.toDataURL("image/jpeg", 0.85);
    setCaptured(dataUrl);
    stopCamera();
  };

  const rotate = () => {
    if (!captured || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      const newRotation = (rotation + 90) % 360;
      setRotation(newRotation);

      if (newRotation === 90 || newRotation === 270) {
        canvas.width = img.height;
        canvas.height = img.width;
      } else {
        canvas.width = img.width;
        canvas.height = img.height;
      }

      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.save();
      ctx.translate(canvas.width / 2, canvas.height / 2);
      ctx.rotate((newRotation * Math.PI) / 180);
      ctx.drawImage(img, -img.width / 2, -img.height / 2);
      ctx.restore();
      setCaptured(canvas.toDataURL("image/jpeg", 0.85));
      setCropBox(null);
      setCropping(false);
    };
    img.src = captured;
  };

  const formatCropAnnouncement = (box: CropBox, prefix = "Crop area") =>
    `${prefix}: ${Math.round(box.w)} by ${Math.round(box.h)} pixels at ${Math.round(box.x)}, ${Math.round(box.y)}.`;

  const startCrop = () => {
    if (!imgContainerRef.current) return;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const pad = 20;
    const initial: CropBox = {
      x: pad,
      y: pad,
      w: rect.width - pad * 2,
      h: rect.height - pad * 2,
    };
    setCropBox(initial);
    setCropping(true);
    setCropAnnouncement(
      `${formatCropAnnouncement(initial, "Crop mode on")} Use Tab to move between handles, arrow keys to nudge by 4 pixels, Shift plus arrow keys to nudge by 16 pixels.`,
    );
  };

  useEffect(() => {
    if (cropping && moveHandleRef.current) {
      moveHandleRef.current.focus();
    }
  }, [cropping]);

  const applyCrop = () => {
    if (!captured || !cropBox || !canvasRef.current || !imgContainerRef.current || !imgRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const containerRect = imgContainerRef.current.getBoundingClientRect();
    const imgEl = imgRef.current;
    const imgRect = imgEl.getBoundingClientRect();

    const scaleX = imgEl.naturalWidth / imgRect.width;
    const scaleY = imgEl.naturalHeight / imgRect.height;

    const offsetX = imgRect.left - containerRect.left;
    const offsetY = imgRect.top - containerRect.top;

    const srcX = Math.max(0, (cropBox.x - offsetX) * scaleX);
    const srcY = Math.max(0, (cropBox.y - offsetY) * scaleY);
    const srcW = Math.min(imgEl.naturalWidth - srcX, cropBox.w * scaleX);
    const srcH = Math.min(imgEl.naturalHeight - srcY, cropBox.h * scaleY);

    if (srcW <= 0 || srcH <= 0) return;

    canvas.width = srcW;
    canvas.height = srcH;
    const img = new Image();
    img.onload = () => {
      ctx.drawImage(img, srcX, srcY, srcW, srcH, 0, 0, srcW, srcH);
      setCaptured(canvas.toDataURL("image/jpeg", 0.85));
      setCropping(false);
      setCropBox(null);
      setCropAnnouncement("Crop applied.");
    };
    img.src = captured;
  };

  const cancelCrop = () => {
    setCropping(false);
    setCropBox(null);
    setCropAnnouncement("Crop cancelled.");
  };

  const handleCropPointerDown = (e: React.PointerEvent, handle: string) => {
    e.preventDefault();
    e.stopPropagation();
    setDragStart({ x: e.clientX, y: e.clientY, handle });
  };

  const handleCropPointerMove = (e: React.PointerEvent) => {
    if (!dragStart || !cropBox || !imgContainerRef.current) return;
    e.preventDefault();
    const dx = e.clientX - dragStart.x;
    const dy = e.clientY - dragStart.y;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const maxW = rect.width;
    const maxH = rect.height;
    const minSize = 30;

    let { x, y, w, h } = cropBox;

    if (dragStart.handle === "move") {
      x = Math.max(0, Math.min(maxW - w, x + dx));
      y = Math.max(0, Math.min(maxH - h, y + dy));
    } else if (dragStart.handle === "tl") {
      const newX = Math.max(0, x + dx);
      const newY = Math.max(0, y + dy);
      w = Math.max(minSize, w - (newX - x));
      h = Math.max(minSize, h - (newY - y));
      x = newX;
      y = newY;
    } else if (dragStart.handle === "tr") {
      w = Math.max(minSize, Math.min(maxW - x, w + dx));
      const newY = Math.max(0, y + dy);
      h = Math.max(minSize, h - (newY - y));
      y = newY;
    } else if (dragStart.handle === "bl") {
      const newX = Math.max(0, x + dx);
      w = Math.max(minSize, w - (newX - x));
      x = newX;
      h = Math.max(minSize, Math.min(maxH - y, h + dy));
    } else if (dragStart.handle === "br") {
      w = Math.max(minSize, Math.min(maxW - x, w + dx));
      h = Math.max(minSize, Math.min(maxH - y, h + dy));
    }

    setCropBox({ x, y, w, h });
    setDragStart({ x: e.clientX, y: e.clientY, handle: dragStart.handle });
  };

  const handleCropPointerUp = () => {
    setDragStart(null);
  };

  const nudgeCropBox = (handle: string, dx: number, dy: number) => {
    if (!cropBox || !imgContainerRef.current) return;
    const rect = imgContainerRef.current.getBoundingClientRect();
    const maxW = rect.width;
    const maxH = rect.height;
    const minSize = 30;

    let { x, y, w, h } = cropBox;

    if (handle === "move") {
      x = Math.max(0, Math.min(maxW - w, x + dx));
      y = Math.max(0, Math.min(maxH - h, y + dy));
    } else if (handle === "tl") {
      const newX = Math.max(0, Math.min(x + w - minSize, x + dx));
      const newY = Math.max(0, Math.min(y + h - minSize, y + dy));
      w = w - (newX - x);
      h = h - (newY - y);
      x = newX;
      y = newY;
    } else if (handle === "tr") {
      const newY = Math.max(0, Math.min(y + h - minSize, y + dy));
      h = h - (newY - y);
      y = newY;
      w = Math.max(minSize, Math.min(maxW - x, w + dx));
    } else if (handle === "bl") {
      const newX = Math.max(0, Math.min(x + w - minSize, x + dx));
      w = w - (newX - x);
      x = newX;
      h = Math.max(minSize, Math.min(maxH - y, h + dy));
    } else if (handle === "br") {
      w = Math.max(minSize, Math.min(maxW - x, w + dx));
      h = Math.max(minSize, Math.min(maxH - y, h + dy));
    }

    const next = { x, y, w, h };
    setCropBox(next);
    setCropAnnouncement(formatCropAnnouncement(next));
  };

  const handleCropKeyDown = (e: React.KeyboardEvent, handle: string) => {
    if (!cropBox) return;
    const arrowKeys = ["ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"];
    if (!arrowKeys.includes(e.key)) return;
    e.preventDefault();
    e.stopPropagation();
    const step = e.shiftKey ? 16 : 4;
    let dx = 0;
    let dy = 0;
    if (e.key === "ArrowLeft") dx = -step;
    else if (e.key === "ArrowRight") dx = step;
    else if (e.key === "ArrowUp") dy = -step;
    else if (e.key === "ArrowDown") dy = step;
    nudgeCropBox(handle, dx, dy);
  };

  const confirm = () => {
    if (captured) {
      onCapture(captured);
      handleClose();
    }
  };

  const retake = () => {
    setCaptured(null);
    setRotation(0);
    setCropping(false);
    setCropBox(null);
    startCamera();
  };

  const handleClose = () => {
    stopCamera();
    setCaptured(null);
    setRotation(0);
    setCropping(false);
    setCropBox(null);
    setOpen(false);
  };

  const handleOpen = () => {
    setOpen(true);
    setTimeout(startCamera, 300);
  };

  const handleDialogChange = (v: boolean) => {
    if (!v) handleClose();
  };

  return (
    <>
      <Button
        type="button"
        variant={buttonVariant}
        size={buttonSize}
        className={buttonClassName}
        onClick={handleOpen}
      >
        <Camera className="h-4 w-4 mr-1.5" />
        {buttonLabel}
      </Button>

      <Dialog open={open} onOpenChange={handleDialogChange}>
        <DialogContent
          className="sm:max-w-md p-0 overflow-hidden"
          onEscapeKeyDown={(e) => {
            if (cropping) {
              e.preventDefault();
              cancelCrop();
            }
          }}
        >
          <DialogHeader className="px-4 pt-4 pb-2">
            <DialogTitle className="flex items-center gap-2 text-sm">
              <Camera className="h-4 w-4" />
              Document Scanner
            </DialogTitle>
          </DialogHeader>

          <div className="px-4 pb-4 space-y-3">
            {!captured ? (
              <>
                <div className="relative bg-black rounded-lg overflow-hidden" style={{ minHeight: 300 }}>
                  <video
                    ref={videoRef}
                    autoPlay
                    playsInline
                    muted
                    className="w-full h-auto"
                    style={{ maxHeight: 400 }}
                  />
                  {starting && (
                    <div className="absolute inset-0 flex items-center justify-center">
                      <Loader2 className="h-8 w-8 text-white animate-spin" />
                    </div>
                  )}
                  <div className="absolute inset-4 border-2 border-white/30 rounded-lg pointer-events-none" />
                </div>
                <canvas ref={canvasRef} className="hidden" />
                {error && (
                  <div className="bg-red-50 border border-red-200 rounded-lg p-3 text-xs text-red-700">
                    {error}
                  </div>
                )}
                <div className="flex gap-2">
                  {streaming && (
                    <Button className="flex-1 h-12" onClick={capture}>
                      <Camera className="h-5 w-5 mr-2" />
                      Capture
                    </Button>
                  )}
                  <Button variant="outline" onClick={handleClose} className="h-12">
                    <X className="h-4 w-4 mr-1" />
                    Cancel
                  </Button>
                </div>
              </>
            ) : (
              <>
                <div
                  role="status"
                  aria-live="polite"
                  aria-atomic="true"
                  className="sr-only"
                  data-testid="sr-doc-scanner-crop-announcement"
                >
                  {cropAnnouncement}
                </div>
                <div
                  ref={imgContainerRef}
                  className="bg-gray-100 rounded-lg overflow-hidden flex items-center justify-center relative"
                  style={{ minHeight: 300 }}
                  onPointerMove={cropping ? handleCropPointerMove : undefined}
                  onPointerUp={cropping ? handleCropPointerUp : undefined}
                  onPointerLeave={cropping ? handleCropPointerUp : undefined}
                >
                  <img
                    ref={imgRef}
                    src={captured}
                    alt="Captured document"
                    className="max-w-full max-h-[400px] object-contain"
                    draggable={false}
                  />
                  {cropping && cropBox && (
                    <>
                      <div className="absolute inset-0 bg-black/40 pointer-events-none" />
                      <div
                        className="absolute border-2 border-blue-400 bg-transparent"
                        style={{ left: cropBox.x, top: cropBox.y, width: cropBox.w, height: cropBox.h }}
                      >
                        <div
                          ref={moveHandleRef}
                          role="button"
                          tabIndex={0}
                          aria-label={`Move crop area. Currently ${Math.round(cropBox.w)} by ${Math.round(cropBox.h)} pixels at ${Math.round(cropBox.x)}, ${Math.round(cropBox.y)}.`}
                          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Escape"
                          data-testid="crop-handle-move"
                          className="absolute inset-0 cursor-move focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300 focus-visible:ring-offset-1"
                          onPointerDown={(e) => handleCropPointerDown(e, "move")}
                          onKeyDown={(e) => handleCropKeyDown(e, "move")}
                        >
                          <Move className="h-5 w-5 text-white/70 absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2" />
                        </div>
                        <div
                          role="button"
                          tabIndex={0}
                          aria-label="Resize crop from top-left corner"
                          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Escape"
                          data-testid="crop-handle-tl"
                          className="absolute -top-2 -left-2 w-5 h-5 bg-blue-500 rounded-full cursor-nw-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300 focus-visible:ring-offset-1"
                          onPointerDown={(e) => handleCropPointerDown(e, "tl")}
                          onKeyDown={(e) => handleCropKeyDown(e, "tl")}
                        />
                        <div
                          role="button"
                          tabIndex={0}
                          aria-label="Resize crop from top-right corner"
                          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Escape"
                          data-testid="crop-handle-tr"
                          className="absolute -top-2 -right-2 w-5 h-5 bg-blue-500 rounded-full cursor-ne-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300 focus-visible:ring-offset-1"
                          onPointerDown={(e) => handleCropPointerDown(e, "tr")}
                          onKeyDown={(e) => handleCropKeyDown(e, "tr")}
                        />
                        <div
                          role="button"
                          tabIndex={0}
                          aria-label="Resize crop from bottom-left corner"
                          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Escape"
                          data-testid="crop-handle-bl"
                          className="absolute -bottom-2 -left-2 w-5 h-5 bg-blue-500 rounded-full cursor-sw-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300 focus-visible:ring-offset-1"
                          onPointerDown={(e) => handleCropPointerDown(e, "bl")}
                          onKeyDown={(e) => handleCropKeyDown(e, "bl")}
                        />
                        <div
                          role="button"
                          tabIndex={0}
                          aria-label="Resize crop from bottom-right corner"
                          aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight Shift+ArrowUp Shift+ArrowDown Shift+ArrowLeft Shift+ArrowRight Escape"
                          data-testid="crop-handle-br"
                          className="absolute -bottom-2 -right-2 w-5 h-5 bg-blue-500 rounded-full cursor-se-resize focus:outline-none focus-visible:ring-2 focus-visible:ring-yellow-300 focus-visible:ring-offset-1"
                          onPointerDown={(e) => handleCropPointerDown(e, "br")}
                          onKeyDown={(e) => handleCropKeyDown(e, "br")}
                        />
                      </div>
                      <div
                        className="absolute bg-transparent"
                        style={{
                          left: cropBox.x,
                          top: cropBox.y,
                          width: cropBox.w,
                          height: cropBox.h,
                          boxShadow: `0 0 0 9999px rgba(0,0,0,0.5)`,
                          pointerEvents: "none",
                        }}
                      />
                    </>
                  )}
                </div>
                <canvas ref={canvasRef} className="hidden" />
                {cropping && (
                  <p
                    className="text-xs text-muted-foreground text-center mt-1"
                    data-testid="crop-keyboard-hint"
                  >
                    Tab between handles · Arrow keys nudge 4px · Shift+Arrow nudges 16px
                  </p>
                )}
                {cropping ? (
                  <div className="flex gap-2">
                    <Button size="sm" onClick={applyCrop} className="flex-1 h-10 bg-blue-600 hover:bg-blue-700">
                      <Check className="h-4 w-4 mr-1" />
                      Apply Crop
                    </Button>
                    <Button variant="outline" size="sm" onClick={cancelCrop} className="h-10">
                      <X className="h-4 w-4 mr-1" />
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <div className="flex gap-2">
                    <Button variant="outline" size="sm" onClick={startCrop} className="h-10">
                      <Crop className="h-4 w-4 mr-1" />
                      Crop
                    </Button>
                    <Button variant="outline" size="sm" onClick={rotate} className="h-10">
                      <RotateCw className="h-4 w-4 mr-1" />
                      Rotate
                    </Button>
                    <Button variant="outline" size="sm" onClick={retake} className="h-10">
                      <FlipHorizontal className="h-4 w-4 mr-1" />
                      Retake
                    </Button>
                    <Button size="sm" onClick={confirm} className="flex-1 h-10 bg-green-600 hover:bg-green-700">
                      <Check className="h-4 w-4 mr-1" />
                      Use This
                    </Button>
                  </div>
                )}
              </>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
