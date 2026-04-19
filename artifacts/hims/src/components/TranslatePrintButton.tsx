import { useState, type ReactNode, type RefObject } from "react";
import { useTranslation } from "react-i18next";
import DOMPurify from "dompurify";
import { Printer, Languages, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from "@/components/ui/dialog";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useToast } from "@/hooks/use-toast";
import { useBranding } from "@/contexts/AppearanceContext";
import { isSafeImageDataUrl } from "@/lib/appearance";

const TARGET_LANGUAGES: { code: string; label: string }[] = [
  { code: "en", label: "English" },
  { code: "hi", label: "हिन्दी (Hindi)" },
  { code: "te", label: "తెలుగు (Telugu)" },
  { code: "ta", label: "தமிழ் (Tamil)" },
  { code: "ml", label: "മലയാളം (Malayalam)" },
  { code: "kn", label: "ಕನ್ನಡ (Kannada)" },
  { code: "or", label: "ଓଡ଼ିଆ (Odia)" },
  { code: "bn", label: "বাংলা (Bengali)" },
  { code: "mr", label: "मराठी (Marathi)" },
  { code: "gu", label: "ગુજરાતી (Gujarati)" },
  { code: "pa", label: "ਪੰਜਾਬੀ (Punjabi)" },
  { code: "ur", label: "اردو (Urdu)" },
];

interface Props {
  /** Ref to the DOM node whose innerHTML should be translated and printed. */
  contentRef?: RefObject<HTMLElement | null>;
  /** Or pass static HTML directly. */
  getHtml?: () => string;
  /** Document title for the print window. */
  title?: string;
  /** Custom trigger node. Defaults to a button labelled “Translate & Print”. */
  trigger?: ReactNode;
  /** Optional className for the default trigger button. */
  className?: string;
}

const API = (import.meta.env.VITE_API_URL as string | undefined) || "/api";

