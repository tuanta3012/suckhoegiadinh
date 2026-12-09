import { Capacitor } from '@capacitor/core';
import { GoogleGenAI, Modality, type LiveServerMessage } from '@google/genai';
import { buildApiUrl } from './apiConfig';
import { readApiJson } from './apiResponse';
import { cleanErrorMessage } from './geminiErrorMessages';
import { getOrCreateSharedGeminiRequestContext } from './geminiRequestContext';
import { getSharedGeminiKeysForRequest } from './geminiSharedResources';
import {
  describeGeminiError,
  recordLiveProjectFailure,
  researchHealthQuestionWithPool,
} from './geminiUnifiedExecutor';
import { getFirebaseIdToken } from './googleDriveService';
import type { HealthAssistantCitation } from './healthAssistantContext';
import { aiTraceStore } from './aiTraceLogger';
import {
  buildHealthVoiceSystemInstruction,
  buildVoiceLookupRecoveryPrompt,
  DEFAULT_GEMINI_LIVE_VOICE_NAME,
  doesAssistantTextClaimNoData,
  GEMINI_LIVE_VOICE_MODEL,
  HEALTH_VOICE_TOOL_DECLARATIONS,
  mergeVoiceTranscriptFragment,
  resolveValidatedLiveVoiceName,
  type VoiceConnectionState,
  type VoiceMicMode,
  type VoiceSessionContextPayload,
  type VoiceTransportMode,
} from './healthVoiceAssistant';

const INPUT_TARGET_SAMPLE_RATE = 16_000;
const OUTPUT_SAMPLE_RATE = 24_000;

export function isApkLiveRuntime(): boolean {
  return (
    Capacitor.isNativePlatform() ||
    import.meta.env.VITE_APP_MODE === 'apk' ||
    import.meta.env.VITE_APP_MODE === 'play'
  );
}

export function buildLiveWebSocketUrl(endpointPath: string, originFallback?: string): string {
  const httpUrl = buildApiUrl(endpointPath);
  if (/^https?:\/\//i.test(httpUrl)) {
    return httpUrl.replace(/^http/i, 'ws');
  }
  const baseOrigin =
    originFallback || (typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000');
  const wsOrigin = baseOrigin.replace(/^http/i, 'ws').replace(/\/+$/, '');
  const cleanPath = httpUrl.startsWith('/') ? httpUrl : `/${httpUrl}`;
  return `${wsOrigin}${cleanPath}`;
}

export function downsampleFloat32To16k(
  samples: Float32Array,
  inputSampleRate: number,
): Float32Array {
  if (!Number.isFinite(inputSampleRate) || inputSampleRate <= 0 || inputSampleRate === INPUT_TARGET_SAMPLE_RATE) {
    return samples;
  }
  const ratio = inputSampleRate / INPUT_TARGET_SAMPLE_RATE;
  const outputLength = Math.max(1, Math.round(samples.length / ratio));
  const result = new Float32Array(outputLength);
  for (let i = 0; i < outputLength; i++) {
    const srcIndex = i * ratio;
    const lower = Math.floor(srcIndex);
    const upper = Math.min(samples.length - 1, lower + 1);
    const fraction = srcIndex - lower;
    result[i] = samples[lower] * (1 - fraction) + samples[upper] * fraction;
  }
  return result;
}

export function float32PcmToBase64(samples: Float32Array): string {
  const buffer = new ArrayBuffer(samples.length * 2);
  const view = new DataView(buffer);
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(i * 2, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }
  const bytes = new Uint8Array(buffer);
  let binary = '';
  const chunkSize = 8192;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize));
  }
  return btoa(binary);
}

export function base64Pcm16ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const length = binary.length - (binary.length % 2);
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const view = new DataView(bytes.buffer);
  const output = new Float32Array(length / 2);
  for (let i = 0; i < output.length; i++) {
    output[i] = view.getInt16(i * 2, true) / 32768;
  }
  return output;
}

export function computeAudioRms(samples: Float32Array): number {
  if (samples.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < samples.length; i++) {
    sum += samples[i] * samples[i];
  }
  return Math.min(1, Math.sqrt(sum / samples.length) * 3.5);
}

export interface VoiceTurnLookupTracker {
  recordInput: (fragment: string) => void;
  recordOutput: (fragment: string) => void;
  markLookupCalled: () => void;
  markInterrupted: () => void;
  consumeTurnCompletion: () => {
    shouldRecover: boolean;
    question: string;
    answer: string;
  };
  reset: () => void;
}

