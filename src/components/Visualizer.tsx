import { useEffect, useRef } from "react";
import { AssistState } from "../types";

interface VisualizerProps {
  micAnalyser: AnalyserNode | null;
  speakerAnalyser: AnalyserNode | null;
  state: AssistState;
}

export default function Visualizer({ micAnalyser, speakerAnalyser, state }: VisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;

    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    let animationId: number;
    let phase = 0;

    // Resize observer to handle standard responsive canvas layout
    const resizeCanvas = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
      ctx.scale(dpr, dpr);
    };

    resizeCanvas();
    window.addEventListener("resize", resizeCanvas);

    // Audio frequency buffers
    const bufferLength = 128;
    const dataArray = new Uint8Array(bufferLength);

    const draw = () => {
      animationId = requestAnimationFrame(draw);

      const width = canvas.width / (window.devicePixelRatio || 1);
      const height = canvas.height / (window.devicePixelRatio || 1);

      ctx.clearRect(0, 0, width, height);

      // Select proper analyzer based on active voice state
      let activeAnalyser: AnalyserNode | null = null;
      if (state === "listening" && micAnalyser) {
        activeAnalyser = micAnalyser;
      } else if (state === "speaking" && speakerAnalyser) {
        activeAnalyser = speakerAnalyser;
      }

      let signalPower = 0;
      if (activeAnalyser) {
        activeAnalyser.getByteFrequencyData(dataArray);
        // Calculate average volume/power of frequencies
        let sum = 0;
        for (let i = 0; i < bufferLength; i++) {
          sum += dataArray[i];
        }
        signalPower = sum / bufferLength;
      }

      // Smooth phase progression
      phase += state === "connecting" ? 0.15 : 0.05;

      ctx.save();
      ctx.globalCompositeOperation = "screen";

      // Customize visual theme colors based on assistant status
      let themeColor = "rgba(100, 116, 139, 0.4)"; // Slate/Disconnected
      let glowColor = "rgba(148, 163, 184, 0.2)";

      if (state === "connecting") {
        themeColor = "rgba(224, 242, 254, 0.8)"; // Ice Blue
        glowColor = "rgba(14, 165, 233, 0.5)";
      } else if (state === "listening") {
        themeColor = "rgba(167, 139, 250, 0.9)"; // Violet
        glowColor = "rgba(139, 92, 246, 0.6)";
      } else if (state === "speaking") {
        themeColor = "rgba(244, 63, 94, 0.9)"; // Rose Candy Sassy Pink
        glowColor = "rgba(225, 29, 72, 0.7)";
      } else if (state === "idle") {
        themeColor = "rgba(56, 189, 248, 0.7)"; // Cyan
        glowColor = "rgba(6, 182, 212, 0.4)";
      }

      // Draw multilayer glow waves
      const numWaves = state === "disconnected" ? 1 : 3;
      const midY = height / 2;

      for (let w = 0; w < numWaves; w++) {
        ctx.beginPath();
        ctx.lineWidth = w === 0 ? 3 : 1.5;
        ctx.strokeStyle = w === 0 ? themeColor : glowColor;
        ctx.shadowColor = glowColor;
        ctx.shadowBlur = w === 0 ? 15 : 5;

        const amplitudeModifier = 1 + w * 0.4;
        const waveSpeed = 0.005 + w * 0.002;

        for (let x = 0; x < width; x++) {
          const normalizedX = x / width;
          // Apply sinusoidal scaling so wave tapers off beautifully at both left and right screen borders
          const boundScale = Math.sin(normalizedX * Math.PI);

          // Fundamental sinusoidal oscillation
          let value = Math.sin(normalizedX * Math.PI * 2.5 * amplitudeModifier + phase + w) * 15;

          // Process real microphone or spoken feedback
          if (activeAnalyser && signalPower > 0) {
            // Sample indexes mapping
            const dataIdx = Math.floor(normalizedX * bufferLength);
            const freqVal = dataArray[dataIdx] || 0;
            // Modulate height based on real frequency band values and bounds
            value += (freqVal / 255) * 45 * Math.sin(normalizedX * Math.PI * 6 + phase);
          } else if (state === "connecting") {
            // Faster pulsing ripple in connecting state
            value = Math.sin(normalizedX * Math.PI * 4 + phase * 2.5) * 8;
          } else if (state === "idle") {
            // Serene fluid steady breathing rhythm
            value = Math.sin(normalizedX * Math.PI * 2 + phase) * 6;
          }

          const y = midY + value * boundScale;
          if (x === 0) {
            ctx.moveTo(x, y);
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }

      ctx.restore();
    };

    draw();

    return () => {
      cancelAnimationFrame(animationId);
      window.removeEventListener("resize", resizeCanvas);
    };
  }, [micAnalyser, speakerAnalyser, state]);

  return (
    <div className="w-full h-40 max-w-lg mx-auto relative overflow-hidden" id="canvas-wrapper">
      <canvas ref={canvasRef} className="w-full h-full block" />
    </div>
  );
}
