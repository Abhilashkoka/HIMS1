import { Router, type IRouter } from "express";
import { requireAuth } from "../middleware/auth";

const router: IRouter = Router();

const LANG_NAMES: Record<string, string> = {
  en: "English",
  hi: "Hindi",
  te: "Telugu",
  ta: "Tamil",
  ml: "Malayalam",
  kn: "Kannada",
  or: "Odia",
  bn: "Bengali",
  mr: "Marathi",
  gu: "Gujarati",
  pa: "Punjabi",
  ur: "Urdu",
};

const MAX_INPUT_CHARS = 50_000;

interface Body {
  text?: string;
  html?: string;
  targetLanguage: string;
  sourceLanguage?: string;
}

router.post("/translate", requireAuth, async (req, res): Promise<void> => {
  const baseUrl = process.env.AI_INTEGRATIONS_OPENAI_BASE_URL;
  const apiKey = process.env.AI_INTEGRATIONS_OPENAI_API_KEY;
  if (!baseUrl || !apiKey) {
    res.status(503).json({ error: "Translation service is not configured." });
    return;
  }

  const body = req.body as Body;
  const target = (body.targetLanguage || "").toLowerCase();
  const targetName = LANG_NAMES[target];
  if (!targetName) {
    res.status(400).json({ error: `Unsupported target language: ${body.targetLanguage}` });
    return;
  }

  const isHtml = typeof body.html === "string" && body.html.trim().length > 0;
  const input = isHtml ? body.html! : (body.text || "");
  if (!input.trim()) {
    res.status(400).json({ error: "Provide non-empty text or html." });
    return;
  }
  if (input.length > MAX_INPUT_CHARS) {
    res.status(413).json({ error: `Input exceeds ${MAX_INPUT_CHARS} characters.` });
    return;
  }

  const sourceHint = body.sourceLanguage && LANG_NAMES[body.sourceLanguage.toLowerCase()]
    ? `The source language is ${LANG_NAMES[body.sourceLanguage.toLowerCase()]}.`
    : "Detect the source language automatically.";

  const systemPrompt = isHtml
    ? `You are a professional medical/clinical translator. Translate the user-supplied HTML fragment into ${targetName}. ${sourceHint} Preserve every HTML tag, attribute, and structural element exactly. Do NOT translate tag names, attribute names, attribute values, URLs, email addresses, file paths, numbers, dates, currency symbols, medication codes (e.g. ICD-10, RxNorm, NDC), or measurements. Translate only the human-readable text content between tags. Keep medical terminology accurate. Return ONLY the translated HTML, nothing else.`
    : `You are a professional medical/clinical translator. Translate the user-supplied text into ${targetName}. ${sourceHint} Do NOT translate URLs, email addresses, file paths, numbers, dates, currency symbols, medication codes (e.g. ICD-10, RxNorm, NDC), or measurements. Keep medical terminology accurate. Return ONLY the translated text, nothing else.`;

  try {
    const upstream = await fetch(`${baseUrl.replace(/\/$/, "")}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: "gpt-5.2",
        max_completion_tokens: 8192,
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: input },
        ],
      }),
    });

    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => "");
      console.error("[translate] OpenAI error", upstream.status, errText.slice(0, 500));
      res.status(502).json({ error: "Translation provider error" });
      return;
    }

    const data: any = await upstream.json();
    const translated: string = data?.choices?.[0]?.message?.content ?? "";
    if (!translated.trim()) {
      res.status(502).json({ error: "Empty translation from provider" });
      return;
    }
    if (isHtml) {
      res.json({ html: translated, targetLanguage: target });
    } else {
      res.json({ text: translated, targetLanguage: target });
    }
  } catch (err: any) {
    console.error("[translate] failed", err?.message || err);
    res.status(500).json({ error: "Translation failed" });
  }
});

export default router;