export function createVoiceTurnLookupTracker(): VoiceTurnLookupTracker {
  let turnUserTranscript = '';
  let turnOutputTranscript = '';
  let turnOutputStarted = false;
  let lookupCalledThisTurn = false;
  let recoveryAttemptedThisTurn = false;

  return {
    recordInput: (fragment: string) => {
      if (!fragment) return;
      if (turnOutputStarted) {
        turnOutputStarted = false;
        turnOutputTranscript = '';
        lookupCalledThisTurn = false;
        recoveryAttemptedThisTurn = false;
      }
      turnUserTranscript = mergeVoiceTranscriptFragment(turnUserTranscript, fragment);
      if (!turnOutputStarted) {
        recoveryAttemptedThisTurn = false;
      }
    },
    recordOutput: (fragment: string) => {
      if (!fragment) return;
      turnOutputStarted = true;
      turnOutputTranscript = mergeVoiceTranscriptFragment(turnOutputTranscript, fragment);
    },
    markLookupCalled: () => {
      lookupCalledThisTurn = true;
    },
    markInterrupted: () => {
      turnOutputStarted = false;
      turnOutputTranscript = '';
      lookupCalledThisTurn = false;
      recoveryAttemptedThisTurn = false;
      turnUserTranscript = '';
    },
    consumeTurnCompletion: () => {
      const question = turnUserTranscript.trim();
      const answer = turnOutputTranscript.trim();
      const shouldRecover =
        !lookupCalledThisTurn &&
        !recoveryAttemptedThisTurn &&
        Boolean(question) &&
        doesAssistantTextClaimNoData(answer);

      turnOutputStarted = false;
      turnOutputTranscript = '';
      lookupCalledThisTurn = false;
      turnUserTranscript = '';
      recoveryAttemptedThisTurn = shouldRecover;

      return {
        shouldRecover,
        question,
        answer,
      };
    },
    reset: () => {
      turnUserTranscript = '';
      turnOutputTranscript = '';
      turnOutputStarted = false;
      lookupCalledThisTurn = false;
      recoveryAttemptedThisTurn = false;
    },
  };
}

export interface LiveVoiceSessionCallbacks {
  context: VoiceSessionContextPayload;
  initialMicMode?: VoiceMicMode;
  onStateChange: (state: VoiceConnectionState) => void;
  onTransportResolved?: (mode: VoiceTransportMode) => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string) => void;
  onCitations: (citations: HealthAssistantCitation[]) => void;
  onInterrupted: () => void;
  onTurnComplete: () => void;
  onInteractionStatus?: (status: string) => void;
  onAudioLevel?: (level: number) => void;
  onLookupProgress?: (message: string | null, periodic?: boolean) => void;
  onLookupFamilyDetails: (
    args: { memberQuery?: string; topic?: string },
  ) => Promise<Record<string, unknown>> | Record<string, unknown>;
  onError: (message: string) => void;
  onClosed: () => void;
}

export interface LiveVoiceSessionController {
  getTransportMode: () => VoiceTransportMode;
  setMicMode: (mode: VoiceMicMode) => void;
  setMuted: (muted: boolean) => void;
  setPushToTalkActive: (active: boolean) => void;
  updateContext: (context: VoiceSessionContextPayload) => void;
  interruptPlayback: () => void;
  close: () => void;
}

const CAPTURE_WORKLET_SOURCE = `
class GeminiPcmCaptureProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this._buffer = new Float32Array(2048);
    this._offset = 0;
  }
  process(inputs) {
    const channel = inputs[0]?.[0];
    if (!channel || channel.length === 0) return true;
    for (let i = 0; i < channel.length; i++) {
      this._buffer[this._offset++] = channel[i];
      if (this._offset >= this._buffer.length) {
        this.port.postMessage(this._buffer.slice());
        this._offset = 0;
      }
    }
    return true;
  }
}
registerProcessor('gemini-pcm-capture-processor', GeminiPcmCaptureProcessor);
`;