async function translateHtml(html: string, targetLanguage: string): Promise<string> {
  const token = typeof window !== "undefined" ? window.localStorage.getItem("hims_access_token") : null;
  const res = await fetch(`${API}/translate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ html, targetLanguage }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err?.error || `Translation request failed (${res.status})`);
  }
  const data = await res.json();
  return data.html ?? html;
}

function sanitize(html: string): string {
  // Remove scripts, event handlers, javascript: urls, and dangerous tags.
  // Translation output comes from an LLM and must be treated as untrusted.
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true },
    FORBID_TAGS: ["script", "style", "iframe", "object", "embed", "form", "input", "button", "link", "meta", "base"],
    FORBID_ATTR: ["onerror", "onload", "onclick", "onmouseover", "onfocus", "onblur", "onchange", "onsubmit", "style"],
    ALLOW_DATA_ATTR: false,
  });
}

interface PrintBrand {
  brandName?: string;
  brandTagline?: string;
  logoDataUrl?: string | null;
  primaryColor?: string;
}

function buildBrandHeader(brand: PrintBrand): string {
  const safeName = (brand.brandName || "").replace(/[<>&"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c] || c),
  );
  const safeTagline = (brand.brandTagline || "").replace(/[<>&"]/g, (c) =>
    ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c] || c),
  );
  const logo =
    brand.logoDataUrl && isSafeImageDataUrl(brand.logoDataUrl)
      ? `<img src="${brand.logoDataUrl}" alt="" style="height:48px;width:auto;object-fit:contain;" />`
      : "";
  const accent = brand.primaryColor && /^#[0-9a-fA-F]{3,8}$/.test(brand.primaryColor) ? brand.primaryColor : "#1A8FCF";
  if (!safeName && !logo) return "";
  return `<div class="hims-print-header" style="display:flex;align-items:center;gap:12px;border-bottom:2px solid ${accent};padding-bottom:8px;margin-bottom:12px;">
    ${logo}
    <div style="display:flex;flex-direction:column;line-height:1.2;">
      <div style="font-size:18px;font-weight:700;color:#111;">${safeName}</div>
      ${safeTagline ? `<div style="font-size:11px;color:#555;">${safeTagline}</div>` : ""}
    </div>
  </div>`;
}

function openPrintWindow(html: string, title: string, lang: string, brand: PrintBrand) {
  // noopener prevents the popup from accessing window.opener (and our localStorage tokens).
  const w = window.open("", "_blank", "noopener,noreferrer,width=900,height=1000");
  if (!w) {
    throw new Error("Pop-up blocked. Please allow pop-ups for this site to print.");
  }
  try { (w as any).opener = null; } catch {}
  const safeBody = buildBrandHeader(brand) + sanitize(html);
  const safeTitle = title.replace(/[<>&"]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;", '"': "&quot;" }[c] || c));
  w.document.open();
  w.document.write(`<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <title>${safeTitle}</title>
    <style>
      body { font-family: 'Noto Sans', 'Noto Sans Devanagari', 'Noto Sans Tamil', 'Noto Sans Telugu', 'Noto Sans Bengali', 'Noto Sans Malayalam', 'Noto Sans Kannada', 'Noto Sans Oriya', 'Noto Sans Gurmukhi', 'Noto Sans Gujarati', 'Noto Sans Arabic', system-ui, sans-serif; padding: 24px; color: #111; }
      table { border-collapse: collapse; width: 100%; }
      th, td { border: 1px solid #ddd; padding: 6px 8px; text-align: left; }
      h1, h2, h3 { margin: 0.5em 0; }
      @media print { @page { margin: 1.5cm; } }
    </style>
    <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Noto+Sans&family=Noto+Sans+Devanagari&family=Noto+Sans+Tamil&family=Noto+Sans+Telugu&family=Noto+Sans+Bengali&family=Noto+Sans+Malayalam&family=Noto+Sans+Kannada&family=Noto+Sans+Oriya&family=Noto+Sans+Gurmukhi&family=Noto+Sans+Gujarati&family=Noto+Sans+Arabic&display=swap" />
  </head>
  <body>${safeBody}</body>
</html>`);
  w.document.close();
  // Wait for fonts to load before printing
  setTimeout(() => {
    try { w.focus(); w.print(); } catch {}
  }, 700);
}

export function TranslatePrintButton({ contentRef, getHtml, title = "Document", trigger, className }: Props) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const { brandName, brandTagline, logoDataUrl, primaryColor } = useBranding();
  const [open, setOpen] = useState(false);
  // Default to original (English) — translation is opt-in to keep printed
  // documents in English by default, per pilot scope.
  const [target, setTarget] = useState<string>("original");
  const [busy, setBusy] = useState(false);

  const collectHtml = (): string => {
    if (getHtml) return getHtml();
    if (contentRef?.current) return contentRef.current.innerHTML;
    return "";
  };

  const handlePrint = async () => {
    const html = collectHtml();
    if (!html.trim()) {
      toast({ title: t("common.error"), description: "Nothing to print.", variant: "destructive" });
      return;
    }
    setBusy(true);
    try {
      let outHtml = html;
      let lang = target;
      if (target !== "original") {
        outHtml = await translateHtml(html, target);
      } else {
        lang = "en";
      }
      openPrintWindow(outHtml, title, lang, { brandName, brandTagline, logoDataUrl, primaryColor });
      setOpen(false);
    } catch (err: any) {
      toast({
        title: t("common.translationFailed"),
        description: err?.message || String(err),
        variant: "destructive",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        {trigger ?? (
          <Button variant="outline" size="sm" className={className}>
            <Languages className="h-4 w-4 mr-2" />
            {t("common.translatePrint")}
          </Button>
        )}
      </DialogTrigger>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("common.translatePrint")}</DialogTitle>
          <DialogDescription>
            Choose a language to translate the document into before printing. The
            translation is generated by AI; please verify clinical or financial
            details before sharing with patients.
          </DialogDescription>
        </DialogHeader>
        <div className="py-2 space-y-3">
          <label className="text-sm font-medium">{t("common.selectLanguage")}</label>
          <Select value={target} onValueChange={setTarget}>
            <SelectTrigger>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="original">{t("common.originalLanguage")} (no translation)</SelectItem>
              {TARGET_LANGUAGES.map((l) => (
                <SelectItem key={l.code} value={l.code}>{l.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)} disabled={busy}>
            {t("common.cancel")}
          </Button>
          <Button onClick={handlePrint} disabled={busy}>
            {busy ? (
              <><Loader2 className="h-4 w-4 mr-2 animate-spin" />{t("common.translating")}</>
            ) : (
              <><Printer className="h-4 w-4 mr-2" />{t("common.print")}</>
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
