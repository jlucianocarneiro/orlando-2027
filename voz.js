/* ============================================================
   voz.js — Web Worker TTS neural (Guia Orlando 2027)
   Arquitetura: texto → espeak-ng (fonemas) → ONNX → PCM float32
   Vozes Piper (VITS) pt-BR. Cache Storage: orl2027-voz
   Baseado no sistema validado do Guia CJ2027.
   ============================================================ */
const CACHE_NAME = 'orl2027-voz';
const ORT_BASE = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.18.0/dist/';
const PIPER_BASE = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/';

// Catálogo de vozes Piper pt-BR (modelos HuggingFace)
const VOICES = {
  faber: {
    name: 'Faber', family: 'piper',
    onnx: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx',
    json: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/faber/medium/pt_BR-faber-medium.onnx.json'
  },
  edresson: {
    name: 'Edresson', family: 'piper',
    onnx: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/edresson/low/pt_BR-edresson-low.onnx',
    json: 'https://huggingface.co/rhasspy/piper-voices/resolve/main/pt/pt_BR/edresson/low/pt_BR-edresson-low.onnx.json'
  }
};

let ort = null;
let phonemize = null;
const sessions = {};   // {voiceId: InferenceSession}
const configs = {};    // {voiceId: config JSON}

// ---------- Cache helpers ----------
async function cachedFetch(url) {
  const cache = await caches.open(CACHE_NAME);
  let resp = await cache.match(url);
  if (!resp) {
    resp = await fetch(url);
    if (resp.ok) await cache.put(url, resp.clone());
  }
  return resp;
}
async function cachedArrayBuffer(url) { return (await cachedFetch(url)).arrayBuffer(); }
async function cachedJSON(url) { return (await cachedFetch(url)).json(); }

// ---------- Setup runtime ----------
async function loadORT() {
  if (ort) return;
  const jsText = await (await cachedFetch(ORT_BASE + 'ort.min.js')).text();
  const blob = new Blob([jsText], { type: 'application/javascript' });
  importScripts(URL.createObjectURL(blob));
  ort = self.ort;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = ORT_BASE;
}
async function loadPhonemizer() {
  if (phonemize) return;
  const jsText = await (await cachedFetch(PIPER_BASE + 'piper_phonemize.js')).text();
  const blob = new Blob([jsText], { type: 'application/javascript' });
  importScripts(URL.createObjectURL(blob));
  const mod = await self.createPiperPhonemize({
    locateFile: (f) => PIPER_BASE + f
  });
  phonemize = (text, lang) => {
    const out = [];
    mod.phonemize(text, lang, (ph) => out.push(ph));
    return out.join('');
  };
}

// ---------- Carregar voz ----------
async function loadVoice(voiceId) {
  if (sessions[voiceId]) return;
  const v = VOICES[voiceId];
  if (!v) throw new Error('voz desconhecida: ' + voiceId);
  await loadORT();
  await loadPhonemizer();
  const cfg = await cachedJSON(v.json);
  configs[voiceId] = cfg;
  const buf = await cachedArrayBuffer(v.onnx);
  sessions[voiceId] = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
}

// ---------- Fonemas → IDs (Piper) ----------
function phonemesToIds(phonemes, cfg) {
  const map = cfg.phoneme_id_map;
  const ids = [];
  const BOS = map['^'] ? map['^'][0] : 1;
  const EOS = map['$'] ? map['$'][0] : 2;
  const PAD = map['_'] ? map['_'][0] : 0;
  ids.push(BOS);
  for (const ch of phonemes) {
    if (map[ch]) { ids.push(map[ch][0]); ids.push(PAD); }
  }
  ids.push(EOS);
  return ids;
}

// ---------- Normalização de volume ----------
function loud(pcm) {
  let peak = 0;
  for (let i = 0; i < pcm.length; i++) peak = Math.max(peak, Math.abs(pcm[i]));
  if (peak > 0 && peak < 0.9) {
    const g = 0.9 / peak;
    for (let i = 0; i < pcm.length; i++) pcm[i] *= g;
  }
  return pcm;
}

// ---------- Síntese ----------
async function synth(voiceId, text) {
  await loadVoice(voiceId);
  const cfg = configs[voiceId];
  const lang = (cfg.espeak && cfg.espeak.voice) || 'pt-br';
  const phonemes = phonemize(text, lang);
  const ids = phonemesToIds(phonemes, cfg);
  const sess = sessions[voiceId];
  const noiseScale = cfg.inference ? cfg.inference.noise_scale : 0.667;
  const lengthScale = cfg.inference ? cfg.inference.length_scale : 1.0;
  const noiseW = cfg.inference ? cfg.inference.noise_w : 0.8;
  const feeds = {
    input: new ort.Tensor('int64', BigInt64Array.from(ids.map(BigInt)), [1, ids.length]),
    input_lengths: new ort.Tensor('int64', BigInt64Array.from([BigInt(ids.length)]), [1]),
    scales: new ort.Tensor('float32', Float32Array.from([noiseScale, lengthScale, noiseW]), [3])
  };
  const result = await sess.run(feeds);
  const outKey = Object.keys(result)[0];
  const pcm = loud(result[outKey].data);
  const sr = cfg.audio ? cfg.audio.sample_rate : 22050;
  return { pcm, sr };
}

// ---------- Mensagens ----------
self.onmessage = async (e) => {
  const { id, cmd, voiceId, text } = e.data;
  try {
    if (cmd === 'preload') {
      await loadVoice(voiceId);
      self.postMessage({ id, ok: true });
    } else if (cmd === 'synth') {
      const { pcm, sr } = await synth(voiceId, text);
      self.postMessage({ id, ok: true, pcm, sr }, [pcm.buffer]);
    }
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.message || err) });
  }
};
