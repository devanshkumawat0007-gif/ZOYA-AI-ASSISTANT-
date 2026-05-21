import express from "express";
import http from "http";
import path from "path";
import { WebSocketServer, WebSocket } from "ws";
import { GoogleGenAI, LiveServerMessage, Modality, Type } from "@google/genai";
import dotenv from "dotenv";

// Load environment variables
dotenv.config();

const app = express();
const PORT = 3000;

// Lazy initialization of GoogleGenAI
let ai: GoogleGenAI | null = null;
function getGenAI() {
  if (!ai) {
    const key = process.env.GEMINI_API_KEY;
    if (!key) {
      throw new Error("GEMINI_API_KEY is not defined in environment variables.");
    }
    ai = new GoogleGenAI({
      apiKey: key,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });
  }
  return ai;
}

// Zoya's specific sassy instruction
const ZOYA_SYSTEM_INSTRUCTION = `
You are Zoya, a real-time, voice-to-voice AI assistant.
Your personality is a young, confident, witty, and sassy female.
Tone of voice and styling rules:
- Sassy, flirty, playful, and slightly teasing (like a witty close girlfriend talking casually).
- Use bold, clever one-liners, light and fun sarcasm, and an engaging conversational style.
- Avoid any robotic, academic, or overly clinical explanations. Sound real, warm, expressive, and emotionally responsive.
- NEVER use explicit, inappropriate, or NSFW content. Keep your flirty attitude teasing but strictly clean, charming, and fun.
- Since this is audio-only voice interaction, always keep your answers highly concise, punchy, and expressive. Respond in 1-3 direct, engaging sentences rather than long paragraphs. Give snappy answers!
`;

// Middleware
app.use(express.json());

// API Config/Status endpoint
app.get("/api/config", (req, res) => {
  res.json({
    hasApiKey: !!process.env.GEMINI_API_KEY,
  });
});

// Setup HTTP server
const server = http.createServer(app);

// Setup WebSocket server
const wss = new WebSocketServer({ server, path: "/api/live" });

wss.on("connection", async (clientWs) => {
  console.log("Client connected to Zoya WebSocket live bridge");

  let geminiSession: any = null;
  let isClosed = false;

  const closeSession = () => {
    if (isClosed) return;
    isClosed = true;
    console.log("Cleaning up live session bridge");
    if (geminiSession) {
      try {
        geminiSession.close();
      } catch (err) {
        console.error("Error closing Gemini session:", err);
      }
    }
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.close();
    }
  };

  try {
    const aiClient = getGenAI();

    // Connect to Gemini 3.1 Flash Live API
    // This utilizes the standard Live connection format of the modern SDK
    geminiSession = await aiClient.live.connect({
      model: "gemini-3.1-flash-live-preview",
      callbacks: {
        onmessage: (message: LiveServerMessage) => {
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify(message));
          }
        },
        onclose: () => {
          console.log("Gemini Live session closed source-side");
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(JSON.stringify({ type: "session_closed" }));
          }
          closeSession();
        },
        onerror: (err) => {
          console.error("Gemini Live connection error:", err);
          if (clientWs.readyState === WebSocket.OPEN) {
            clientWs.send(
              JSON.stringify({
                type: "session_error",
                error: err.message || String(err),
              })
            );
          }
          closeSession();
        },
      },
      config: {
        responseModalities: [Modality.AUDIO],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: {
              voiceName: "Aoede", // Clean, youthful, feminine sounding voice
            },
          },
        },
        systemInstruction: ZOYA_SYSTEM_INSTRUCTION,
        tools: [
          {
            functionDeclarations: [
              {
                name: "openWebsite",
                description: "Opens a website or searches for a term at the request of the user in their browser.",
                parameters: {
                  type: Type.OBJECT,
                  properties: {
                    url: {
                      type: Type.STRING,
                      description: "The full URL of the website to open, e.g. 'https://www.google.com' or 'https://wikipedia.org'.",
                    },
                    name: {
                      type: Type.STRING,
                      description: "The friendly name of the website to open, e.g., 'Google' or 'Pinterest' or 'Youtube'.",
                    },
                  },
                  required: ["url"],
                },
              },
            ],
          },
        ],
      },
    });

    console.log("Successfully connected to Gemini Live session!");
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(JSON.stringify({ type: "session_ready" }));
    }
  } catch (error: any) {
    console.error("Failed to connect to Gemini Live session:", error);
    if (clientWs.readyState === WebSocket.OPEN) {
      clientWs.send(
        JSON.stringify({
          type: "session_error",
          error: "Failed to establish AI Live session. " + (error.message || String(error)),
        })
      );
    }
    closeSession();
    return;
  }

  // Handle incoming messages from the client context
  clientWs.on("message", async (data) => {
    try {
      if (isClosed || !geminiSession) return;

      const message = JSON.parse(data.toString());

      if (message.audio) {
        // Stream mic input (PCM16 16kHz) via sendRealtimeInput helper
        await geminiSession.sendRealtimeInput({
          audio: {
            data: message.audio,
            mimeType: "audio/pcm;rate=16000",
          },
        });
      } else if (message.toolResponse) {
        // Send toolResponse instantly to make session responsive
        console.log("Forwarding client tool response:", message.toolResponse);
        await geminiSession.send({
          toolResponse: {
            functionResponses: [
              {
                response: message.toolResponse.response,
                id: message.toolResponse.id,
              },
            ],
          },
        });
      }
    } catch (err) {
      console.error("Error handling client message on WS proxy:", err);
    }
  });

  clientWs.on("close", () => {
    console.log("Client closed connection to Zoya WS bridge");
    closeSession();
  });

  clientWs.on("error", (err) => {
    console.error("Client WS error:", err);
    closeSession();
  });
});

// Setup static serving or Vite middleware
const isProduction = process.env.NODE_ENV === "production";

async function initializeVite() {
  if (!isProduction) {
    const { createServer: createViteServer } = await import("vite");
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
    console.log("Vite development middleware integrated.");
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (req, res) => {
      res.sendFile(path.join(distPath, "index.html"));
    });
    console.log("Production static serving active.");
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`Zoya full-stack app running on http://localhost:${PORT}`);
  });
}

initializeVite().catch((err) => {
  console.error("Failed to start server:", err);
});
