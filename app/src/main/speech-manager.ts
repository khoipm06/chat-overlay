import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type {
  AppSettings,
  CustomSpeechModelInput,
  SherpaModelKind,
  SpeechEngineKind,
  SpeechInstallProgress,
  SpeechModelEntry,
  SpeechStatus,
  WhisperModelSpec,
} from '../shared/types';
import { appDataDir } from './app-paths';
import { extractArchive, findFileRecursive } from './archive-utils';
import { configDir } from './settings';
import {
  findExecutableInPath,
  resolveDashScopeKey,
  resolveGroqKey,
  resolveOpenAiKey,
  resolveSpeechApiKey,
} from './speech';

const HF_WHISPER_BASE = 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main';
const SHERPA_ASR_RELEASE_BASE = 'https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models';
const SHERPA_RUNTIME_VERSION = 'v2.0.3';

export const SPEECH_MODEL_CATALOG: WhisperModelSpec[] = [
  // --- whisper.cpp engine (GGML) ---
  {
    id: 'large-v3-turbo-q5_0',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-large-v3-turbo-q5_0.bin',
    sizeBytes: 574_041_195,
    url: `${HF_WHISPER_BASE}/ggml-large-v3-turbo-q5_0.bin`,
    label: 'Whisper Large-v3-Turbo (q5_0 · ~574 MB)',
    description: 'Best Whisper balance of multilingual code-switching accuracy and speed.',
    recommended: true,
  },
  {
    id: 'tiny-q5_1',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-tiny-q5_1.bin',
    sizeBytes: 32_152_673,
    url: `${HF_WHISPER_BASE}/ggml-tiny-q5_1.bin`,
    label: 'Whisper Tiny (q5_1 · ~32 MB)',
    description: 'Ultra-lightweight Whisper model for minimal RAM and instant response.',
    recommended: false,
  },
  {
    id: 'base-q5_1',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-base-q5_1.bin',
    sizeBytes: 59_707_625,
    url: `${HF_WHISPER_BASE}/ggml-base-q5_1.bin`,
    label: 'Whisper Base (q5_1 · ~60 MB)',
    description: 'Compact multilingual Whisper with very fast CPU decoding.',
    recommended: false,
  },
  {
    id: 'small-q5_1',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-small-q5_1.bin',
    sizeBytes: 190_085_487,
    url: `${HF_WHISPER_BASE}/ggml-small-q5_1.bin`,
    label: 'Whisper Small (q5_1 · ~190 MB)',
    description: 'Lightweight — lower disk & RAM footprint for modest hardware.',
    recommended: false,
  },
  {
    id: 'medium-q5_0',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-medium-q5_0.bin',
    sizeBytes: 539_212_467,
    url: `${HF_WHISPER_BASE}/ggml-medium-q5_0.bin`,
    label: 'Whisper Medium (q5_0 · ~539 MB)',
    description: 'Higher multilingual precision than Small on standard CPUs.',
    recommended: false,
  },
  {
    id: 'large-v3-turbo-q8_0',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-large-v3-turbo-q8_0.bin',
    sizeBytes: 874_188_075,
    url: `${HF_WHISPER_BASE}/ggml-large-v3-turbo-q8_0.bin`,
    label: 'Whisper Large-v3-Turbo (q8_0 · ~874 MB)',
    description: 'Higher-precision 8-bit quantized Large-v3-Turbo.',
    recommended: false,
  },
  {
    id: 'large-v3-q5_0',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-large-v3-q5_0.bin',
    sizeBytes: 1_081_140_203,
    url: `${HF_WHISPER_BASE}/ggml-large-v3-q5_0.bin`,
    label: 'Whisper Large-v3 (q5_0 · ~1.08 GB)',
    description: 'Full Large-v3 capacity quantized for tough accents and domain terms.',
    recommended: false,
  },
  {
    id: 'large-v3',
    engine: 'whisper_cpp',
    modelFormat: 'file',
    fileName: 'ggml-large-v3.bin',
    sizeBytes: 3_095_033_483,
    url: `${HF_WHISPER_BASE}/ggml-large-v3.bin`,
    label: 'Whisper Large-v3 Full FP16 (~3.1 GB)',
    description: 'Unquantized flagship Whisper weights for maximum accuracy.',
    recommended: false,
  },

  // --- sherpa-onnx engine (Whisper ONNX + Qwen3-ASR + SenseVoice + Parakeet + FunASR + Cohere) ---
  {
    id: 'sherpa-qwen3-asr-0.6b-int8',
    engine: 'sherpa_onnx',
    sherpaKind: 'qwen3_asr',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2',
    sizeBytes: 878_702_423,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-qwen3-asr-0.6B-int8-2026-03-25.tar.bz2`,
    label: 'Qwen3-ASR 0.6B (INT8 · ~879 MB)',
    description: 'Multilingual 52+ languages/dialects, strong accents & noisy speech.',
    recommended: true,
  },
  {
    id: 'sherpa-qwen3-asr-1.7b-int8',
    engine: 'sherpa_onnx',
    sherpaKind: 'qwen3_asr',
    modelFormat: 'hf_repo',
    fileName: 'sherpa-onnx-qwen3-asr-1.7B-int8',
    sizeBytes: 2_403_800_000,
    hfRepo: 'thieunv-asilla/sherpa-onnx-qwen3-asr-1.7B-int8',
    url: 'https://huggingface.co/thieunv-asilla/sherpa-onnx-qwen3-asr-1.7B-int8',
    label: 'Qwen3-ASR 1.7B (INT8 · ~2.4 GB)',
    description: 'Large high-accuracy Qwen3-ASR 1.7B ONNX model for complex multilingual speech.',
    recommended: false,
  },
  {
    id: 'sherpa-sense-voice-int8',
    engine: 'sherpa_onnx',
    sherpaKind: 'sense_voice',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2',
    sizeBytes: 165_783_878,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09.tar.bz2`,
    label: 'SenseVoice Small (INT8 · ~166 MB)',
    description: 'Ultra-low-latency non-autoregressive ASR (ZH/EN/JA/KO/YUE) + ITN.',
    recommended: false,
  },
  {
    id: 'sherpa-parakeet-tdt-0.6b-v3-int8',
    engine: 'sherpa_onnx',
    sherpaKind: 'nemo_transducer',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2',
    sizeBytes: 487_211_443,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8.tar.bz2`,
    label: 'NVIDIA Parakeet TDT 0.6B v3 (INT8 · ~487 MB)',
    description: 'Fast NeMo Transducer multilingual English/European ASR.',
    recommended: false,
  },
  {
    id: 'sherpa-funasr-nano-int8',
    engine: 'sherpa_onnx',
    sherpaKind: 'funasr_nano',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-funasr-nano-int8-2025-12-30.tar.bz2',
    sizeBytes: 841_730_611,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-funasr-nano-int8-2025-12-30.tar.bz2`,
    label: 'FunASR Nano (INT8 · ~842 MB)',
    description: 'Qwen3-backed multimodal LLM speech recognition with ITN.',
    recommended: false,
  },
  {
    id: 'sherpa-cohere-transcribe-14-lang-int8',
    engine: 'sherpa_onnx',
    sherpaKind: 'cohere_transcribe',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-cohere-transcribe-14-lang-int8-2026-04-01.tar.bz2',
    sizeBytes: 1_699_791_751,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-cohere-transcribe-14-lang-int8-2026-04-01.tar.bz2`,
    label: 'Cohere Transcribe 14-Lang (INT8 · ~1.7 GB)',
    description: 'Large 14-language high-accuracy encoder-decoder with punctuation & ITN.',
    recommended: false,
  },
  {
    id: 'sherpa-whisper-tiny',
    engine: 'sherpa_onnx',
    sherpaKind: 'whisper',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-whisper-tiny.tar.bz2',
    sizeBytes: 116_204_861,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-whisper-tiny.tar.bz2`,
    label: 'Whisper Tiny ONNX (~116 MB · sherpa-onnx)',
    description: 'Smallest Whisper ONNX model running on sherpa-onnx.',
    recommended: false,
  },
  {
    id: 'sherpa-whisper-base',
    engine: 'sherpa_onnx',
    sherpaKind: 'whisper',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-whisper-base.tar.bz2',
    sizeBytes: 207_557_382,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-whisper-base.tar.bz2`,
    label: 'Whisper Base ONNX (~208 MB · sherpa-onnx)',
    description: 'Fast compact Whisper ONNX running on sherpa-onnx.',
    recommended: false,
  },
  {
    id: 'sherpa-whisper-small',
    engine: 'sherpa_onnx',
    sherpaKind: 'whisper',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-whisper-small.tar.bz2',
    sizeBytes: 639_387_718,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-whisper-small.tar.bz2`,
    label: 'Whisper Small ONNX (~639 MB · sherpa-onnx)',
    description: 'Balanced multilingual Whisper ONNX running on sherpa-onnx.',
    recommended: false,
  },
  {
    id: 'sherpa-whisper-turbo',
    engine: 'sherpa_onnx',
    sherpaKind: 'whisper',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-whisper-turbo.tar.bz2',
    sizeBytes: 563_790_207,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-whisper-turbo.tar.bz2`,
    label: 'Whisper Large-v3-Turbo ONNX (~564 MB · sherpa-onnx)',
    description: 'High-speed Whisper Turbo ONNX running on sherpa-onnx.',
    recommended: false,
  },
  {
    id: 'sherpa-whisper-large-v3',
    engine: 'sherpa_onnx',
    sherpaKind: 'whisper',
    modelFormat: 'archive',
    fileName: 'sherpa-onnx-whisper-large-v3.tar.bz2',
    sizeBytes: 1_068_482_488,
    url: `${SHERPA_ASR_RELEASE_BASE}/sherpa-onnx-whisper-large-v3.tar.bz2`,
    label: 'Whisper Large-v3 ONNX (~1.07 GB · sherpa-onnx)',
    description: 'Full Whisper Large-v3 ONNX weights running on sherpa-onnx.',
    recommended: false,
  },
];

export const WHISPER_MODELS = SPEECH_MODEL_CATALOG;

interface StoredCustomSpeechModel {
  id: string;
  engine?: SpeechEngineKind;
  sherpaKind?: SherpaModelKind;
  label: string;
  description: string;
  source: 'custom_url' | 'custom_local';
  fileName: string;
  url?: string;
  localPath?: string;
}

export function sherpaModelsDir(): string {
  return path.join(speechModelsDir(), 'sherpa');
}

export function speechDataDir(): string {
  return path.join(appDataDir(), 'speech');
}

export function speechModelsDir(): string {
  return path.join(speechDataDir(), 'models');
}

export function speechBinDir(): string {
  return path.join(speechDataDir(), 'bin');
}

export function speechStagingDir(): string {
  return path.join(speechDataDir(), '.staging');
}

export function customSpeechModelsFilePath(): string {
  return path.join(configDir(), 'speech_models.json');
}

function loadCustomSpeechModels(): StoredCustomSpeechModel[] {
  const target = customSpeechModelsFilePath();
  if (!fs.existsSync(target)) return [];
  try {
    const parsed = JSON.parse(fs.readFileSync(target, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is StoredCustomSpeechModel =>
        Boolean(item && typeof item.id === 'string' && typeof item.label === 'string'),
    );
  } catch {
    return [];
  }
}

function saveCustomSpeechModels(models: StoredCustomSpeechModel[]): void {
  fs.mkdirSync(configDir(), { recursive: true });
  const target = customSpeechModelsFilePath();
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(models, null, 2), 'utf8');
  fs.renameSync(tmp, target);
}

function deriveSafeBinFileName(labelOrUrl: string, fallbackId: string): string {
  try {
    const u = new URL(labelOrUrl);
    const base = path.basename(u.pathname).replace(/[^A-Za-z0-9._-]/g, '');
    if (base && (base.endsWith('.bin') || base.includes('ggml'))) {
      return base;
    }
  } catch {
    // not a URL
  }
  const slug = labelOrUrl
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  const safe = slug || fallbackId;
  return safe.endsWith('.bin') ? safe : `${safe}.bin`;
}

export interface WhisperBinaryAsset {
  fileName: string;
  url: string;
  binaryName: string;
}

function isHuggingFaceModelUrl(url: string): string | null {
  try {
    const u = new URL(url);
    if (!u.hostname.endsWith('huggingface.co')) return null;
    const parts = u.pathname.split('/').filter(Boolean);
    if (parts.length === 2) {
      return `${parts[0]}/${parts[1]}`;
    }
    if (parts.length >= 3 && (parts[2] === 'tree' || parts[2] === 'blob')) {
      return `${parts[0]}/${parts[1]}`;
    }
  } catch {
    // ignore
  }
  return null;
}

export function resolveSherpaBinaryAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): WhisperBinaryAsset | null {
  let fileName = '';
  let binaryName = 'sherpa-onnx-offline';

  if (platform === 'linux') {
    fileName =
      arch === 'arm64'
        ? `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-linux-aarch64-static.tar.bz2`
        : `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-linux-x64-static-no-tts.tar.bz2`;
  } else if (platform === 'darwin') {
    fileName = `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-osx-universal2-static-no-tts.tar.bz2`;
  } else if (platform === 'win32') {
    binaryName = 'sherpa-onnx-offline.exe';
    if (arch !== 'x64') return null;
    fileName = `sherpa-onnx-${SHERPA_RUNTIME_VERSION}-win-x64-static-MT-Release-no-tts.tar.bz2`;
  } else {
    return null;
  }

  return {
    fileName,
    binaryName,
    url: `https://github.com/k2-fsa/sherpa-onnx/releases/download/${SHERPA_RUNTIME_VERSION}/${fileName}`,
  };
}

