import { Router, type IRouter, type Request, type Response } from "express";

const router: IRouter = Router();

const AI_SERVICE_URL = process.env.AI_SERVICE_URL || "http://localhost:8000";

async function proxyToAI(req: Request, res: Response, aiPath: string): Promise<void> {
  const targetUrl = `${AI_SERVICE_URL}${aiPath}`;

  try {
    const fetchOptions: RequestInit = {
      method: req.method,
      headers: {
        "Content-Type": "application/json",
      },
    };

    if (req.method !== "GET" && req.method !== "HEAD") {
      fetchOptions.body = JSON.stringify(req.body);
    }

    const response = await fetch(targetUrl, fetchOptions);
    const data = await response.json();
    res.status(response.status).json(data);
  } catch (error) {
    console.error("AI service proxy error:", error);
    res.status(503).json({
      error: "AI service unavailable",
      message: "The AI microservice is not responding. Please try again later.",
    });
  }
}

router.get("/ai-health", async (_req, res): Promise<void> => {
  try {
    const response = await fetch(`${AI_SERVICE_URL}/health`);
    const data = await response.json();
    res.json({ proxy: "connected", aiService: data });
  } catch {
    res.status(503).json({ proxy: "connected", aiService: "unavailable" });
  }
});

router.post("/ai/diagnosis/suggest", (req, res) => proxyToAI(req, res, "/ai/diagnosis/suggest"));
router.post("/ai/summarize", (req, res) => proxyToAI(req, res, "/ai/summarize/"));
router.post("/ai/medications/check-interactions", (req, res) => proxyToAI(req, res, "/ai/medications/check-interactions"));
router.post("/ai/lab/interpret", (req, res) => proxyToAI(req, res, "/ai/lab/interpret"));
router.post("/ai/embeddings/store", (req, res) => proxyToAI(req, res, "/ai/embeddings/store"));
router.post("/ai/embeddings/search", (req, res) => proxyToAI(req, res, "/ai/embeddings/search"));

router.post("/ai/query", (req, res) => proxyToAI(req, res, "/ai/query"));
router.post("/ai/batch", (req, res) => proxyToAI(req, res, "/ai/batch"));
router.post("/ai/feedback/:logId", (req: Request, res: Response) => {
  const { logId } = req.params;
  const body = { ...req.body };
  const targetUrl = `${AI_SERVICE_URL}/ai/feedback/${logId}`;
  fetch(targetUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  })
    .then(r => r.json())
    .then(data => res.json(data))
    .catch(() => res.status(503).json({ error: "AI service unavailable" }));
});
router.get("/ai/health", (req, res) => proxyToAI(req, res, "/ai/health"));
router.get("/ai/stats", (req, res) => proxyToAI(req, res, "/ai/stats"));

export default router;
