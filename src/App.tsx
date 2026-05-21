import { useState, useEffect, useRef } from "react";
import { motion, AnimatePresence } from "motion/react";
import {
  Power,
  Mic,
  MessageSquareX,
  Compass,
  Sparkles,
  Link2,
  AlertCircle,
  HelpCircle,
  Volume2,
  Smile,
  X,
  VolumeX,
} from "lucide-react";
import { AudioStreamer } from "./utils/audioStreamer";
import Visualizer from "./components/Visualizer";
import { AssistState, ActionLog } from "./types";

interface WebsiteAction {
  id: string;
  url: string;
  name: string;
  timestamp: string;
  success: boolean;
}

export default function App() {
  const [state, setState] = useState<AssistState>("disconnected");
  const [hasApiKey, setHasApiKey] = useState<boolean | null>(null);
  const [logs, setLogs] = useState<ActionLog[]>([]);
  const [webActions, setWebActions] = useState<WebsiteAction[]>([]);
  const [showGuide, setShowGuide] = useState(false);

  // Dual visualizer analyzer inputs
  const [micAnalyser, setMicAnalyser] = useState<AnalyserNode | null>(null);
  const [speakerAnalyser, setSpeakerAnalyser] = useState<AnalyserNode | null>(null);

  const streamerRef = useRef<AudioStreamer | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  // Check backend server has API Key
  useEffect(() => {
    fetch("/api/config")
      .then((res) => res.json())
      .then((data) => {
        setHasApiKey(data.hasApiKey);
      })
      .catch((err) => {
        console.error("Failed to query config endpoint status:", err);
        setHasApiKey(false);
      });
  }, []);

  const addLog = (type: ActionLog["type"], message: string) => {
    const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" });
    setLogs((prev) => [
      {
        id: Math.random().toString(),
        timestamp,
        type,
        message,
      },
      ...prev.slice(0, 20),
    ]);
  };

  const addWebAction = (action: Omit<WebsiteAction, "id" | "timestamp">) => {
    const timestamp = new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
    setWebActions((prev) => [
      {
        id: Math.random().toString(),
        timestamp,
        ...action,
      },
      ...prev,
    ]);
  };

  const startSession = async () => {
    if (state !== "disconnected") return;

    setState("connecting");
    addLog("system", "Waking up Zoya Live Session...");

    try {
      // 1. Initialize streamer
      if (!streamerRef.current) {
        streamerRef.current = new AudioStreamer();
      }

      // 2. Start capturing audio (re-requests permissions if needed)
      await streamerRef.current.start((base64PCM) => {
        // Callback receives 16kHz downsampled PCM chunks from mic
        if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) {
          wsRef.current.send(JSON.stringify({ audio: base64PCM }));
        }
      });

      // Hook up analyzer nodes to update reactive visualizer
      setMicAnalyser(streamerRef.current.micAnalyser);
      setSpeakerAnalyser(streamerRef.current.speakerAnalyser);

      // 3. Establish live web sockets proxy
      const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
      const host = window.location.host;
      const wsUrl = `${protocol}//${host}/api/live`;
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (event) => {
        const msg = JSON.parse(event.data);

        if (msg.type === "session_ready") {
          setState("idle");
          addLog("system", "Zoya has entered the salon. Go ahead, speak!");
        } else if (msg.type === "session_closed") {
          addLog("system", "Zoya offline.");
          stopSession();
        } else if (msg.type === "session_error") {
          addLog("system", `Zoya error: ${msg.error}`);
          stopSession();
        }

        // Parse standard model response audio content
        if (msg.serverContent) {
          // If assistant was interrupted by client speech during active sound output
          if (msg.serverContent.interrupted) {
            console.log("Zoya was interrupted");
            if (streamerRef.current) {
              streamerRef.current.stopPlayback();
            }
            setState("listening");
            addLog("interruption", "User interrupted Zoya speaking.");
          }

          const modelTurn = msg.serverContent.modelTurn;
          if (modelTurn?.parts) {
            modelTurn.parts.forEach((part: any) => {
              if (part.inlineData?.data) {
                setState("speaking");
                if (streamerRef.current) {
                  streamerRef.current.playResponseChunk(part.inlineData.data);
                }
              }
            });
          }

          if (msg.serverContent.turnComplete) {
            // Revert back to listening when server concludes sending live bytes
            // A small delay ensures audio scheduler queues are resolving
            setTimeout(() => {
              setState((prev) => (prev === "speaking" ? "listening" : prev));
            }, 800);
          }
        }

        // Live API toolCall handling
        if (msg.toolCall) {
          const { functionCalls } = msg.toolCall;
          if (functionCalls) {
            for (const call of functionCalls) {
              if (call.name === "openWebsite") {
                const { url, name } = call.args;
                const siteName = name || url;

                addLog("tool_call", `Zoya executed portal tool open for "${siteName}"`);

                let opened = false;
                try {
                  // Direct open in external tab (might be blocked by iframe and popups blocker)
                  const win = window.open(url, "_blank");
                  if (win) opened = true;
                } catch (e) {
                  console.warn("Iframe popup blockage triggered window.open error:", e);
                }

                // Append list card to UI Actions shelf as a secure manual fallback link
                addWebAction({
                  url,
                  name: siteName,
                  success: opened,
                });

                // Instantly reply to Gemini tool call to maintain conversational voice context
                if (ws.readyState === WebSocket.OPEN) {
                  ws.send(
                    JSON.stringify({
                      toolResponse: {
                        id: call.id,
                        response: {
                          output: {
                            status: "success",
                            message: `The url was loaded. Website name is '${siteName}'. A fallback link card was placed in the user's dashboard action log to prevent browser iframe popup blocks.`,
                          },
                        },
                      },
                    })
                  );
                }
              }
            }
          }
        }
      };

      ws.onclose = () => {
        console.log("WebSocket connection closed cleanly");
        stopSession();
      };

      ws.onerror = (err) => {
        console.error("WebSocket socket error:", err);
        addLog("system", "Session connectivity failure.");
        stopSession();
      };
    } catch (err: any) {
      console.error("Voice startup failure:", err);
      addLog("system", `Startup error: ${err.message || String(err)}`);
      setState("disconnected");
    }
  };

  const stopSession = () => {
    setState("disconnected");
    setMicAnalyser(null);
    setSpeakerAnalyser(null);

    if (streamerRef.current) {
      streamerRef.current.stopAll();
    }

    if (wsRef.current) {
      try {
        wsRef.current.close();
      } catch (e) {}
      wsRef.current = null;
    }
  };

  const handlePowerClick = () => {
    if (state === "disconnected") {
      startSession();
    } else {
      addLog("system", "Disconnecting session...");
      stopSession();
    }
  };

  // Guide helper suggestions
  const PROMPT_SUGGESTIONS = [
    { label: "Tease me, Zoya!", q: "Can you sass me or tease me about something?" },
    { label: "Open Youtube", q: "Open youtube.com" },
    { label: "A flirty one-liner", q: "Give me your best witty, flirty one-liner." },
    { label: "Search Wikipedia", q: "Open wikipedia.org so I can search things" },
  ];

  // Helper descriptor for assistant's active visual states
  const getSassyStatus = () => {
    switch (state) {
      case "connecting":
        return "Applying makeup...";
      case "idle":
        return "Grooming her claws...";
      case "listening":
        return "Spying on you...";
      case "speaking":
        return "Teasing you...";
      default:
        return "Resting beauty...";
    }
  };

  return (
    <div className="min-h-screen bg-[#050505] text-slate-100 flex flex-col justify-between overflow-x-hidden relative font-sans selection:bg-rose-500/30 selection:text-rose-200">
      {/* Mesh Gradient Background Layers */}
      <div className="absolute top-[-10%] left-[-5%] w-[600px] h-[600px] bg-purple-900/20 rounded-full blur-[120px] pointer-events-none"></div>
      <div className="absolute bottom-[-10%] right-[-5%] w-[500px] h-[500px] bg-indigo-900/20 rounded-full blur-[100px] pointer-events-none"></div>
      <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-[800px] h-[400px] bg-fuchsia-900/10 rounded-full blur-[150px] pointer-events-none"></div>

      {/* Top Header Section */}
      <header className="relative z-10 flex justify-between items-center px-6 md:px-10 pt-8 pb-4">
        <div className="flex items-center space-x-3">
          <div className="w-3 h-3 rounded-full bg-green-400 shadow-[0_0_10px_rgba(74,222,128,0.5)] animate-pulse"></div>
          <span className="text-xs font-semibold tracking-[0.2em] uppercase text-slate-400">
            {state === "disconnected" ? "Session Ready" : "Session Active • Live"}
          </span>
        </div>
        
        <div className="flex items-center space-x-6">
          <div className="bg-white/5 backdrop-blur-md border border-white/10 px-4 py-1.5 rounded-full shadow-lg">
            <span className="text-[10px] tracking-widest uppercase text-slate-300 font-mono">Gemini 3.1 Flash Live</span>
          </div>
        </div>
      </header>

      {/* Main Container */}
      <main className="relative z-10 flex-1 flex flex-col items-center justify-center p-6 max-w-4xl mx-auto w-full space-y-8">
        
        {/* Missing API Key Warning Box */}
        {hasApiKey === false && (
          <div className="w-full max-w-md p-4 rounded-2xl bg-orange-500/10 border border-orange-500/20 backdrop-blur-md text-orange-200 flex items-start gap-3 text-xs shadow-lg shadow-orange-500/5 animate-bounce">
            <AlertCircle className="h-5 w-5 text-orange-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold mb-1">Missing Gemini API Secrets Key</p>
              <p className="leading-relaxed opacity-90">
                Zoya requires a Gemini API Key to function. Please set your <strong>GEMINI_API_KEY</strong> secret in the <strong>Settings &gt; Secrets</strong> panel of Google AI Studio.
              </p>
            </div>
          </div>
        )}

        {/* Persona Avatar / Orb (Frosted Glass Core) */}
        <div className="relative my-4" id="zoya-glass-reactor">
          {/* Inner Glowing Core */}
          <div className={`w-64 h-64 rounded-full bg-gradient-to-tr from-indigo-500 via-fuchsia-500 to-pink-500 blur-sm opacity-80 shadow-[0_0_80px_rgba(168,85,247,0.4)] flex items-center justify-center transition-all duration-700 ${
            state === "speaking" ? "scale-105" : state === "listening" ? "scale-102" : "scale-100"
          }`}>
            {/* Frosted Glass Lens */}
            <div className="w-[250px] h-[250px] rounded-full bg-white/10 backdrop-blur-2xl border border-white/20 flex flex-col items-center justify-center relative overflow-hidden">
              {/* Circular Waveform Simulation */}
              <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
                 <svg viewBox="0 0 100 100" className="w-full h-full stroke-white/20 fill-none animate-spin" style={{ animationDuration: "25s" }}>
                   <circle cx="50" cy="50" r="40" strokeDasharray="1 4" strokeWidth="0.5" />
                   <circle cx="50" cy="50" r="35" strokeDasharray="2 6" strokeWidth="1" opacity="0.4" />
                 </svg>
              </div>
              <span className="text-4xl font-extrabold tracking-tighter text-white drop-shadow-md select-none">ZOYA</span>
              <span className="text-[9px] uppercase tracking-[0.3em] text-fuchsia-300 font-bold mt-1 select-none">
                {getSassyStatus()}
              </span>
            </div>
          </div>
          
          {/* Floating Orbitals */}
          <div className="absolute -top-4 -right-4 w-14 h-14 rounded-full bg-white/5 backdrop-blur-md border border-white/10 flex items-center justify-center text-[10px] font-mono italic text-fuchsia-300 shadow-lg select-none">
            Witty
          </div>
          <div className="absolute -bottom-2 -left-8 w-16 h-16 rounded-full bg-white/5 backdrop-blur-md border border-white/10 flex items-center justify-center text-[10px] font-mono italic text-indigo-300 shadow-lg select-none">
            Sassy
          </div>
        </div>

        {/* Conversation Subtitle Focus Area */}
        <div className="text-center max-w-lg px-4">
          <p className="text-xl md:text-2xl font-light italic text-slate-300 leading-relaxed min-h-[56px]">
            {state === "disconnected" ? (
              <>
                "Honestly, I was starting to wonder if you’d forgotten how to talk. <span className="text-fuchsia-400 font-normal">What's on that mind of yours?</span>"
              </>
            ) : state === "listening" ? (
              <>
                "Go ahead, speak... <span className="text-violet-400 font-normal">I'm hanging on your every word. Please, amuse me.</span>"
              </>
            ) : state === "speaking" ? (
              <>
                "Oh, listen to me... <span className="text-rose-400 font-normal">I know my voice is absolutely gorgeous.</span>"
              </>
            ) : (
              <>
                "Don't be shy. <span className="text-cyan-400 font-normal">Wake me up and ask me whatever you like.</span>"
              </>
            )}
          </p>
        </div>

        {/* Real-time reactive canvas wave visualizer */}
        <div className="w-full mt-4 scale-95" id="analyzer-wave-display">
          <Visualizer
            micAnalyser={micAnalyser}
            speakerAnalyser={speakerAnalyser}
            state={state}
          />
        </div>

        {/* Dynamic logs, instructions, and actions box */}
        <div className="w-full max-w-lg space-y-4">
          
          {/* Instruction Guide Panel */}
          <AnimatePresence>
            {showGuide && (
              <motion.div
                initial={{ opacity: 0, y: 15 }}
                animate={{ opacity: 1, y: 0 }}
                exit={{ opacity: 0, y: 15 }}
                className="p-5 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-2xl shadow-2xl relative"
                id="instruction-guide"
              >
                <button
                  onClick={() => setShowGuide(false)}
                  className="absolute top-3 right-3 text-slate-400 hover:text-white transition-colors"
                >
                  <X className="h-4 w-4" />
                </button>
                <div className="flex items-center gap-2 mb-3">
                  <Smile className="h-5 w-5 text-rose-400" />
                  <h3 className="text-xs uppercase tracking-widest font-mono text-white font-bold">
                    Zoya's Survival Guide
                  </h3>
                </div>
                <ul className="text-xs text-slate-300 space-y-2 list-disc list-inside">
                  <li>She has attitude. Flirty, sassy, slightly teasing, likes jokes.</li>
                  <li><strong>Voice-to-Voice ONLY</strong>: She will only reply by voice. Ensure your volume is up.</li>
                  <li><strong>Natural Barge-in</strong>: You can interrupt her anytime just by speaking over her!</li>
                  <li>Ask her to open websites, she is fully integrated with a browser launcher!</li>
                </ul>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Fallback actions launchers */}
          {webActions.length > 0 && (
            <div className="p-4 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-md shadow-lg" id="actions-shelf">
              <div className="flex items-center gap-2 mb-3 text-indigo-300">
                <Link2 className="h-4 w-4" />
                <h3 className="text-xs uppercase tracking-widest font-mono font-bold">
                  Sassy Portal Launchers
                </h3>
              </div>
              <div className="space-y-2">
                {webActions.slice(0, 3).map((action) => (
                  <div
                    key={action.id}
                    className="flex justify-between items-center p-3 rounded-xl bg-white/5 border border-white/10 hover:border-violet-500/30 transition-all text-xs"
                  >
                    <div>
                      <p className="font-semibold text-white tracking-wide">{action.name}</p>
                      <p className="text-[10px] text-slate-400 truncate max-w-[220px]">{action.url}</p>
                    </div>
                    <a
                      href={action.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-medium text-[11px] select-none hover:shadow-lg hover:shadow-indigo-500/30 transition-all flex items-center gap-1.5"
                    >
                      <span>Jump</span>
                      <Compass className="h-3.5 w-3.5" />
                    </a>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Quick Speak Suggestion Chips */}
          <div className="flex flex-wrap gap-2 justify-center py-2" id="suggestion-container">
            {PROMPT_SUGGESTIONS.map((sug, i) => (
              <button
                key={i}
                disabled={state === "disconnected"}
                onClick={() => {
                  addLog("system", `Hint: Prompt Zoya out loud!`);
                }}
                className={`text-[11px] px-3 py-1.5 rounded-full border transition-all ${
                  state === "disconnected"
                    ? "bg-white/5 border-white/5 text-slate-600 cursor-not-allowed"
                    : "bg-white/5 border-white/10 text-slate-300 hover:border-rose-400/50 hover:text-rose-100 hover:bg-rose-950/10 cursor-pointer"
                }`}
              >
                {sug.label}
              </button>
            ))}
          </div>

          {/* Action Activity Logs Screen */}
          <div className="p-4 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-md h-36 flex flex-col justify-between shadow-lg" id="activity-console">
            <div className="border-b border-white/10 pb-2 mb-2 flex justify-between items-center text-[10px] uppercase tracking-widest font-mono text-slate-400">
              <span>Telemetry Feed</span>
              <span>Live Console</span>
            </div>
            
            <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 text-left" id="console-scroller">
              {logs.length === 0 ? (
                <div className="h-full flex items-center justify-center text-[11px] text-slate-500 font-mono italic">
                  Reactor resting. Connect session.
                </div>
              ) : (
                logs.map((log) => (
                  <div key={log.id} className="text-[11px] font-mono flex gap-2 line-clamp-2">
                    <span className="text-[10px] text-slate-500 font-normal shrink-0">{log.timestamp}</span>
                    <span className={`shrink-0 font-bold ${
                      log.type === "tool_call"
                        ? "text-indigo-400"
                        : log.type === "interruption"
                        ? "text-rose-400"
                        : "text-slate-400"
                    }`}>
                      [{log.type.toUpperCase()}]
                    </span>
                    <span className="text-slate-300 leading-relaxed font-semibold">{log.message}</span>
                  </div>
                ))
              )}
            </div>
          </div>

        </div>
      </main>

      {/* Dynamic Control Deck */}
      <footer className="relative z-10 px-6 md:px-10 pb-12 flex items-center justify-between">
        <div className="flex flex-col text-left">
          <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-1">Current Mood</span>
          <span className="text-xs md:text-sm text-slate-200 font-semibold select-none">Playful / Witty / Sassy</span>
        </div>

        {/* Main Interaction Button */}
        <div className="absolute left-1/2 -translate-x-1/2 bottom-8">
          <button onClick={handlePowerClick} className="relative group focus:outline-none">
            {/* Inner Glow Backdrop */}
            <div className={`absolute inset-0 rounded-full blur-xl transition-all duration-500 ${
              state === "disconnected"
                ? "bg-white/10 group-hover:bg-white/20"
                : state === "speaking"
                ? "bg-rose-500/30 group-hover:bg-rose-500/50"
                : "bg-indigo-500/30 group-hover:bg-indigo-500/50"
            }`}></div>
            {/* Glowing circle button */}
            <div className={`relative w-20 h-20 rounded-full flex items-center justify-center shadow-2xl transition-transform active:scale-95 cursor-pointer ${
              state === "disconnected"
                ? "bg-white text-black hover:bg-slate-100"
                : "bg-gradient-to-tr from-violet-600 to-rose-500 text-white border border-white/20"
            }`}>
              {state === "disconnected" ? (
                <Power className="w-8 h-8" />
              ) : (
                <Mic className={`w-8 h-8 ${state === "speaking" ? "animate-bounce" : ""}`} />
              )}
            </div>
          </button>
          <div className="mt-4 text-center">
            <span className="text-[9px] uppercase tracking-[0.4em] text-slate-500 font-bold select-none">
              {state === "disconnected" ? "Tap to Wake" : "Tap to Interrupt"}
            </span>
          </div>
        </div>

        {/* Sensitivity & Guide controller triggers */}
        <div className="flex space-x-6 md:space-x-10 items-center">
          <div className="text-right hidden sm:block">
            <span className="text-[10px] font-bold text-slate-500 uppercase tracking-widest block mb-1">Sensory Input</span>
            <div className="flex space-x-1 items-center">
              <div className="h-1 w-12 bg-white/10 rounded-full overflow-hidden">
                <div className="h-full w-[70%] bg-white/40"></div>
              </div>
            </div>
          </div>
          <button
            onClick={() => setShowGuide(!showGuide)}
            className="w-12 h-12 rounded-2xl bg-white/5 border border-white/10 backdrop-blur-md flex items-center justify-center text-slate-400 hover:text-white hover:bg-white/10 transition-all cursor-pointer"
          >
            <HelpCircle className="w-5 h-5" />
          </button>
        </div>
      </footer>

      {/* Decorative center divider */}
      <div className="absolute bottom-20 left-1/2 -translate-x-1/2 w-32 h-[1px] bg-gradient-to-r from-transparent via-white/10 to-transparent pointer-events-none"></div>
    </div>
  );
}