export async function startLiveVoiceSession(
  initialCallbacks: LiveVoiceSessionCallbacks,
): Promise<LiveVoiceSessionController> {
  const voiceTrace = aiTraceStore.startTrace({
    category: 'voice',
    operation: 'live-voice-session',
    memberName: initialCallbacks.context.memberName,
    requestedModel: GEMINI_LIVE_VOICE_MODEL,
    inputDetails: {
      voiceName: initialCallbacks.context.voiceName || DEFAULT_GEMINI_LIVE_VOICE_NAME,
      audioInputSampleRate: INPUT_TARGET_SAMPLE_RATE,
    },
  });

  let turnIndex = 1;
  let currentTurnUserInput = '';
  let currentTurnAiOutput = '';
  let currentTurnStartTime = 0;
  let currentTurnCitations: HealthAssistantCitation[] = [];
  let transportMode: VoiceTransportMode = 'proxy';

  const flushCurrentTurn = () => {
    if (currentTurnUserInput || currentTurnAiOutput) {
      voiceTrace.recordVoiceTurn({
        turnId: `turn_${turnIndex++}`,
        userTranscript: currentTurnUserInput || undefined,
        assistantTranscript: currentTurnAiOutput || undefined,
        latencyMs: currentTurnStartTime ? Date.now() - currentTurnStartTime : undefined,
        timestamp: new Date().toISOString(),
        citations: currentTurnCitations.length > 0 ? [...currentTurnCitations] : undefined,
      });
      currentTurnUserInput = '';
      currentTurnAiOutput = '';
      currentTurnStartTime = 0;
      currentTurnCitations = [];
    }
  };

  const callbacks: LiveVoiceSessionCallbacks = {
    ...initialCallbacks,
    onTransportResolved: (mode) => {
      transportMode = mode;
      voiceTrace.addMilestone('transport_resolved', { mode });
      initialCallbacks.onTransportResolved?.(mode);
    },
    onInputTranscript: (text) => {
      if (!currentTurnStartTime) currentTurnStartTime = Date.now();
      currentTurnUserInput = (currentTurnUserInput ? `${currentTurnUserInput} ${text}` : text).trim();
      initialCallbacks.onInputTranscript(text);
    },
    onOutputTranscript: (text) => {
      currentTurnAiOutput = (currentTurnAiOutput ? `${currentTurnAiOutput} ${text}` : text).trim();
      initialCallbacks.onOutputTranscript(text);
    },
    onCitations: (citations) => {
      currentTurnCitations.push(...citations);
      initialCallbacks.onCitations(citations);
    },
    onTurnComplete: () => {
      flushCurrentTurn();
      initialCallbacks.onTurnComplete();
    },
    onLookupFamilyDetails: async (args) => {
      voiceTrace.addMilestone('tool_lookup_family', { args });
      return await initialCallbacks.onLookupFamilyDetails(args);
    },
    onError: (message) => {
      voiceTrace.fail(message);
      initialCallbacks.onError(message);
    },
    onClosed: () => {
      flushCurrentTurn();
      voiceTrace.complete(
        {
          voiceTurnsCount: voiceTrace.getTrace().voiceTurns?.length || 0,
        },
        {
          resolvedModel: GEMINI_LIVE_VOICE_MODEL,
          transportMode: transportMode === 'proxy' ? 'gateway_ws' : 'direct_sdk',
        },
      );
      initialCallbacks.onClosed();
    },
  };

  if (typeof navigator === 'undefined' || !navigator.mediaDevices?.getUserMedia) {
    const error = new Error('Thiết bị hoặc trình duyệt này chưa hỗ trợ thu âm micro trực tiếp.');
    voiceTrace.fail(error);
    throw error;
  }

  callbacks.onStateChange('connecting');

  const keysPromise = getSharedGeminiKeysForRequest();

  let mediaStream: MediaStream;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
        channelCount: 1,
      },
    });
  } catch (err) {
    void keysPromise.catch(() => {});
    const msg = err instanceof Error ? err.message : String(err);
    if (/notallowed|permission|denied/i.test(msg)) {
      const error = new Error('Ứng dụng chưa được cấp quyền Micro. Vui lòng bật quyền Micro cho ứng dụng trong cài đặt và thử lại.');
      voiceTrace.fail(error);
      throw error;
    }
    if (/notfound|devicenotfound/i.test(msg)) {
      const error = new Error('Không tìm thấy micro khả dụng trên thiết bị này.');
      voiceTrace.fail(error);
      throw error;
    }
    const error = new Error('Không thể khởi động micro cho cuộc gọi thoại.');
    voiceTrace.fail(error);
    throw error;
  }

  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtx) {
    mediaStream.getTracks().forEach((t) => t.stop());
    const error = new Error('Thiết bị không hỗ trợ xử lý âm thanh Web Audio.');
    voiceTrace.fail(error);
    throw error;
  }

  const inputAudioCtx = new AudioCtx({ sampleRate: INPUT_TARGET_SAMPLE_RATE });
  const outputAudioCtx = new AudioCtx({ sampleRate: OUTPUT_SAMPLE_RATE });
  await Promise.all([
    inputAudioCtx.state === 'suspended' ? inputAudioCtx.resume().catch(() => {}) : Promise.resolve(),
    outputAudioCtx.state === 'suspended' ? outputAudioCtx.resume().catch(() => {}) : Promise.resolve(),
  ]);

  let closed = false;
  let micMode: VoiceMicMode = callbacks.initialMicMode ?? 'hands_free';
  let isMuted = false;
  let isPttActive = false;
  let isAiSpeaking = false;
  let nextStartTime = 0;
  const activeOutputSources = new Set<AudioBufferSourceNode>();
  transportMode = 'proxy';
  let ws: WebSocket | null = null;
  let directSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
  let captureWorkletNode: AudioWorkletNode | null = null;
  let scriptProcessorNode: ScriptProcessorNode | null = null;
  let mediaSourceNode: MediaStreamAudioSourceNode | null = null;
  let silentGainNode: GainNode | null = null;
  let workletBlobUrl: string | null = null;
  let holdMusicActive = false;
  let holdMusicTimeout: number | null = null;
  const activeHoldMusicSources = new Set<OscillatorNode>();
  const activeLookupTimers = new Set<number>();

  const isCurrentlyTransmitting = (): boolean => {
    if (closed || isMuted) return false;
    return micMode === 'hands_free' ? true : isPttActive;
  };

  const syncUiState = () => {
    if (closed) return;
    if (isAiSpeaking) {
      callbacks.onStateChange('speaking');
    } else if (isMuted) {
      callbacks.onStateChange('muted');
    } else {
      callbacks.onStateChange('listening');
    }
  };

  const clearOutputAudioQueue = () => {
    for (const source of activeOutputSources) {
      try {
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped nodes
      }
    }
    activeOutputSources.clear();
    nextStartTime = 0;
    isAiSpeaking = false;
    callbacks.onAudioLevel?.(0);
    syncUiState();
  };

  const stopHoldMusic = () => {
    holdMusicActive = false;
    if (holdMusicTimeout !== null) {
      window.clearTimeout(holdMusicTimeout);
      holdMusicTimeout = null;
    }
    for (const source of activeHoldMusicSources) {
      try {
        source.stop();
      } catch {}
      try {
        source.disconnect();
      } catch {}
    }
    activeHoldMusicSources.clear();
  };

  const startHoldMusic = () => {
    if (closed || holdMusicActive) return;
    holdMusicActive = true;
    const notes = [523.25, 659.25, 783.99, 659.25, 587.33, 698.46, 880, 698.46];
    let noteIndex = 0;
    const playNextNote = () => {
      if (closed || !holdMusicActive) return;
      const startAt = outputAudioCtx.currentTime;
      const oscillator = outputAudioCtx.createOscillator();
      const envelope = outputAudioCtx.createGain();
      oscillator.type = 'sine';
      oscillator.frequency.setValueAtTime(notes[noteIndex % notes.length], startAt);
      noteIndex += 1;
      envelope.gain.setValueAtTime(0.0001, startAt);
      envelope.gain.linearRampToValueAtTime(0.012, startAt + 0.12);
      envelope.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.78);
      oscillator.connect(envelope);
      envelope.connect(outputAudioCtx.destination);
      activeHoldMusicSources.add(oscillator);
      oscillator.onended = () => {
        activeHoldMusicSources.delete(oscillator);
        oscillator.disconnect();
        envelope.disconnect();
      };
      oscillator.start(startAt);
      oscillator.stop(startAt + 0.8);
      holdMusicTimeout = window.setTimeout(playNextNote, 900);
    };
    playNextNote();
  };

  const runWithLookupFeedback = async <T>(
    message: string,
    repeatedMessage: string,
    operation: () => Promise<T> | T,
  ): Promise<T> => {
    callbacks.onLookupProgress?.(message, false);
    try {
      startHoldMusic();
    } catch (error) {
      console.warn('[Assistant] Hold audio could not start:', error);
    }
    const timer = window.setInterval(() => {
      if (!closed) callbacks.onLookupProgress?.(repeatedMessage, true);
    }, 15_000);
    activeLookupTimers.add(timer);
    try {
      return await operation();
    } finally {
      window.clearInterval(timer);
      activeLookupTimers.delete(timer);
      stopHoldMusic();
      callbacks.onLookupProgress?.(null);
    }
  };

  const cancelLookupFeedback = () => {
    for (const timer of activeLookupTimers) window.clearInterval(timer);
    activeLookupTimers.clear();
    stopHoldMusic();
    callbacks.onLookupProgress?.(null);
  };

  const enqueueOutputAudio = (base64Pcm: string) => {
    if (closed) return;
    const float32 = base64Pcm16ToFloat32(base64Pcm);
    if (float32.length === 0) return;
    if (outputAudioCtx.state === 'suspended') {
      void outputAudioCtx.resume().catch(() => {});
    }

    const rms = computeAudioRms(float32);
    isAiSpeaking = true;
    syncUiState();
    callbacks.onAudioLevel?.(rms);

    const buffer = outputAudioCtx.createBuffer(1, float32.length, OUTPUT_SAMPLE_RATE);
    buffer.getChannelData(0).set(float32);

    const source = outputAudioCtx.createBufferSource();
    source.buffer = buffer;
    source.connect(outputAudioCtx.destination);
    activeOutputSources.add(source);

    const startAt = Math.max(outputAudioCtx.currentTime, nextStartTime);
    source.start(startAt);
    nextStartTime = startAt + buffer.duration;

    source.onended = () => {
      activeOutputSources.delete(source);
      if (activeOutputSources.size === 0 && !closed) {
        isAiSpeaking = false;
        callbacks.onAudioLevel?.(0);
        syncUiState();
      }
    };
  };

  const turnLookupTracker = createVoiceTurnLookupTracker();

  const sendRecoveryText = (text: string) => {
    if (closed || !text.trim()) return;
    if (transportMode === 'proxy' && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'recovery_text', text }));
    } else if (transportMode === 'direct' && directSession) {
      directSession.sendRealtimeInput({ text });
    }
  };

  const handleTurnCompleteWithLookupGuard = () => {
    callbacks.onTurnComplete();
    const completion = turnLookupTracker.consumeTurnCompletion();
    if (!completion.shouldRecover || closed) return;

    voiceTrace.addMilestone('voice_no_data_auto_recovery_triggered', {
      questionLength: completion.question.length,
    });
    clearOutputAudioQueue();

    void (async () => {
      try {
        const lookupResult = await runWithLookupFeedback(
          'Đang tra cứu toàn bộ hồ sơ để kiểm tra lại...',
          'Tôi vẫn đang kiểm tra lại toàn bộ hồ sơ...',
          () => callbacks.onLookupFamilyDetails({ topic: completion.question }),
        );
        if (closed) return;
        const recoveryPrompt = buildVoiceLookupRecoveryPrompt(completion.question, lookupResult);
        sendRecoveryText(recoveryPrompt);
      } catch (error) {
        if (!closed) {
          const message =
            error instanceof Error
              ? error.message
              : 'Không thể tự động tra cứu lại hồ sơ lúc này.';
          callbacks.onError(message);
        }
      }
    })();
  };

  const sendRealtimeAudio = (base64Pcm16k: string) => {
    if (closed) return;
    if (transportMode === 'proxy' && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'audio', data: base64Pcm16k }));
    } else if (transportMode === 'direct' && directSession) {
      directSession.sendRealtimeInput({
        audio: { data: base64Pcm16k, mimeType: 'audio/pcm;rate=16000' },
      });
    }
  };

  const sendAudioStreamEnd = () => {
    if (closed) return;
    if (transportMode === 'proxy' && ws?.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'audio_stream_end' }));
    } else if (transportMode === 'direct' && directSession) {
      directSession.sendRealtimeInput({ audioStreamEnd: true });
    }
  };

  const handleCapturedSamples = (rawSamples: Float32Array) => {
    if (closed) return;
    if (!isCurrentlyTransmitting()) {
      if (!isAiSpeaking) callbacks.onAudioLevel?.(0);
      return;
    }
    const resampled = downsampleFloat32To16k(rawSamples, inputAudioCtx.sampleRate);
    if (!isAiSpeaking) {
      callbacks.onAudioLevel?.(computeAudioRms(resampled));
    }
    const base64 = float32PcmToBase64(resampled);
    sendRealtimeAudio(base64);
  };

  const cleanupResources = () => {
    if (closed) return;
    closed = true;
    turnLookupTracker.reset();
    for (const timer of activeLookupTimers) window.clearInterval(timer);
    activeLookupTimers.clear();
    stopHoldMusic();
    callbacks.onLookupProgress?.(null);
    clearOutputAudioQueue();
    try {
      captureWorkletNode?.port.close();
      captureWorkletNode?.disconnect();
    } catch {}
    try {
      scriptProcessorNode?.disconnect();
    } catch {}
    try {
      mediaSourceNode?.disconnect();
    } catch {}
    try {
      silentGainNode?.disconnect();
    } catch {}
    if (workletBlobUrl) {
      try {
        URL.revokeObjectURL(workletBlobUrl);
      } catch {}
    }
    mediaStream.getTracks().forEach((track) => {
      try {
        track.stop();
      } catch {}
    });
    try {
      ws?.close(1000, 'Ended');
    } catch {}
    try {
      directSession?.close();
    } catch {}
    ws = null;
    directSession = null;
    void inputAudioCtx.close().catch(() => {});
    void outputAudioCtx.close().catch(() => {});
  };

  const startMicrophonePipeline = async () => {
    mediaSourceNode = inputAudioCtx.createMediaStreamSource(mediaStream);
    silentGainNode = inputAudioCtx.createGain();
    silentGainNode.gain.value = 0;

    if (typeof AudioWorkletNode !== 'undefined' && inputAudioCtx.audioWorklet) {
      try {
        const blob = new Blob([CAPTURE_WORKLET_SOURCE], { type: 'application/javascript' });
        workletBlobUrl = URL.createObjectURL(blob);
        await inputAudioCtx.audioWorklet.addModule(workletBlobUrl);
        captureWorkletNode = new AudioWorkletNode(inputAudioCtx, 'gemini-pcm-capture-processor');
        captureWorkletNode.port.onmessage = (event) => {
          if (event.data instanceof Float32Array) {
            handleCapturedSamples(event.data);
          }
        };
        mediaSourceNode.connect(captureWorkletNode);
        captureWorkletNode.connect(silentGainNode);
        silentGainNode.connect(inputAudioCtx.destination);
        return;
      } catch {
        // Fallback smoothly to ScriptProcessorNode on WebViews with restricted Blob worklets
      }
    }

    scriptProcessorNode = inputAudioCtx.createScriptProcessor(2048, 1, 1);
    scriptProcessorNode.onaudioprocess = (event) => {
      handleCapturedSamples(event.inputBuffer.getChannelData(0));
    };
    mediaSourceNode.connect(scriptProcessorNode);
    scriptProcessorNode.connect(silentGainNode);
    silentGainNode.connect(inputAudioCtx.destination);
  };

  const connectViaProxy = async (clientGeminiKeys: string[]): Promise<void> => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    const token = await getFirebaseIdToken().catch(() => null);
    if (token) headers.Authorization = `Bearer ${token}`;

    const sessionRes = await fetch(buildApiUrl('/api/gemini/live/session'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        member: { name: callbacks.context.memberName },
        profile: callbacks.context.profile,
        history: callbacks.context.history,
        familyContexts: callbacks.context.familyContexts.map((ctx) => ({
          member: {
            name: ctx.memberName,
            role: ctx.role,
            gender: ctx.gender,
            birthDate: ctx.birthDate,
          },
          profile: ctx.profile,
        })),
        detailLevel: callbacks.context.detailLevel,
        clientGeminiKeys,
      }),
    });

    const { sessionToken } = await readApiJson<{ success: boolean; sessionToken: string }>(
      sessionRes,
      'Server Gemini Live',
    );
    const wsUrl = buildLiveWebSocketUrl(`/api/gemini/live?session=${encodeURIComponent(sessionToken)}`);

    await new Promise<void>((resolve, reject) => {
      let ready = false;
      let sawSessionError = false;
      const socket = new WebSocket(wsUrl);
      const timer = setTimeout(() => {
        if (!ready) {
          try {
            socket.close();
          } catch {}
          reject(new Error('Kết nối WebSocket thoại bị quá thời gian chờ.'));
        }
      }, 30_000);

      socket.onmessage = (event) => {
        let msg: Record<string, unknown>;
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (msg.type === 'ready') {
          ready = true;
          clearTimeout(timer);
          ws = socket;
          transportMode = 'proxy';
          callbacks.onTransportResolved?.('proxy');
          resolve();
          return;
        }
        if (msg.type === 'audio' && typeof msg.data === 'string') {
          enqueueOutputAudio(msg.data);
        } else if (msg.type === 'input_transcript' && typeof msg.text === 'string') {
          turnLookupTracker.recordInput(msg.text);
          callbacks.onInputTranscript(msg.text);
        } else if (msg.type === 'output_transcript' && typeof msg.text === 'string') {
          turnLookupTracker.recordOutput(msg.text);
          callbacks.onOutputTranscript(msg.text);
        } else if (msg.type === 'sources' && Array.isArray(msg.citations)) {
          callbacks.onCitations(msg.citations as HealthAssistantCitation[]);
        } else if (msg.type === 'interrupted') {
          turnLookupTracker.markInterrupted();
          clearOutputAudioQueue();
          cancelLookupFeedback();
          callbacks.onInterrupted();
        } else if (msg.type === 'turn_complete') {
          handleTurnCompleteWithLookupGuard();
        } else if (msg.type === 'interaction_status' && typeof msg.status === 'string') {
          callbacks.onInteractionStatus?.(msg.status);
        } else if (msg.type === 'tool_request' && typeof msg.id === 'string' && typeof msg.name === 'string') {
          if (msg.name === 'lookupFamilyHealthDetails') {
            turnLookupTracker.markLookupCalled();
          }
          const args = (msg.args && typeof msg.args === 'object' ? msg.args : {}) as {
            memberQuery?: string;
            topic?: string;
          };
          void (async () => {
            try {
              const result = await runWithLookupFeedback(
                'Đang đối chiếu thông tin trong hồ sơ...',
                'Tôi vẫn đang đối chiếu thông tin trong hồ sơ...',
                () => callbacks.onLookupFamilyDetails(args),
              );
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(
                  JSON.stringify({
                    type: 'tool_result',
                    id: msg.id,
                    name: msg.name,
                    response: result,
                  }),
                );
              }
            } catch (error) {
              const message = error instanceof Error ? error.message : 'Không thể tra cứu hồ sơ lúc này.';
              callbacks.onError(message);
              if (socket.readyState === WebSocket.OPEN) {
                socket.send(
                  JSON.stringify({
                    type: 'tool_result',
                    id: msg.id,
                    name: msg.name,
                    response: { found: false, reason: message },
                  }),
                );
              }
            }
          })();
        } else if (msg.type === 'error') {
          sawSessionError = true;
          const rawMsg = typeof msg.message === 'string' ? msg.message : 'Lỗi kết nối thoại Gemini Live.';
          const friendly = cleanErrorMessage(rawMsg);
          if (!ready) {
            ready = true;
            clearTimeout(timer);
            reject(new Error(friendly));
          } else {
            callbacks.onError(friendly);
          }
        }
      };

      socket.onerror = () => {
        if (!ready) {
          clearTimeout(timer);
          reject(new Error('Không thể mở kết nối WebSocket tới máy chủ AI.'));
        }
      };

      socket.onclose = (event) => {
        clearTimeout(timer);
        if (!ready) {
          reject(new Error('Máy chủ AI đã đóng kết nối thoại trước khi sẵn sàng.'));
        } else if (!closed) {
          if (!sawSessionError && event.code !== 1000 && event.code !== 1005) {
            callbacks.onError(
              `Kết nối thoại tạm thời bị gián đoạn (mã ${event.code}). Bạn có thể chạm nút gọi để kết nối lại.`,
            );
          }
          cleanupResources();
          callbacks.onClosed();
        }
      };
    });
  };

  const connectDirectlyFromDevice = async (clientGeminiKeys: string[]): Promise<void> => {
    if (clientGeminiKeys.length === 0) {
      throw new Error(
        'Chưa có Gemini API key trong Tài nguyên AI để gọi thoại trực tiếp. Hãy thêm API key trong mục Tài nguyên AI.',
      );
    }

    const systemInstruction = buildHealthVoiceSystemInstruction(callbacks.context);
    const requestContext = getOrCreateSharedGeminiRequestContext(clientGeminiKeys);
    const { available, coolingDown, unavailableReason } = requestContext.scheduler.getPrioritizedProjects(
      GEMINI_LIVE_VOICE_MODEL,
    );
    const candidateProjects = available.length > 0 ? available : coolingDown.slice(0, 1);
    const extraMemberNames = callbacks.context.familyContexts.map((ctx) => ctx.memberName);
    let lastError: unknown = unavailableReason ? new Error(unavailableReason) : undefined;

    let resolvedVoiceName: string = DEFAULT_GEMINI_LIVE_VOICE_NAME;
    if (candidateProjects.length > 0) {
      resolvedVoiceName = await resolveValidatedLiveVoiceName(
        new GoogleGenAI({ apiKey: candidateProjects[0].apiKey, apiVersion: 'v1beta' }),
        DEFAULT_GEMINI_LIVE_VOICE_NAME,
      );
    }

    for (const project of candidateProjects) {
      if (closed) return;
      try {
        const directAi = new GoogleGenAI({
          apiKey: project.apiKey,
          apiVersion: 'v1beta',
        });

        directSession = await new Promise<Awaited<ReturnType<GoogleGenAI['live']['connect']>>>((resolve, reject) => {
          let settled = false;
          let setupCompleted = false;
          let createdSession: Awaited<ReturnType<GoogleGenAI['live']['connect']>> | null = null;
          const timer = setTimeout(() => {
            if (!settled) {
              settled = true;
              try {
                createdSession?.close();
              } catch {}
              reject(new Error('Kết nối trực tiếp Gemini Live vượt quá thời gian chờ.'));
            }
          }, 7_000);

          directAi.live.connect({
            model: GEMINI_LIVE_VOICE_MODEL,
            config: {
              responseModalities: [Modality.AUDIO],
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              speechConfig: {
                voiceConfig: {
                  prebuiltVoiceConfig: { voiceName: resolvedVoiceName },
                },
              },
              tools: [{ functionDeclarations: HEALTH_VOICE_TOOL_DECLARATIONS }],
              systemInstruction,
            },
            callbacks: {
              onmessage: (message: LiveServerMessage) => {
                if (message.setupComplete && !setupCompleted) {
                  setupCompleted = true;
                  if (!settled && createdSession) {
                    settled = true;
                    clearTimeout(timer);
                    resolve(createdSession);
                  }
                }
                const content = message.serverContent;
                if (content?.inputTranscription?.text) {
                  turnLookupTracker.recordInput(content.inputTranscription.text);
                  callbacks.onInputTranscript(content.inputTranscription.text);
                }
                if (content?.outputTranscription?.text) {
                  turnLookupTracker.recordOutput(content.outputTranscription.text);
                  callbacks.onOutputTranscript(content.outputTranscription.text);
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    enqueueOutputAudio(part.inlineData.data);
                  }
                }
                if (content?.interrupted) {
                  turnLookupTracker.markInterrupted();
                  clearOutputAudioQueue();
                  cancelLookupFeedback();
                  callbacks.onInterrupted();
                }
                if (content?.turnComplete) {
                  handleTurnCompleteWithLookupGuard();
                }
                if (content?.interactionStatus) {
                  callbacks.onInteractionStatus?.(String(content.interactionStatus));
                }

                for (const call of message.toolCall?.functionCalls ?? []) {
                  if (!call.id || !call.name) continue;
                  const args = (call.args && typeof call.args === 'object' ? call.args : {}) as Record<string, unknown>;
                  if (call.name === 'lookupMedicalSources') {
                    const query = typeof args.query === 'string' ? args.query.trim() : '';
                    void (async () => {
                      try {
                        const research = query
                          ? await researchHealthQuestionWithPool(query, callbacks.context.memberName, {
                              clientGeminiKeys,
                              requestContext,
                              extraMemberNames,
                              history: callbacks.context.history,
                            })
                          : { summary: null, citations: [] };
                        if (research.citations.length > 0) {
                          callbacks.onCitations(research.citations);
                        }
                        directSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: call.name,
                              response: {
                                summary:
                                  research.summary ||
                                  'Không tìm thấy nguồn trực tuyến phù hợp; hãy trả lời bằng kiến thức y khoa chuẩn mực và dữ liệu hồ sơ.',
                                citations: research.citations,
                              },
                            },
                          ],
                        });
                      } catch {
                        directSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: call.name,
                              response: {
                                summary:
                                  'Tra cứu trực tuyến tạm thời không khả dụng; tiếp tục trả lời từ kiến thức y khoa nền tảng và hồ sơ.',
                                citations: [],
                              },
                            },
                          ],
                        });
                      }
                    })();
                  } else if (call.name === 'lookupFamilyHealthDetails') {
                    turnLookupTracker.markLookupCalled();
                    void (async () => {
                      try {
                        const result = await runWithLookupFeedback(
                          'Đang đối chiếu thông tin trong hồ sơ...',
                          'Tôi vẫn đang đối chiếu thông tin trong hồ sơ...',
                          () => callbacks.onLookupFamilyDetails({
                            memberQuery: typeof args.memberQuery === 'string' ? args.memberQuery : undefined,
                            topic: typeof args.topic === 'string' ? args.topic : undefined,
                          }),
                        );
                        directSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: call.name,
                              response: result,
                            },
                          ],
                        });
                      } catch (error) {
                        const message = error instanceof Error ? error.message : 'Không thể tra cứu hồ sơ lúc này.';
                        callbacks.onError(message);
                        directSession?.sendToolResponse({
                          functionResponses: [
                            {
                              id: call.id,
                              name: call.name,
                              response: { found: false, reason: message },
                            },
                          ],
                        });
                      }
                    })();
                  }
                }
              },
              onerror: (event) => {
                const details = describeGeminiError(event);
                const friendly = cleanErrorMessage(details.message);
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  reject(new Error(friendly));
                } else if (!closed) {
                  callbacks.onError(friendly);
                }
              },
              onclose: (event) => {
                if (!settled) {
                  settled = true;
                  clearTimeout(timer);
                  const reason = typeof event?.reason === 'string' && event.reason.trim()
                    ? cleanErrorMessage(event.reason.trim())
                    : `Kết nối trực tiếp Gemini Live đã đóng (${event?.code || 1006})`;
                  reject(new Error(reason));
                  return;
                }
                if (!closed) {
                  if (event?.code && event.code !== 1000 && event.code !== 1005) {
                    const reasonText = typeof event.reason === 'string' && event.reason.trim()
                      ? cleanErrorMessage(event.reason.trim())
                      : `Kết nối thoại bị gián đoạn (mã ${event.code}). Chạm nút gọi để kết nối lại.`;
                    callbacks.onError(reasonText);
                  }
                  cleanupResources();
                  callbacks.onClosed();
                }
              },
            },
          })
            .then((session) => {
              createdSession = session;
              if (setupCompleted && !settled) {
                settled = true;
                clearTimeout(timer);
                resolve(session);
              }
            })
            .catch((err) => {
              if (!settled) {
                settled = true;
                clearTimeout(timer);
                reject(err);
              }
            });
        });

        transportMode = 'direct';
        callbacks.onTransportResolved?.('direct');
        return;
      } catch (err) {
        lastError = err;
        recordLiveProjectFailure(requestContext.scheduler, project.id, err);
      }
    }

    const details = describeGeminiError(lastError);
    throw new Error(
      cleanErrorMessage(details.message) ||
        'Không thể kết nối trực tiếp Gemini Live với các API key hiện có trong Tài nguyên AI.',
    );
  };

  try {
    const clientGeminiKeys = await keysPromise;
    if (isApkLiveRuntime()) {
      await connectDirectlyFromDevice(clientGeminiKeys);
    } else {
      await connectViaProxy(clientGeminiKeys);
    }

    await startMicrophonePipeline();
    syncUiState();
  } catch (err) {
    cleanupResources();
    const rawMsg = err instanceof Error ? err.message : 'Không thể khởi tạo cuộc gọi thoại 2 chiều.';
    throw new Error(cleanErrorMessage(rawMsg), { cause: err });
  }

  return {
    getTransportMode: () => transportMode,
    setMicMode: (nextMode: VoiceMicMode) => {
      if (closed) return;
      const wasTransmitting = isCurrentlyTransmitting();
      micMode = nextMode;
      if (nextMode === 'push_to_talk') {
        isPttActive = false;
        if (wasTransmitting) sendAudioStreamEnd();
      }
      syncUiState();
    },
    setMuted: (muted: boolean) => {
      if (closed) return;
      const wasTransmitting = isCurrentlyTransmitting();
      isMuted = muted;
      if (muted && wasTransmitting) {
        sendAudioStreamEnd();
      }
      syncUiState();
    },
    setPushToTalkActive: (active: boolean) => {
      if (closed) return;
      const wasActive = isPttActive;
      isPttActive = active;
      if (active) {
        cancelLookupFeedback();
        clearOutputAudioQueue();
      } else if (wasActive && !isMuted) {
        sendAudioStreamEnd();
      }
      syncUiState();
    },
    updateContext: (nextContext: VoiceSessionContextPayload) => {
      if (closed) return;
      const systemInstruction = buildHealthVoiceSystemInstruction(nextContext);
      if (transportMode === 'proxy' && ws?.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'context_update', systemInstruction }));
      } else if (transportMode === 'direct' && directSession) {
        directSession.sendContextUpdate({ systemInstruction });
      }
    },
    interruptPlayback: () => {
      cancelLookupFeedback();
      clearOutputAudioQueue();
    },
    close: () => {
      cleanupResources();
      callbacks.onClosed();
    },
  };
}