export function findManagedSherpaBinary(): string | null {
  const found = findManagedWhisperBinary(['sherpa-onnx-offline', 'sherpa-onnx']);
  return found;
}

function hasOnnxFiles(dir: string, depth = 0): boolean {
  if (!dir || depth > 2 || !fs.existsSync(dir)) return false;
  try {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    for (const e of entries) {
      if (e.isFile() && e.name.endsWith('.onnx')) return true;
      if (e.isDirectory() && hasOnnxFiles(path.join(dir, e.name), depth + 1)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function resolveSherpaModelRoot(baseDir: string): string {
  if (!fs.existsSync(baseDir)) return baseDir;
  const entries = fs.readdirSync(baseDir, { withFileTypes: true }).filter((e) => !e.name.startsWith('.'));
  const filesHere = entries.some((e) => e.isFile() && (e.name.endsWith('.onnx') || e.name === 'tokens.txt'));
  if (!filesHere && entries.length === 1 && entries[0].isDirectory()) {
    return path.join(baseDir, entries[0].name);
  }
  return baseDir;
}

function findMatchingOnnx(rootDir: string, regex: RegExp): string {
  const files = fs.readdirSync(rootDir).filter((f) => f.endsWith('.onnx') && regex.test(f));
  if (files.length === 0) return '';
  const int8 = files.find((f) => f.includes('int8'));
  return path.join(rootDir, int8 || files[0]);
}

function detectSherpaKindFromDir(rootDir: string): SherpaModelKind {
  const files = fs.readdirSync(rootDir);
  if (files.some((f) => f.includes('conv_frontend'))) return 'qwen3_asr';
  if (files.some((f) => f.includes('encoder_adaptor'))) return 'funasr_nano';
  if (files.some((f) => f.includes('joiner'))) return 'nemo_transducer';
  if (files.some((f) => f.includes('cohere')) || files.some((f) => f.includes('cross_attn'))) {
    return 'cohere_transcribe';
  }
  if (files.some((f) => f.includes('encoder')) && files.some((f) => f.includes('decoder'))) {
    return 'whisper';
  }
  return 'sense_voice';
}

export function buildSherpaOfflineArgs(
  modelDir: string,
  kind: SherpaModelKind | undefined,
  wavPath: string,
  language?: string,
): string[] {
  const root = resolveSherpaModelRoot(modelDir);
  const resolvedKind = kind || detectSherpaKindFromDir(root);
  const threads = String(Math.min(8, Math.max(2, os.cpus().length || 4)));
  const tokensPath = path.join(root, 'tokens.txt');
  const tokens = fs.existsSync(tokensPath) ? tokensPath : '';
  const langCode = language && language !== 'auto' ? language.split('-')[0].toLowerCase() : '';
  const args: string[] = [`--num-threads=${threads}`];

  if (resolvedKind === 'qwen3_asr') {
    const conv = findMatchingOnnx(root, /conv_frontend/i);
    const enc = findMatchingOnnx(root, /^encoder|encoder/i);
    const dec = findMatchingOnnx(root, /decoder/i);
    const tokDir = fs.existsSync(path.join(root, 'tokenizer')) ? path.join(root, 'tokenizer') : root;
    if (!conv || !enc || !dec) {
      throw new Error(`Missing Qwen3-ASR ONNX weights in ${root}`);
    }
    args.push(
      `--qwen3-asr-conv-frontend=${conv}`,
      `--qwen3-asr-encoder=${enc}`,
      `--qwen3-asr-decoder=${dec}`,
      `--qwen3-asr-tokenizer=${tokDir}`,
    );
  } else if (resolvedKind === 'sense_voice') {
    const model = findMatchingOnnx(root, /^model|sense/i);
    if (!model || !tokens) {
      throw new Error(`Missing SenseVoice model.onnx or tokens.txt in ${root}`);
    }
    const svLang = ['zh', 'en', 'ja', 'ko', 'yue'].includes(langCode) ? langCode : 'auto';
    args.push(
      `--sense-voice-model=${model}`,
      `--tokens=${tokens}`,
      `--sense-voice-language=${svLang}`,
      '--sense-voice-use-itn=true',
    );
  } else if (resolvedKind === 'nemo_transducer') {
    const enc = findMatchingOnnx(root, /encoder/i);
    const dec = findMatchingOnnx(root, /decoder/i);
    const joiner = findMatchingOnnx(root, /joiner/i);
    if (!enc || !dec || !joiner || !tokens) {
      throw new Error(`Missing NeMo Transducer ONNX files in ${root}`);
    }
    args.push(
      '--model-type=nemo_transducer',
      `--encoder=${enc}`,
      `--decoder=${dec}`,
      `--joiner=${joiner}`,
      `--tokens=${tokens}`,
    );
  } else if (resolvedKind === 'funasr_nano') {
    const adaptor = findMatchingOnnx(root, /encoder_adaptor/i);
    const llm = findMatchingOnnx(root, /^llm|llm/i);
    const emb = findMatchingOnnx(root, /embedding/i);
    const tokDir = fs.existsSync(path.join(root, 'tokenizer')) ? path.join(root, 'tokenizer') : root;
    if (!adaptor || !llm || !emb) {
      throw new Error(`Missing FunASR-Nano ONNX weights in ${root}`);
    }
    args.push(
      `--funasr-nano-encoder-adaptor=${adaptor}`,
      `--funasr-nano-llm=${llm}`,
      `--funasr-nano-embedding=${emb}`,
      `--funasr-nano-tokenizer=${tokDir}`,
      '--funasr-nano-itn=true',
    );
    if (langCode) {
      args.push(`--funasr-nano-language=${langCode}`);
    }
  } else if (resolvedKind === 'cohere_transcribe') {
    const enc = findMatchingOnnx(root, /encoder/i);
    const dec = findMatchingOnnx(root, /decoder/i);
    if (!enc || !dec || !tokens) {
      throw new Error(`Missing Cohere Transcribe ONNX files in ${root}`);
    }
    args.push(
      `--cohere-transcribe-encoder=${enc}`,
      `--cohere-transcribe-decoder=${dec}`,
      `--tokens=${tokens}`,
      '--cohere-transcribe-use-punct=true',
      '--cohere-transcribe-use-itn=true',
    );
    if (langCode) {
      args.push(`--cohere-transcribe-language=${langCode}`);
    }
  } else {
    // Whisper ONNX
    const enc = findMatchingOnnx(root, /encoder/i);
    const dec = findMatchingOnnx(root, /decoder/i);
    const whisperTokens =
      tokens ||
      fs
        .readdirSync(root)
        .filter((f) => f.endsWith('tokens.txt'))
        .map((f) => path.join(root, f))[0] ||
      '';
    if (!enc || !dec || !whisperTokens) {
      throw new Error(`Missing Whisper ONNX encoder/decoder/tokens in ${root}`);
    }
    args.push(
      `--whisper-encoder=${enc}`,
      `--whisper-decoder=${dec}`,
      `--tokens=${whisperTokens}`,
      '--whisper-task=transcribe',
    );
    if (langCode) {
      args.push(`--whisper-language=${langCode}`);
    }
  }

  args.push(wavPath);
  return args;
}
export function resolveWhisperBinaryAsset(
  platform: NodeJS.Platform = process.platform,
  arch: string = process.arch,
): WhisperBinaryAsset | null {
  let fileName = '';
  let binaryName = 'whisper-server';

  if (platform === 'linux') {
    fileName = arch === 'arm64' ? 'whisper-server-linux-arm64.tar.gz' : 'whisper-server-linux-x64.tar.gz';
  } else if (platform === 'darwin') {
    fileName = arch === 'arm64' ? 'whisper-server-darwin-arm64.tar.gz' : 'whisper-server-darwin-x64.tar.gz';
  } else if (platform === 'win32') {
    binaryName = 'whisper-server.exe';
    if (arch !== 'x64') return null;
    fileName = 'whisper-server-win32-x64.zip';
  } else {
    return null;
  }

  return {
    fileName,
    binaryName,
    url: `https://github.com/khoipm06/chat-overlay/releases/latest/download/${fileName}`,
  };
}

export function findManagedWhisperBinary(
  names: string[] = ['whisper-server', 'whisper-cli', 'whisper-cpp', 'whisper.cpp'],
): string | null {
  const binDir = speechBinDir();
  for (const name of names) {
    const ext = process.platform === 'win32' && !name.endsWith('.exe') ? '.exe' : '';
    const candidate = path.join(binDir, name + ext);
    if (fs.existsSync(candidate)) {
      if (process.platform === 'win32') return candidate;
      try {
        fs.accessSync(candidate, fs.constants.X_OK);
        return candidate;
      } catch {
        // ignore
      }
    }
  }
  const found = findExecutableInPath(names);
  if (found && found.includes('/tmp/.mount_')) return null;
  return found;
}

export function findManagedOnlyRuntimePath(): string | null {
  const binDir = speechBinDir();
  for (const name of ['whisper-server', 'whisper-cli']) {
    const ext = process.platform === 'win32' ? '.exe' : '';
    const candidate = path.join(binDir, name + ext);
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function listSpeechModels(preferredModelId?: string): SpeechModelEntry[] {
  const entries: SpeechModelEntry[] = [];
  const modelsDir = speechModelsDir();
  const sModelsDir = sherpaModelsDir();
  const seenFiles = new Set<string>();
  const seenSherpaDirs = new Set<string>();

  for (const spec of SPEECH_MODEL_CATALOG) {
    if (spec.engine === 'sherpa_onnx') {
      const targetDir = path.join(sModelsDir, spec.id);
      const exists = hasOnnxFiles(targetDir);
      if (exists) seenSherpaDirs.add(spec.id);
      entries.push({
        id: spec.id,
        engine: 'sherpa_onnx',
        sherpaKind: spec.sherpaKind,
        modelFormat: spec.modelFormat,
        label: spec.label,
        description: spec.description,
        fileName: spec.fileName,
        sizeBytes: spec.sizeBytes,
        source: 'builtin',
        url: spec.url,
        hfRepo: spec.hfRepo,
        installed: exists,
        resolvedPath: exists ? targetDir : null,
        active: false,
        recommended: spec.recommended,
      });
    } else {
      const candidate = path.join(modelsDir, spec.fileName);
      const exists = fs.existsSync(candidate);
      if (exists) seenFiles.add(spec.fileName);
      entries.push({
        id: spec.id,
        engine: 'whisper_cpp',
        modelFormat: 'file',
        label: spec.label,
        description: spec.description,
        fileName: spec.fileName,
        sizeBytes: spec.sizeBytes,
        source: 'builtin',
        url: spec.url,
        installed: exists,
        resolvedPath: exists ? candidate : null,
        active: false,
        recommended: spec.recommended,
      });
    }
  }

  for (const custom of loadCustomSpeechModels()) {
    const engine: SpeechEngineKind = custom.engine === 'sherpa_onnx' ? 'sherpa_onnx' : 'whisper_cpp';
    if (custom.source === 'custom_local') {
      const p = custom.localPath ? path.resolve(custom.localPath) : '';
      const exists =
        engine === 'sherpa_onnx' ? hasOnnxFiles(p) : Boolean(p && fs.existsSync(p));
      let sizeBytes: number | undefined;
      if (exists && engine === 'whisper_cpp') {
        try {
          sizeBytes = fs.statSync(p).size;
        } catch {}
      }
      entries.push({
        id: custom.id,
        engine,
        sherpaKind: custom.sherpaKind,
        modelFormat: engine === 'sherpa_onnx' ? 'directory' : 'file',
        label: custom.label,
        description: custom.description || `Local model: ${p}`,
        fileName: custom.fileName || path.basename(p),
        sizeBytes,
        source: 'custom_local',
        localPath: custom.localPath,
        installed: exists,
        resolvedPath: exists ? p : null,
        active: false,
      });
    } else if (engine === 'sherpa_onnx') {
      const targetDir = path.join(sModelsDir, custom.id);
      const exists = hasOnnxFiles(targetDir);
      if (exists) seenSherpaDirs.add(custom.id);
      const hfRepo = custom.url ? isHuggingFaceModelUrl(custom.url) || undefined : undefined;
      entries.push({
        id: custom.id,
        engine: 'sherpa_onnx',
        sherpaKind: custom.sherpaKind,
        modelFormat: hfRepo ? 'hf_repo' : 'archive',
        label: custom.label,
        description: custom.description || `Custom Sherpa-ONNX model`,
        fileName: custom.fileName,
        source: 'custom_url',
        url: custom.url,
        hfRepo,
        installed: exists,
        resolvedPath: exists ? targetDir : null,
        active: false,
      });
    } else {
      const candidate = path.join(modelsDir, path.basename(custom.fileName));
      const exists = fs.existsSync(candidate);
      if (exists) seenFiles.add(path.basename(candidate));
      let sizeBytes: number | undefined;
      if (exists) {
        try {
          sizeBytes = fs.statSync(candidate).size;
        } catch {}
      }
      entries.push({
        id: custom.id,
        engine: 'whisper_cpp',
        modelFormat: 'file',
        label: custom.label,
        description: custom.description || `Custom URL model (${custom.fileName})`,
        fileName: custom.fileName,
        sizeBytes,
        source: 'custom_url',
        url: custom.url,
        installed: exists,
        resolvedPath: exists ? candidate : null,
        active: false,
      });
    }
  }

  if (fs.existsSync(modelsDir)) {
    try {
      for (const f of fs.readdirSync(modelsDir)) {
        if ((!f.endsWith('.bin') && !f.includes('ggml')) || f.endsWith('.part')) continue;
        if (seenFiles.has(f)) continue;
        const full = path.join(modelsDir, f);
        let sizeBytes: number | undefined;
        try {
          const st = fs.statSync(full);
          if (!st.isFile()) continue;
          sizeBytes = st.size;
        } catch {
          continue;
        }
        entries.push({
          id: `local:${f}`,
          engine: 'whisper_cpp',
          modelFormat: 'file',
          label: f,
          description: `Discovered GGML file in ${modelsDir}`,
          fileName: f,
          sizeBytes,
          source: 'custom_local',
          localPath: full,
          installed: true,
          resolvedPath: full,
          active: false,
        });
      }
    } catch {
      // ignore
    }
  }

  if (fs.existsSync(sModelsDir)) {
    try {
      for (const d of fs.readdirSync(sModelsDir, { withFileTypes: true })) {
        if (!d.isDirectory() || seenSherpaDirs.has(d.name)) continue;
        const full = path.join(sModelsDir, d.name);
        if (!hasOnnxFiles(full)) continue;
        entries.push({
          id: `sherpa-local:${d.name}`,
          engine: 'sherpa_onnx',
          modelFormat: 'directory',
          label: d.name,
          description: `Discovered Sherpa-ONNX model in ${sModelsDir}`,
          fileName: d.name,
          source: 'custom_local',
          localPath: full,
          installed: true,
          resolvedPath: full,
          active: false,
        });
      }
    } catch {
      // ignore
    }
  }

  let activeEntry: SpeechModelEntry | undefined;
  if (preferredModelId) {
    activeEntry = entries.find(
      (e) =>
        e.installed &&
        (e.id === preferredModelId ||
          e.fileName === preferredModelId ||
          e.id.includes(preferredModelId)),
    );
  }
  if (!activeEntry) {
    activeEntry = entries.find((e) => e.installed);
  }
  if (activeEntry) {
    activeEntry.active = true;
  }

  return entries;
}

export function listInstalledWhisperModelFiles(): string[] {
  const fromEntries = listSpeechModels()
    .filter((m) => m.engine === 'whisper_cpp' && m.installed && m.resolvedPath)
    .map((m) => m.resolvedPath!);
  const extraDirs = [
    path.join(os.homedir(), '.cache', 'whisper'),
    path.join(os.homedir(), '.local', 'share', 'whisper'),
    path.join(os.homedir(), '.local', 'share', 'whisper.cpp'),
    path.join(os.homedir(), 'whisper.cpp', 'models'),
  ];
  const out = [...fromEntries];
  const seen = new Set(out);
  for (const d of extraDirs) {
    if (!fs.existsSync(d)) continue;
    try {
      for (const f of fs.readdirSync(d)) {
        if ((f.endsWith('.bin') || f.includes('ggml')) && !f.endsWith('.part')) {
          const full = path.join(d, f);
          if (!seen.has(full)) {
            seen.add(full);
            out.push(full);
          }
        }
      }
    } catch {
      // ignore
    }
  }
  return out;
}

export function resolveActiveModelPath(preferredModelId?: string): string | null {
  const models = listSpeechModels(preferredModelId);
  const active = models.find((m) => m.active && m.resolvedPath);
  if (active?.resolvedPath) return active.resolvedPath;

  const extra = listInstalledWhisperModelFiles();
  return extra[0] || null;
}

export function addCustomSpeechModel(
  input: CustomSpeechModelInput,
): { ok: boolean; model?: SpeechModelEntry; error?: string } {
  const label = (input.label || '').trim();
  if (!label) {
    return { ok: false, error: 'Model name is required.' };
  }
  const description = (input.description || '').trim();
  const id = `custom_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const customList = loadCustomSpeechModels();

  const engine: SpeechEngineKind = input.engine === 'sherpa_onnx' ? 'sherpa_onnx' : 'whisper_cpp';
  if (input.source === 'custom_url') {
    const rawUrl = (input.url || '').trim();
    if (!/^https?:\/\//i.test(rawUrl)) {
      return { ok: false, error: 'A valid http:// or https:// download URL is required.' };
    }
    let fileName = deriveSafeBinFileName(rawUrl, id);
    if (
      SPEECH_MODEL_CATALOG.some((m) => m.fileName === fileName) ||
      customList.some((m) => m.fileName === fileName)
    ) {
      fileName = `${id}-${fileName}`;
    }
    customList.push({
      id,
      engine,
      sherpaKind: input.sherpaKind,
      label,
      description: description || `Custom model from URL`,
      source: 'custom_url',
      fileName,
      url: rawUrl,
    });
    saveCustomSpeechModels(customList);
  } else {
    const rawPath = (input.localPath || '').trim();
    if (!rawPath) {
      return { ok: false, error: 'Local model path is required.' };
    }
    const resolved = path.resolve(rawPath);
    if (!fs.existsSync(resolved)) {
      return { ok: false, error: `Model path does not exist: ${resolved}` };
    }
    try {
      const st = fs.statSync(resolved);
      if (engine === 'sherpa_onnx') {
        if (!st.isDirectory() && !st.isFile()) {
          return { ok: false, error: `Selected path is invalid: ${resolved}` };
        }
      } else if (!st.isFile()) {
        return { ok: false, error: `Selected path is not a file: ${resolved}` };
      }
    } catch {
      return { ok: false, error: `Cannot read path: ${resolved}` };
    }
    customList.push({
      id,
      engine,
      sherpaKind: input.sherpaKind,
      label,
      description: description || `Local model`,
      source: 'custom_local',
      fileName: path.basename(resolved),
      localPath: resolved,
    });
    saveCustomSpeechModels(customList);
  }

  const created = listSpeechModels().find((m) => m.id === id);
  return { ok: true, model: created };
}

export function updateCustomSpeechModel(
  id: string,
  patch: Partial<CustomSpeechModelInput>,
): { ok: boolean; model?: SpeechModelEntry; error?: string } {
  const customList = loadCustomSpeechModels();
  const idx = customList.findIndex((m) => m.id === id);
  if (idx === -1) {
    return { ok: false, error: 'Only custom models can be edited.' };
  }
  const existing = customList[idx];
  const nextLabel = patch.label !== undefined ? patch.label.trim() : existing.label;
  if (!nextLabel) {
    return { ok: false, error: 'Model name cannot be empty.' };
  }
  const nextDesc = patch.description !== undefined ? patch.description.trim() : existing.description;
  if (patch.engine !== undefined) existing.engine = patch.engine;
  if (patch.sherpaKind !== undefined) existing.sherpaKind = patch.sherpaKind;

  if (existing.source === 'custom_url') {
    const nextUrl = patch.url !== undefined ? patch.url.trim() : existing.url || '';
    if (!/^https?:\/\//i.test(nextUrl)) {
      return { ok: false, error: 'A valid http:// or https:// download URL is required.' };
    }
    existing.label = nextLabel;
    existing.description = nextDesc;
    existing.url = nextUrl;
  } else {
    const nextPath = patch.localPath !== undefined ? patch.localPath.trim() : existing.localPath || '';
    const resolved = path.resolve(nextPath);
    if (!nextPath || !fs.existsSync(resolved)) {
      return { ok: false, error: `Local model path does not exist: ${resolved}` };
    }
    existing.label = nextLabel;
    existing.description = nextDesc;
    existing.localPath = resolved;
    existing.fileName = path.basename(resolved);
  }

  customList[idx] = existing;
  saveCustomSpeechModels(customList);
  const updated = listSpeechModels().find((m) => m.id === id);
  return { ok: true, model: updated };
}

export function getSpeechStatus(settings?: Partial<AppSettings>): SpeechStatus {
  const hasGemini = Boolean(resolveSpeechApiKey());
  const hasOpenAi = Boolean(resolveOpenAiKey());
  const hasGroq = Boolean(resolveGroqKey());
  const hasDashScope = Boolean(resolveDashScopeKey());
  const hasCloudKey = hasGemini || hasOpenAi || hasGroq || hasDashScope;

  const whisperBin = findManagedWhisperBinary([
    'whisper-server',
    'whisper-cli',
    'whisper-cpp',
    'whisper.cpp',
  ]);
  const sherpaBin = findManagedSherpaBinary();
  const externalCli = findExecutableInPath(['whisper', 'faster-whisper', 'vosk-transcriber']);
  const serverOrCli = whisperBin || sherpaBin || (externalCli && !externalCli.includes('/tmp/.mount_') ? externalCli : null);
  const managedRuntimePath = findManagedOnlyRuntimePath();
  const models = listSpeechModels(settings?.speechModel);
  const activeEntry = models.find((m) => m.active) || null;
  const activeModelPath = activeEntry?.resolvedPath || resolveActiveModelPath(settings?.speechModel);
  const installedIds = models.filter((m) => m.installed).map((m) => m.id);
  const hasCustomLocalBackend = Boolean(
    settings?.localSpeechUrl?.trim() || settings?.localSpeechCommand?.trim(),
  );

  return {
    hasCloudKey,
    cloudProviders: {
      gemini: hasGemini,
      openai: hasOpenAi,
      groq: hasGroq,
      dashscope: hasDashScope,
    },
    hasLocalEngine: Boolean(serverOrCli || hasCustomLocalBackend),
    hasCustomLocalBackend,
    hasLocalModel: Boolean(activeModelPath || hasCustomLocalBackend),
    managedRuntimeInstalled: Boolean(managedRuntimePath || sherpaBin),
    managedRuntimePath: managedRuntimePath || sherpaBin,
    runtimes: {
      whisperCpp: { installed: Boolean(whisperBin), path: whisperBin },
      sherpaOnnx: { installed: Boolean(sherpaBin), path: sherpaBin },
    },
    installedModels: installedIds,
    activeModelId: activeEntry?.id || null,
    activeModelPath,
    activeEngine: activeEntry?.engine || null,
    engineBinary: serverOrCli,
    catalog: SPEECH_MODEL_CATALOG,
    models,
  };
}

export async function downloadModelFile(
  url: string,
  destPath: string,
  onProgress?: (info: { downloadedBytes: number; totalBytes: number; percent: number }) => void,
  signal?: AbortSignal,
): Promise<void> {
  fs.mkdirSync(path.dirname(destPath), { recursive: true });
  const partPath = `${destPath}.part`;
  if (fs.existsSync(partPath)) {
    fs.rmSync(partPath, { force: true });
  }

  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok || !res.body) {
    throw new Error(`HTTP ${res.status} downloading ${url}`);
  }

  const totalHeader = Number(res.headers.get('content-length') || 0);
  const totalBytes = Number.isFinite(totalHeader) ? totalHeader : 0;

  const outStream = fs.createWriteStream(partPath);
  const reader = res.body.getReader();
  let downloadedBytes = 0;
  let lastEmitAt = 0;

  try {
    while (true) {
      if (signal?.aborted) {
        throw new Error('Download cancelled');
      }
      const { done, value } = await reader.read();
      if (done) break;
      if (value && value.byteLength > 0) {
        await new Promise<void>((resolve, reject) => {
          const ok = outStream.write(Buffer.from(value), (err) => {
            if (err) reject(err);
          });
          if (ok) resolve();
          else outStream.once('drain', resolve);
        });
        downloadedBytes += value.byteLength;
        const now = Date.now();
        if (now - lastEmitAt >= 120) {
          lastEmitAt = now;
          const pct =
            totalBytes > 0 ? Math.min(99, Math.round((downloadedBytes / totalBytes) * 100)) : 0;
          onProgress?.({ downloadedBytes, totalBytes, percent: pct });
        }
      }
    }
    await new Promise<void>((resolve, reject) => {
      outStream.on('error', reject);
      outStream.end(() => resolve());
    });
    fs.renameSync(partPath, destPath);
    onProgress?.({ downloadedBytes, totalBytes: totalBytes || downloadedBytes, percent: 100 });
  } catch (err) {
    try {
      outStream.destroy();
    } catch {}
    try {
      if (fs.existsSync(partPath)) fs.rmSync(partPath, { force: true });
    } catch {}
    throw err;
  }
}

let activeInstallAbort: AbortController | null = null;

export function cancelLocalWhisperInstall(): void {
  if (activeInstallAbort) {
    activeInstallAbort.abort();
    activeInstallAbort = null;
  }
}

function runStreamingCommand(
  cmd: string,
  args: string[],
  cwd: string | undefined,
  signal: AbortSignal,
  onLine: (line: string) => void,
): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawn(cmd, args, {
      cwd,
      env: {
        ...process.env,
        PATH: `${path.join(os.homedir(), '.local', 'bin')}:/home/linuxbrew/.linuxbrew/bin:${process.env.PATH || ''}`,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const onAbort = () => {
      try {
        proc.kill('SIGTERM');
      } catch {}
    };
    signal.addEventListener('abort', onAbort, { once: true });

    const forward = (chunk: Buffer) => {
      const lines = chunk.toString('utf8').split(/\r?\n/).filter(Boolean);
      for (const l of lines) onLine(l.trim());
    };
    proc.stdout?.on('data', forward);
    proc.stderr?.on('data', forward);
    proc.on('error', () => {
      signal.removeEventListener('abort', onAbort);
      resolve(false);
    });
    proc.on('close', (code) => {
      signal.removeEventListener('abort', onAbort);
      resolve(code === 0);
    });
  });
}

function createPersistentStagingDir(prefix: string): string {
  const base = speechStagingDir();
  fs.mkdirSync(base, { recursive: true });
  return fs.mkdtempSync(path.join(base, prefix));
}

async function ensureWhisperEngineBinary(
  onProgress: (p: SpeechInstallProgress) => void,
  modelId: string,
  signal: AbortSignal,
): Promise<string | null> {
  const existing = findManagedWhisperBinary(['whisper-server', 'whisper-cli']);
  if (existing) return existing;

  const asset = resolveWhisperBinaryAsset();
  if (asset) {
    const stagingDir = createPersistentStagingDir('runtime-');
    try {
      const archivePath = path.join(stagingDir, asset.fileName);
      const extractDir = path.join(stagingDir, 'out');
      onProgress({
        modelId,
        stage: 'installing_engine',
        percent: 10,
        detail: `Downloading optional runtime (${asset.binaryName})...`,
      });
      await downloadModelFile(
        asset.url,
        archivePath,
        ({ percent }) => {
          onProgress({
            modelId,
            stage: 'installing_engine',
            percent: Math.min(75, Math.max(10, Math.round(percent * 0.75))),
            detail: `Downloading optional runtime (${percent}%)...`,
          });
        },
        signal,
      );
      onProgress({
        modelId,
        stage: 'installing_engine',
        percent: 85,
        detail: 'Extracting optional offline speech runtime...',
      });
      await extractArchive(archivePath, extractDir);
      const extractedBin = findFileRecursive(extractDir, asset.binaryName);
      if (extractedBin) {
        fs.mkdirSync(speechBinDir(), { recursive: true });
        const destBin = path.join(speechBinDir(), asset.binaryName);
        fs.copyFileSync(extractedBin, destBin);
        if (process.platform !== 'win32') {
          fs.chmodSync(destBin, 0o755);
        }
        const verified = findManagedWhisperBinary(['whisper-server', 'whisper-cli']);
        if (verified) return verified;
      }
    } catch (err) {
      if (signal.aborted) throw err;
    } finally {
      try {
        fs.rmSync(stagingDir, { recursive: true, force: true });
      } catch {}
    }
  }

  const brew = findExecutableInPath(['brew']);
  if (brew) {
    onProgress({
      modelId,
      stage: 'installing_engine',
      percent: 10,
      detail: 'Installing whisper-cpp via Homebrew...',
    });
    const ok = await runStreamingCommand(brew, ['install', 'whisper-cpp'], undefined, signal, (line) => {
      onProgress({
        modelId,
        stage: 'installing_engine',
        percent: 45,
        detail: line.slice(0, 100),
      });
    });
    if (ok) {
      const bin = findManagedWhisperBinary(['whisper-server', 'whisper-cli']);
      if (bin) return bin;
    }
  }

  const cmake = findExecutableInPath(['cmake']);
  const tarBin = findExecutableInPath(['tar']);
  const makeBin = findExecutableInPath(['make']);
  const cxx = findExecutableInPath(['g++', 'clang++', 'c++']);
  if (cmake && tarBin && makeBin && cxx) {
    const stagingSrc = createPersistentStagingDir('src-build-');
    try {
      const tgz = path.join(stagingSrc, 'whisper.tar.gz');
      onProgress({
        modelId,
        stage: 'installing_engine',
        percent: 15,
        detail: 'Downloading whisper.cpp source v1.9.6...',
      });
      await downloadModelFile(
        'https://github.com/ggml-org/whisper.cpp/archive/refs/tags/v1.9.6.tar.gz',
        tgz,
        undefined,
        signal,
      );
      await runStreamingCommand(tarBin, ['-xzf', tgz, '-C', stagingSrc], undefined, signal, () => {});
      const srcDir = fs.readdirSync(stagingSrc).find((d) => d.startsWith('whisper.cpp-'));
      if (srcDir) {
        const fullSrc = path.join(stagingSrc, srcDir);
        const buildDir = path.join(fullSrc, 'build');
        onProgress({
          modelId,
          stage: 'installing_engine',
          percent: 35,
          detail: 'Configuring whisper.cpp CMake build...',
        });
        const cfgOk = await runStreamingCommand(
          cmake,
          [
            '-B',
            buildDir,
            '-DWHISPER_BUILD_EXAMPLES=ON',
            '-DWHISPER_BUILD_SERVER=ON',
            '-DBUILD_SHARED_LIBS=OFF',
            '-DCMAKE_BUILD_TYPE=Release',
          ],
          fullSrc,
          signal,
          (line) => {
            onProgress({ modelId, stage: 'installing_engine', percent: 45, detail: line.slice(0, 90) });
          },
        );
        if (cfgOk) {
          const jobs = String(Math.min(8, Math.max(2, os.cpus().length || 4)));
          onProgress({
            modelId,
            stage: 'installing_engine',
            percent: 60,
            detail: `Compiling whisper-server & whisper-cli (${jobs} threads)...`,
          });
          const buildOk = await runStreamingCommand(
            cmake,
            ['--build', buildDir, '--target', 'whisper-server', 'whisper-cli', '-j', jobs],
            fullSrc,
            signal,
            (line) => {
              onProgress({ modelId, stage: 'installing_engine', percent: 80, detail: line.slice(0, 90) });
            },
          );
          if (buildOk) {
            fs.mkdirSync(speechBinDir(), { recursive: true });
            for (const name of ['whisper-server', 'whisper-cli']) {
              const built = path.join(buildDir, 'bin', name);
              if (fs.existsSync(built)) {
                fs.copyFileSync(built, path.join(speechBinDir(), name));
                fs.chmodSync(path.join(speechBinDir(), name), 0o755);
              }
            }
            const bin = findManagedWhisperBinary(['whisper-server', 'whisper-cli']);
            if (bin) return bin;
          }
        }
      }
    } finally {
      try {
        fs.rmSync(stagingSrc, { recursive: true, force: true });
      } catch {}
    }
  }

  return null;
}

async function ensureSherpaEngineBinary(
  onProgress: (p: SpeechInstallProgress) => void,
  modelId: string,
  signal: AbortSignal,
): Promise<string | null> {
  const existing = findManagedSherpaBinary();
  if (existing) return existing;

  const asset = resolveSherpaBinaryAsset();
  if (!asset) return null;

  const stagingDir = createPersistentStagingDir('sherpa-runtime-');
  try {
    const archivePath = path.join(stagingDir, asset.fileName);
    const extractDir = path.join(stagingDir, 'out');
    onProgress({
      modelId,
      stage: 'installing_engine',
      percent: 10,
      detail: `Downloading sherpa-onnx ${SHERPA_RUNTIME_VERSION} runtime...`,
    });
    await downloadModelFile(
      asset.url,
      archivePath,
      ({ percent }) => {
        onProgress({
          modelId,
          stage: 'installing_engine',
          percent: Math.min(75, Math.max(10, Math.round(percent * 0.75))),
          detail: `Downloading sherpa-onnx runtime (${percent}%)...`,
        });
      },
      signal,
    );
    onProgress({
      modelId,
      stage: 'installing_engine',
      percent: 85,
      detail: 'Extracting sherpa-onnx static runtime...',
    });
    await extractArchive(archivePath, extractDir);
    const extractedBin = findFileRecursive(extractDir, asset.binaryName);
    if (extractedBin) {
      fs.mkdirSync(speechBinDir(), { recursive: true });
      const destBin = path.join(speechBinDir(), asset.binaryName);
      fs.copyFileSync(extractedBin, destBin);
      if (process.platform !== 'win32') {
        fs.chmodSync(destBin, 0o755);
      }
      return findManagedSherpaBinary();
    }
  } catch (err) {
    if (signal.aborted) throw err;
  } finally {
    try {
      fs.rmSync(stagingDir, { recursive: true, force: true });
    } catch {}
  }
  return null;
}

interface HfTreeEntry {
  type: 'file' | 'directory';
  path: string;
  size?: number;
}

async function listHfRepoFiles(repoId: string, subPath = '', signal?: AbortSignal): Promise<HfTreeEntry[]> {
  const url = `https://huggingface.co/api/models/${repoId}/tree/main${subPath ? `/${subPath}` : ''}`;
  const res = await fetch(url, { signal, redirect: 'follow' });
  if (!res.ok) throw new Error(`HTTP ${res.status} querying HuggingFace repo ${repoId}`);
  const items = (await res.json()) as HfTreeEntry[];
  const out: HfTreeEntry[] = [];
  for (const item of items) {
    if (item.type === 'directory' && (item.path === 'tokenizer' || item.path.endsWith('/tokenizer'))) {
      const nested = await listHfRepoFiles(repoId, item.path, signal);
      out.push(...nested);
    } else if (item.type === 'file') {
      if (
        /\.(onnx|onnx\.data|txt|json|model|vocab|tiktoken)$/i.test(item.path) ||
        item.path.startsWith('tokenizer/')
      ) {
        if (!item.path.endsWith('.gitattributes')) {
          out.push(item);
        }
      }
    }
  }
  return out;
}

async function downloadHuggingFaceModelRepo(
  repoId: string,
  destDir: string,
  expectedBytes: number,
  modelId: string,
  onProgress: (p: SpeechInstallProgress) => void,
  signal: AbortSignal,
): Promise<void> {
  const files = await listHfRepoFiles(repoId, '', signal);
  if (files.length === 0) {
    throw new Error(`No ONNX model files found in HuggingFace repo ${repoId}`);
  }
  const totalBytes = files.reduce((acc, f) => acc + (f.size || 0), 0) || expectedBytes;
  const staging = createPersistentStagingDir('hf-model-');
  try {
    let completedBytes = 0;
    for (const file of files) {
      if (signal.aborted) throw new Error('Download cancelled');
      const rel = file.path.replace(/^\/+/, '');
      const localTarget = path.join(staging, rel);
      const rawUrl = `https://huggingface.co/${repoId}/resolve/main/${rel}`;
      await downloadModelFile(
        rawUrl,
        localTarget,
        ({ downloadedBytes }) => {
          const aggregate = completedBytes + downloadedBytes;
          const pct = totalBytes > 0 ? Math.min(99, Math.round((aggregate / totalBytes) * 100)) : 0;
          const dlMb = (aggregate / (1024 * 1024)).toFixed(1);
          const totLabel = totalBytes > 0 ? ` / ${(totalBytes / (1024 * 1024)).toFixed(0)} MB` : ' MB';
          onProgress({
            modelId,
            stage: 'downloading_model',
            percent: pct,
            downloadedBytes: aggregate,
            totalBytes,
            detail: `Downloading ${path.basename(rel)}: ${dlMb}${totLabel} (${pct}%)`,
          });
        },
        signal,
      );
      completedBytes += file.size || (fs.existsSync(localTarget) ? fs.statSync(localTarget).size : 0);
    }
    fs.rmSync(destDir, { recursive: true, force: true });
    fs.mkdirSync(path.dirname(destDir), { recursive: true });
    fs.renameSync(staging, destDir);
  } catch (err) {
    try {
      fs.rmSync(staging, { recursive: true, force: true });
    } catch {}
    throw err;
  }
}

export async function installLocalWhisper(
  modelId: string,
  onProgress: (p: SpeechInstallProgress) => void,
): Promise<{ ok: boolean; modelPath?: string; engineBinary?: string | null; error?: string }> {
  const entry = listSpeechModels().find((m) => m.id === modelId) ?? listSpeechModels()[0];
  if (!entry) {
    return { ok: false, error: `Unknown speech model: ${modelId}` };
  }
  if (activeInstallAbort) {
    activeInstallAbort.abort();
  }
  const abort = new AbortController();
  activeInstallAbort = abort;

  try {
    const isSherpa = entry.engine === 'sherpa_onnx';
    const engineBinary = isSherpa
      ? await ensureSherpaEngineBinary(onProgress, entry.id, abort.signal)
      : await ensureWhisperEngineBinary(onProgress, entry.id, abort.signal);
    if (!engineBinary) {
      const runtimeName = isSherpa ? 'sherpa-onnx' : 'whisper.cpp';
      const msg = `Unable to set up optional ${runtimeName} runtime (check internet access or configure an external local/cloud speech provider).`;
      onProgress({ modelId: entry.id, stage: 'error', percent: 0, detail: msg });
      return { ok: false, error: msg };
    }

    if (entry.source === 'custom_local') {
      const target = entry.resolvedPath || entry.localPath || '';
      if (!target || !fs.existsSync(target)) {
        const msg = `Local model path missing: ${target}`;
        onProgress({ modelId: entry.id, stage: 'error', percent: 0, detail: msg });
        return { ok: false, error: msg };
      }
      onProgress({ modelId: entry.id, stage: 'done', percent: 100, detail: `${entry.label} ready` });
      return { ok: true, modelPath: target, engineBinary };
    }

    const downloadUrl = entry.url;
    if (!downloadUrl) {
      return { ok: false, error: 'Model entry has no download URL.' };
    }

    if (isSherpa) {
      const destDir = path.join(sherpaModelsDir(), entry.id);
      if (!hasOnnxFiles(destDir)) {
        const hfRepo = entry.hfRepo || isHuggingFaceModelUrl(downloadUrl);
        if (hfRepo) {
          onProgress({
            modelId: entry.id,
            stage: 'downloading_model',
            percent: 0,
            downloadedBytes: 0,
            totalBytes: entry.sizeBytes || 0,
            detail: `Fetching ${entry.label} files...`,
          });
          await downloadHuggingFaceModelRepo(
            hfRepo,
            destDir,
            entry.sizeBytes || 0,
            entry.id,
            onProgress,
            abort.signal,
          );
        } else {
          const staging = createPersistentStagingDir('sherpa-model-');
          try {
            const archivePath = path.join(staging, path.basename(entry.fileName));
            const extractDir = path.join(staging, 'extracted');
            const expectedBytes = entry.sizeBytes || 0;
            onProgress({
              modelId: entry.id,
              stage: 'downloading_model',
              percent: 0,
              downloadedBytes: 0,
              totalBytes: expectedBytes,
              detail: `Downloading ${entry.label}...`,
            });
            await downloadModelFile(
              downloadUrl,
              archivePath,
              ({ downloadedBytes, totalBytes, percent }) => {
                const dlMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
                const denom = totalBytes || expectedBytes;
                const totLabel = denom > 0 ? ` / ${(denom / (1024 * 1024)).toFixed(0)} MB` : ' MB';
                onProgress({
                  modelId: entry.id,
                  stage: 'downloading_model',
                  percent: Math.min(92, Math.round(percent * 0.92)),
                  downloadedBytes,
                  totalBytes: denom,
                  detail: `Downloading model: ${dlMb}${totLabel} (${percent}%)`,
                });
              },
              abort.signal,
            );
            onProgress({
              modelId: entry.id,
              stage: 'verifying',
              percent: 95,
              detail: `Extracting ${entry.label}...`,
            });
            await extractArchive(archivePath, extractDir);
            fs.rmSync(destDir, { recursive: true, force: true });
            fs.mkdirSync(path.dirname(destDir), { recursive: true });
            fs.renameSync(extractDir, destDir);
          } finally {
            try {
              fs.rmSync(staging, { recursive: true, force: true });
            } catch {}
          }
        }
      }

      onProgress({
        modelId: entry.id,
        stage: 'done',
        percent: 100,
        detail: `${entry.label} ready`,
      });
      return { ok: true, modelPath: destDir, engineBinary };
    }

    const destPath = path.join(speechModelsDir(), path.basename(entry.fileName));
    if (!fs.existsSync(destPath)) {
      const expectedBytes = entry.sizeBytes || 0;
      onProgress({
        modelId: entry.id,
        stage: 'downloading_model',
        percent: 0,
        downloadedBytes: 0,
        totalBytes: expectedBytes,
        detail: `Downloading ${entry.label}...`,
      });
      await downloadModelFile(
        downloadUrl,
        destPath,
        ({ downloadedBytes, totalBytes, percent }) => {
          const dlMb = (downloadedBytes / (1024 * 1024)).toFixed(1);
          const denom = totalBytes || expectedBytes;
          const totLabel = denom > 0 ? ` / ${(denom / (1024 * 1024)).toFixed(0)} MB` : ' MB';
          onProgress({
            modelId: entry.id,
            stage: 'downloading_model',
            percent,
            downloadedBytes,
            totalBytes: denom,
            detail: `Downloading model: ${dlMb}${totLabel} (${percent}%)`,
          });
        },
        abort.signal,
      );
    }

    onProgress({
      modelId: entry.id,
      stage: 'done',
      percent: 100,
      detail: `${entry.label} ready`,
    });
    return { ok: true, modelPath: destPath, engineBinary };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    onProgress({ modelId: entry.id, stage: 'error', percent: 0, detail: msg });
    return { ok: false, error: msg };
  } finally {
    if (activeInstallAbort === abort) {
      activeInstallAbort = null;
    }
  }
}

export function deleteLocalWhisperModel(modelId: string, removeEntry = false): boolean {
  const customList = loadCustomSpeechModels();
  const customIdx = customList.findIndex((m) => m.id === modelId);
  if (customIdx !== -1) {
    const custom = customList[customIdx];
    if (custom.source === 'custom_local') {
      if (managedServerModelPath === custom.localPath) {
        shutdownManagedWhisperServer();
      }
      customList.splice(customIdx, 1);
      saveCustomSpeechModels(customList);
      return true;
    }
    const target =
      custom.engine === 'sherpa_onnx'
        ? path.join(sherpaModelsDir(), custom.id)
        : path.join(speechModelsDir(), path.basename(custom.fileName));
    if (managedServerModelPath === target) {
      shutdownManagedWhisperServer();
    }
    let deleted = false;
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      deleted = true;
    }
    if (removeEntry) {
      customList.splice(customIdx, 1);
      saveCustomSpeechModels(customList);
      deleted = true;
    }
    return deleted;
  }

  if (modelId.startsWith('local:')) {
    const fileName = path.basename(modelId.slice('local:'.length));
    const target = path.join(speechModelsDir(), fileName);
    if (managedServerModelPath === target) {
      shutdownManagedWhisperServer();
    }
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
      return true;
    }
    return false;
  }

  if (modelId.startsWith('sherpa-local:')) {
    const dirName = path.basename(modelId.slice('sherpa-local:'.length));
    const target = path.join(sherpaModelsDir(), dirName);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { recursive: true, force: true });
      return true;
    }
    return false;
  }

  const spec = SPEECH_MODEL_CATALOG.find((m) => m.id === modelId);
  if (spec?.engine === 'sherpa_onnx') {
    const targetDir = path.join(sherpaModelsDir(), spec.id);
    if (fs.existsSync(targetDir)) {
      fs.rmSync(targetDir, { recursive: true, force: true });
      return true;
    }
    return false;
  }
  const fileName = spec ? spec.fileName : modelId;
  const target = path.join(speechModelsDir(), path.basename(fileName));
  if (managedServerModelPath === target) {
    shutdownManagedWhisperServer();
  }
  if (fs.existsSync(target)) {
    fs.rmSync(target, { force: true });
    return true;
  }
  return false;
}

export function uninstallLocalWhisperRuntime(engine?: SpeechEngineKind): boolean {
  if (!engine || engine === 'whisper_cpp') {
    shutdownManagedWhisperServer();
  }
  const binDir = speechBinDir();
  if (!fs.existsSync(binDir)) return false;
  const whisperBins = ['whisper-server', 'whisper-server.exe', 'whisper-cli', 'whisper-cli.exe'];
  const sherpaBins = ['sherpa-onnx-offline', 'sherpa-onnx-offline.exe'];
  const targets =
    engine === 'whisper_cpp'
      ? whisperBins
      : engine === 'sherpa_onnx'
        ? sherpaBins
        : [...whisperBins, ...sherpaBins];
  let removed = false;
  for (const name of targets) {
    const target = path.join(binDir, name);
    if (fs.existsSync(target)) {
      fs.rmSync(target, { force: true });
      removed = true;
    }
  }
  return removed;
}

let managedServerProc: ChildProcess | null = null;
let managedServerPort = 0;
let managedServerModelPath = '';
let managedServerIdleTimer: NodeJS.Timeout | null = null;
let managedServerStarting: Promise<string | null> | null = null;

function resetManagedServerIdleTimer(): void {
  if (managedServerIdleTimer) clearTimeout(managedServerIdleTimer);
  managedServerIdleTimer = setTimeout(() => {
    shutdownManagedWhisperServer();
  }, 2 * 60 * 1000);
}

export function shutdownManagedWhisperServer(): void {
  if (managedServerIdleTimer) {
    clearTimeout(managedServerIdleTimer);
    managedServerIdleTimer = null;
  }
  const proc = managedServerProc;
  managedServerProc = null;
  managedServerPort = 0;
  managedServerModelPath = '';
  if (proc) {
    try {
      proc.kill('SIGTERM');
    } catch {
      // ignore
    }
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

export async function ensureManagedWhisperServer(modelPath: string): Promise<string | null> {
  if (!modelPath || !fs.existsSync(modelPath)) return null;
  const serverBin = findManagedWhisperBinary(['whisper-server']);
  if (!serverBin) return null;

  if (managedServerProc && managedServerModelPath === modelPath && managedServerPort > 0) {
    resetManagedServerIdleTimer();
    return `http://127.0.0.1:${managedServerPort}/inference`;
  }

  if (managedServerStarting) {
    return managedServerStarting;
  }

  managedServerStarting = (async () => {
    shutdownManagedWhisperServer();
    try {
      const port = await getFreePort();
      if (!port) return null;
      const cpus = Math.min(8, Math.max(2, os.cpus().length || 4));
      const child = spawn(
        serverBin,
        ['-m', modelPath, '--host', '127.0.0.1', '--port', String(port), '-t', String(cpus), '-l', 'auto'],
        {
          stdio: 'ignore',
          detached: false,
          windowsHide: true,
        },
      );
      managedServerProc = child;
      managedServerPort = port;
      managedServerModelPath = modelPath;
      child.once('exit', () => {
        if (managedServerProc === child) {
          managedServerProc = null;
          managedServerPort = 0;
          managedServerModelPath = '';
        }
      });

      const baseUrl = `http://127.0.0.1:${port}`;
      for (let i = 0; i < 60; i++) {
        if (!managedServerProc) return null;
        try {
          const probe = await fetch(baseUrl, { signal: AbortSignal.timeout(400) });
          if (probe.status < 500) {
            resetManagedServerIdleTimer();
            return `${baseUrl}/inference`;
          }
        } catch {
          // still loading model into RAM
        }
        await new Promise((r) => setTimeout(r, 250));
      }
      shutdownManagedWhisperServer();
      return null;
    } catch {
      shutdownManagedWhisperServer();
      return null;
    } finally {
      managedServerStarting = null;
    }
  })();

  return managedServerStarting;
}
