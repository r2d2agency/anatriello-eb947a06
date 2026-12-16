import { useState, useRef, useEffect, useCallback } from "react";
import { Button } from "@/components/ui/button";
import { Play, Pause, Loader2, Volume2, FileText } from "lucide-react";
import { cn } from "@/lib/utils";
import { toast } from "sonner";
import { API_URL, getAuthToken } from "@/lib/api";

interface AudioPlayerProps {
  src: string;
  mimetype?: string;
  className?: string;
  isFromMe?: boolean;
  messageId?: string;
  savedTranscript?: string | null;
  /** O arquivo não abriu (link vencido, por exemplo) */
  onUnavailable?: () => void;
}

export function AudioPlayer({ src, mimetype, className, isFromMe, messageId, savedTranscript, onUnavailable }: AudioPlayerProps) {
  const onUnavailableRef = useRef(onUnavailable);
  onUnavailableRef.current = onUnavailable;
  const audioRef = useRef<HTMLAudioElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const animationRef = useRef<number>();
  const audioContextRef = useRef<AudioContext>();
  const analyserRef = useRef<AnalyserNode>();
  const sourceRef = useRef<MediaElementAudioSourceNode>();
  
  const [isPlaying, setIsPlaying] = useState(false);
  const [isLoading, setIsLoading] = useState(false);
  const [hasError, setHasError] = useState(false);
  const [duration, setDuration] = useState(0);
  const [currentTime, setCurrentTime] = useState(0);
  const [waveformData, setWaveformData] = useState<number[]>([]);
  const [transcript, setTranscript] = useState<string | null>(savedTranscript || null);
  const [showTranscript, setShowTranscript] = useState(!!savedTranscript);

  // Server-side transcription state
  const [isTranscribing, setIsTranscribing] = useState(false);

  const formatTime = (time: number) => {
    if (!isFinite(time) || isNaN(time)) return "0:00";
    const minutes = Math.floor(time / 60);
    const seconds = Math.floor(time % 60);
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  };

  // Generate static waveform bars
  useEffect(() => {
    const bars = Array.from({ length: 30 }, () => Math.random() * 0.6 + 0.2);
    setWaveformData(bars);
  }, [src]);

  // Draw waveform with requestAnimationFrame for smooth updates
  const drawWaveform = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas || waveformData.length === 0) return;

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = window.devicePixelRatio || 1;
    const rect = canvas.getBoundingClientRect();
    
    // Only resize if dimensions changed
    if (canvas.width !== rect.width * dpr || canvas.height !== rect.height * dpr) {
      canvas.width = rect.width * dpr;
      canvas.height = rect.height * dpr;
    }
    
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.scale(dpr, dpr);

    const width = rect.width;
    const height = rect.height;
    
    if (width === 0 || height === 0) return;
    
    const barCount = waveformData.length;
    const totalGaps = (barCount - 1) * 2;
    const barWidth = Math.max(2, (width - totalGaps) / barCount);
    const gap = 2;

    ctx.clearRect(0, 0, width, height);

    const progress = duration > 0 ? currentTime / duration : 0;

    waveformData.forEach((level, i) => {
      const x = i * (barWidth + gap);
      const barHeight = Math.max(4, level * (height * 0.8));
      const y = (height - barHeight) / 2;

      // Calculate if this bar is before or after the progress point
      const barProgress = (i + 0.5) / barCount; // center of bar
      const isPlayed = barProgress <= progress;

      // Color based on progress
      if (isPlayed) {
        ctx.fillStyle = isFromMe 
          ? 'rgba(255, 255, 255, 0.95)' 
          : '#2563eb'; // primary blue
      } else {
        ctx.fillStyle = isFromMe 
          ? 'rgba(255, 255, 255, 0.35)' 
          : 'rgba(37, 99, 235, 0.35)'; // primary blue with opacity
      }

      ctx.beginPath();
      ctx.roundRect(x, y, barWidth, barHeight, 1);
      ctx.fill();
    });
  }, [waveformData, currentTime, duration, isFromMe]);

  // Redraw on every relevant change
  useEffect(() => {
    const animationId = requestAnimationFrame(drawWaveform);
    return () => cancelAnimationFrame(animationId);
  }, [drawWaveform, currentTime]);

  // Audio event handlers
  useEffect(() => {
    const audio = audioRef.current;
    if (!audio) return;

    setIsPlaying(false);
    setIsLoading(false);
    setHasError(false);
    setDuration(0);
    setCurrentTime(0);

    const handleLoadedMetadata = () => {
      setDuration(audio.duration);
      setIsLoading(false);
      setHasError(false);
    };

    const handleTimeUpdate = () => {
      setCurrentTime(audio.currentTime);
    };

    const handleEnded = () => {
      setIsPlaying(false);
      setCurrentTime(0);
    };

    const handleError = () => {
      setIsLoading(false);
      setHasError(true);
      onUnavailableRef.current?.();
    };

    const handleCanPlay = () => {
      setIsLoading(false);
    };

    const handleWaiting = () => {
      setIsLoading(true);
    };

    audio.addEventListener('loadedmetadata', handleLoadedMetadata);
    audio.addEventListener('timeupdate', handleTimeUpdate);
    audio.addEventListener('ended', handleEnded);
    audio.addEventListener('error', handleError);
    audio.addEventListener('canplay', handleCanPlay);
    audio.addEventListener('waiting', handleWaiting);

    return () => {
      audio.removeEventListener('loadedmetadata', handleLoadedMetadata);
      audio.removeEventListener('timeupdate', handleTimeUpdate);
      audio.removeEventListener('ended', handleEnded);
      audio.removeEventListener('error', handleError);
      audio.removeEventListener('canplay', handleCanPlay);
      audio.removeEventListener('waiting', handleWaiting);
    };
  }, [src]);

  const togglePlay = async () => {
    const audio = audioRef.current;
    if (!audio) return;

    try {
      if (isPlaying) {
        audio.pause();
        setIsPlaying(false);
      } else {
        setIsLoading(true);
        if (audio.currentSrc !== src) {
          audio.load();
        }
        await audio.play();
        setIsPlaying(true);
      }
    } catch (error) {
      console.error('Play error:', error);
      setHasError(true);
    }
  };

  const handleSeek = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const audio = audioRef.current;
    const canvas = canvasRef.current;
    if (!audio || !canvas || !duration) return;

    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const percentage = x / rect.width;
    audio.currentTime = percentage * duration;
  };

  // Transcribe audio using backend AI
  const transcribeAudio = async () => {
    setIsTranscribing(true);
    try {
      // Fetch audio file as blob
      const audioResponse = await fetch(src);
      if (!audioResponse.ok) throw new Error('Erro ao baixar áudio');
      const audioBlob = await audioResponse.blob();

      const formData = new FormData();
      const ext = audioBlob.type.includes('webm') ? 'webm' : 'ogg';
      formData.append('audio', audioBlob, `audio.${ext}`);
      if (messageId) formData.append('messageId', messageId);

      const token = getAuthToken();
      const res = await fetch(`${API_URL}/api/transcribe-audio`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: formData,
      });

      if (!res.ok) {
        const errData = await res.json().catch(() => ({}));
        throw new Error(errData.error || 'Erro ao transcrever áudio');
      }

      const data = await res.json();
      const result = data.transcript?.trim();

      if (result && result !== '[Áudio inaudível]') {
        setTranscript(result);
        setShowTranscript(true);
        toast.success("Transcrição concluída!");
      } else {
        toast.error("Não foi possível transcrever o áudio");
      }
    } catch (error) {
      console.error('Transcription error:', error);
      toast.error(error instanceof Error ? error.message : "Erro ao transcrever áudio");
    } finally {
      setIsTranscribing(false);
    }
  };

  if (hasError) {
    return (
      <div className={cn(
        "flex items-center gap-2 p-3 rounded-lg",
        isFromMe ? "bg-primary-foreground/10" : "bg-muted",
        className
      )}>
        <Volume2 className="h-5 w-5 opacity-50" />
        <span className="text-sm opacity-70">Áudio não disponível</span>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-1">
      <div className={cn(
        "flex items-center gap-2 p-2 rounded-lg min-w-[200px] max-w-[300px]",
        isFromMe ? "bg-primary-foreground/10" : "bg-background/50",
        className
      )}>
        {/* Hidden audio element */}
        <audio
          ref={audioRef}
          src={src}
          preload="none"
          crossOrigin="anonymous"
        />

        {/* Play/Pause button */}
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "h-9 w-9 rounded-full flex-shrink-0",
            isFromMe 
              ? "bg-primary-foreground/20 hover:bg-primary-foreground/30 text-primary-foreground" 
              : "bg-primary/20 hover:bg-primary/30 text-primary"
          )}
          onClick={togglePlay}
          disabled={isLoading}
        >
          {isLoading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : isPlaying ? (
            <Pause className="h-4 w-4" />
          ) : (
            <Play className="h-4 w-4 ml-0.5" />
          )}
        </Button>

        {/* Waveform and time */}
        <div className="flex-1 min-w-0">
          <canvas
            ref={canvasRef}
            className="w-full h-7 cursor-pointer"
            onClick={handleSeek}
          />
          <div className={cn(
            "text-[10px] mt-0.5",
            isFromMe ? "text-primary-foreground/70" : "text-muted-foreground"
          )}>
            {formatTime(currentTime)} / {formatTime(duration)}
          </div>
        </div>

        {/* Transcribe button */}
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "h-8 w-8 rounded-full flex-shrink-0",
            isFromMe 
              ? "bg-primary-foreground/20 hover:bg-primary-foreground/30 text-primary-foreground" 
              : "bg-muted hover:bg-muted/80 text-muted-foreground"
          )}
          onClick={transcribeAudio}
          disabled={isTranscribing || isLoading}
          title="Transcrever áudio"
        >
          {isTranscribing ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <FileText className="h-4 w-4" />
          )}
        </Button>
      </div>

      {/* Transcribing indicator */}
      {isTranscribing && (
        <div className={cn(
          "flex items-center gap-2 px-2 py-1 text-xs",
          isFromMe ? "text-primary-foreground/70" : "text-muted-foreground"
        )}>
          <Loader2 className="h-3 w-3 animate-spin" />
          <span>Transcrevendo...</span>
        </div>
      )}

      {/* Transcript display */}
      {showTranscript && transcript && (
        <div className={cn(
          "text-xs p-2 rounded-lg max-w-[300px]",
          isFromMe 
            ? "bg-primary-foreground/10 text-primary-foreground" 
            : "bg-muted text-foreground"
        )}>
          <div className="flex items-center justify-between mb-1">
            <span className="font-medium text-[10px] uppercase opacity-70">Transcrição</span>
            <button 
              onClick={() => setShowTranscript(false)}
              className="text-[10px] opacity-50 hover:opacity-100"
            >
              ✕
            </button>
          </div>
          <p className="whitespace-pre-wrap">{transcript}</p>
        </div>
      )}
    </div>
  );
}
