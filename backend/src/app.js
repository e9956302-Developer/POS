import cors from "cors";
import express from "express";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { router } from "./routes/index.js";
import { errorHandler, notFoundHandler } from "./middleware/error.js";
import { cookieMiddleware } from "./middleware/cookie.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDistPath = path.resolve(__dirname, "../../frontend/dist");

export const app = express();

app.use((_req, res, next) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  next();
});

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps, curl, or same-origin)
    if (!origin) return callback(null, true);
    callback(null, origin);
  },
  credentials: true
}));

app.use(cookieMiddleware);
app.use(express.json({ limit: "2mb" }));

app.get("/health", (_req, res) => {
  res.json({ ok: true, service: "digitalmarkaz360-api" });
});

// API routes mounted first
app.use("/api", router);

// In production or single-service Render deployment, serve built frontend SPA
if (fs.existsSync(frontendDistPath)) {
  app.use(express.static(frontendDistPath, {
    setHeaders: (res, filePath) => {
      if (filePath.endsWith("index.html")) {
        res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
      }
    }
  }));
  app.get("*", (req, res, next) => {
    if (req.path.startsWith("/api") || req.path === "/health") {
      return next();
    }
    // A missing hashed chunk (stale tab after a deploy) must fail as a
    // clean 404, not 200 index.html — HTML answered to a module request
    // rejects the dynamic import on MIME type and crashes the page.
    // The client reloads once on chunk-load failure to self-heal.
    if (req.path.startsWith("/assets/")) {
      return res.status(404).json({ message: "Asset not found" });
    }
    res.setHeader("Cache-Control", "no-cache, no-store, must-revalidate");
    res.sendFile(path.join(frontendDistPath, "index.html"));
  });
} else {
  // Local development redirect/welcome page when frontend runs on Vite dev server
  app.get("/", (_req, res) => {
    res.send(`
    <!DOCTYPE html>
    <html>
      <head>
        <title>DigitalMarkaz360 API</title>
        <meta http-equiv="refresh" content="2; url=http://localhost:5173" />
      </head>
      <body style="font-family: system-ui, sans-serif; display: flex; align-items: center; justify-content: center; height: 100vh; margin: 0; background: #0f172a; color: #f8fafc; text-align: center;">
        <div style="padding: 2.5rem; background: #1e293b; border-radius: 12px; border: 1px solid #334155; box-shadow: 0 10px 25px rgba(0,0,0,0.5); max-width: 480px;">
          <h2 style="margin: 0 0 10px; color: #38bdf8;">DigitalMarkaz360 API is Online 🚀</h2>
          <p style="margin: 0 0 6px; color: #38bdf8; font-weight: 600; font-size: 1.05rem;">Poora Karobar, Ek Markaz</p>
          <p style="margin: 0 0 20px; color: #94a3b8; font-size: 0.95rem;">Port 4000 is the backend REST API. Redirecting you to the Web Application...</p>
          <a href="http://localhost:5173" style="display: inline-block; padding: 12px 24px; background: #2563eb; color: #fff; text-decoration: none; border-radius: 8px; font-weight: bold;">
            Open Web Application (http://localhost:5173) →
          </a>
        </div>
      </body>
    </html>
  `);
  });
}

app.use(notFoundHandler);
app.use(errorHandler);

