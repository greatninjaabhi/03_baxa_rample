# Synthesizes Rample's original starter music beds (one WAV per track).
import numpy as np, wave, sys, os
SR = 44100
rng = np.random.default_rng(7)
NOTE = {n: i for i, n in enumerate(["C","C#","D","D#","E","F","F#","G","G#","A","A#","B"])}
def hz(name, octave): return 440.0 * 2 ** ((NOTE[name] + 12 * (octave + 1) - 69) / 12)
def chord_freqs(root, quality, octave=3):
    iv = {"maj": [0,4,7,11], "min": [0,3,7,10], "maj7": [0,4,7,11], "min7": [0,3,7,10], "sus": [0,5,7,12], "add9":[0,4,7,14]}[quality]
    base = NOTE[root] + 12 * (octave + 1)
    return [440.0 * 2 ** ((base + i - 69) / 12) for i in iv], 440.0 * 2 ** ((base - 12 - 69) / 12)
def env(n, a, r):
    e = np.ones(n); a = int(a*SR); r = int(r*SR)
    if a: e[:a] = np.linspace(0,1,a)
    if r: e[-r:] *= np.linspace(1,0,r)
    return e
def osc(f, t, kind):
    if kind == "sine": return np.sin(2*np.pi*f*t)
    if kind == "tri": return 2/np.pi*np.arcsin(np.sin(2*np.pi*f*t))
    if kind == "saw":  # soft band-limited saw (few harmonics)
        return sum(np.sin(2*np.pi*f*k*t)/k for k in range(1,7)) * 0.6
    if kind == "square": return sum(np.sin(2*np.pi*f*k*t)/k for k in range(1,9,2)) * 0.7
def lowpass(x, cut):
    a = np.exp(-2*np.pi*cut/SR); y = np.zeros_like(x); s = 0.0
    # vectorised one-pole via lfilter-like cumulative approach
    from itertools import accumulate
    y = np.array(list(accumulate(x, lambda prev, cur: a*prev + (1-a)*cur)))
    return y
def kick(n):
    t = np.arange(n)/SR; f = 50 + 90*np.exp(-t*35)
    return np.sin(2*np.pi*np.cumsum(f)/SR) * np.exp(-t*9)
def hat(n):
    t = np.arange(n)/SR; x = rng.standard_normal(n); x = x - lowpass(x, 6000)
    return x * np.exp(-t*60) * 0.35
def snare(n):
    t = np.arange(n)/SR; x = rng.standard_normal(n)
    return (x*0.5 + np.sin(2*np.pi*190*t)*0.5) * np.exp(-t*18) * 0.6
def make(spec):
    bpm, bars, prog = spec["bpm"], spec["bars"], spec["prog"]
    beat = 60/bpm; bar = 4*beat; total = bars*bar; N = int(total*SR)
    L = np.zeros(N); R = np.zeros(N)
    t_all = np.arange(N)/SR
    for b in range(bars):
        root, q = prog[b % len(prog)]
        freqs, bassf = chord_freqs(root, q, spec.get("oct", 3))
        s = int(b*bar*SR); n = int(bar*SR); t = np.arange(n)/SR
        e = env(n, spec.get("pad_attack", 0.4), 0.5)
        pad = sum(osc(f*(1+d), t, spec["pad"]) for f in freqs for d in (-0.0025, 0.0025)) / (len(freqs)*2)
        L[s:s+n] += pad*e*spec["pad_gain"]; R[s:s+n] += pad*e*spec["pad_gain"]*0.95
        # bass on beats
        for k in range(spec.get("bass_hits", 4)):
            bs = s + int(k*bar/spec.get("bass_hits",4)*SR); bn = int(bar/spec.get("bass_hits",4)*SR*0.9)
            tb = np.arange(bn)/SR; bb = osc(bassf, tb, "tri") * env(bn, 0.01, 0.08) * spec["bass_gain"]
            L[bs:bs+bn] += bb; R[bs:bs+bn] += bb
        # arpeggio / melody
        if spec.get("arp"):
            steps = spec["arp"]; dur = bar/steps
            seq = freqs + [freqs[1]*2, freqs[2]*2]
            for k in range(steps):
                f = seq[(k*spec.get("arp_jump",1)) % len(seq)] * spec.get("arp_oct", 2)
                an = int(dur*SR*0.95); ta = np.arange(an)/SR
                a = osc(f, ta, spec.get("arp_wave","sine")) * np.exp(-ta*spec.get("arp_decay",6)) * spec["arp_gain"]
                st = s + int(k*dur*SR); pan = 0.5 + 0.35*np.sin(k)
                L[st:st+an] += a*(1-pan)*2*0.7; R[st:st+an] += a*pan*2*0.7
        # drums
        if spec.get("drums"):
            for k in range(4):
                st = s + int(k*beat*SR)
                if spec["drums"] in ("four", "full") or k in (0,):
                    kk = kick(int(0.4*SR)) * spec.get("kick_gain", 0.8); L[st:st+len(kk)] += kk; R[st:st+len(kk)] += kk
                if spec["drums"] == "full" and k in (1,3):
                    sn = snare(int(0.25*SR)) * 0.5; L[st:st+len(sn)] += sn; R[st:st+len(sn)] += sn
                for h in (0.5,) if spec["drums"] != "light" else ():
                    hs = st + int(h*beat*SR); hh = hat(int(0.08*SR)); L[hs:hs+len(hh)] += hh*0.6; R[hs:hs+len(hh)] += hh*0.8
                if spec["drums"] == "light" and k in (1,3):
                    hh = hat(int(0.08*SR)); L[st:st+len(hh)] += hh*0.5; R[st:st+len(hh)] += hh*0.6
    # gentle global lowpass for warmth and a short fade at the loop seam
    if spec.get("warm"): L = lowpass(L, spec["warm"]); R = lowpass(R, spec["warm"])
    peak = max(np.abs(L).max(), np.abs(R).max()); L /= peak/0.85; R /= peak/0.85
    fade = int(0.02*SR); L[:fade] *= np.linspace(0,1,fade); R[:fade] *= np.linspace(0,1,fade); L[-fade:] *= np.linspace(1,0,fade); R[-fade:] *= np.linspace(1,0,fade)
    return np.stack([L, R], 1)
TRACKS = {
  "upbeat-sunny-street": dict(bpm=118, bars=16, prog=[("C","maj"),("G","maj"),("A","min"),("F","maj")], pad="saw", pad_gain=0.22, bass_gain=0.35, arp=8, arp_gain=0.18, arp_wave="tri", drums="full", warm=9000),
  "upbeat-good-morning": dict(bpm=124, bars=16, prog=[("D","maj"),("A","maj"),("B","min"),("G","maj")], pad="saw", pad_gain=0.2, bass_gain=0.35, arp=16, arp_gain=0.12, arp_jump=2, drums="four", warm=8000),
  "chill-slow-sunday": dict(bpm=84, bars=12, prog=[("F","maj7"),("E","min7"),("D","min7"),("C","maj7")], pad="sine", pad_gain=0.35, bass_gain=0.3, arp=4, arp_gain=0.15, arp_decay=3, drums="light", warm=4000, pad_attack=0.8),
  "chill-coffee-steam": dict(bpm=78, bars=12, prog=[("A","min7"),("D","min7"),("G","maj"),("C","maj7")], pad="tri", pad_gain=0.3, bass_gain=0.28, arp=8, arp_gain=0.1, arp_decay=4, drums="light", warm=3500, pad_attack=0.9),
  "warm-front-porch": dict(bpm=96, bars=12, prog=[("G","maj"),("E","min"),("C","add9"),("D","sus")], pad="tri", pad_gain=0.3, bass_gain=0.3, arp=8, arp_gain=0.2, arp_wave="tri", arp_decay=5, drums="light", warm=5000),
  "warm-hometown": dict(bpm=90, bars=12, prog=[("C","add9"),("A","min7"),("F","maj7"),("G","sus")], pad="sine", pad_gain=0.32, bass_gain=0.3, arp=6, arp_gain=0.18, arp_decay=4, drums=None, warm=4500),
  "cinematic-open-doors": dict(bpm=70, bars=10, prog=[("D","min"),("A#","maj"),("F","maj"),("C","sus")], pad="saw", pad_gain=0.34, bass_gain=0.4, bass_hits=1, arp=8, arp_gain=0.12, arp_decay=2, drums="kick", kick_gain=0.9, warm=3000, pad_attack=1.2, oct=3),
  "energetic-full-speed": dict(bpm=128, bars=16, prog=[("E","min"),("C","maj"),("G","maj"),("D","maj")], pad="square", pad_gain=0.16, bass_gain=0.42, bass_hits=8, arp=16, arp_gain=0.13, arp_jump=3, arp_wave="square", drums="full", kick_gain=1.0, warm=7000),
  "elegant-golden-hour": dict(bpm=76, bars=12, prog=[("D","maj7"),("B","min7"),("G","maj7"),("A","sus")], pad="sine", pad_gain=0.3, bass_gain=0.25, bass_hits=2, arp=6, arp_gain=0.22, arp_decay=2.5, arp_oct=2, drums=None, warm=6000, pad_attack=1.0),
  "playful-pop-in": dict(bpm=112, bars=16, prog=[("F","maj"),("C","maj"),("D","min"),("A#","maj")], pad="tri", pad_gain=0.2, bass_gain=0.35, bass_hits=8, arp=8, arp_gain=0.22, arp_wave="square", arp_decay=9, arp_jump=2, drums="full", warm=8000),
}
out = sys.argv[1]
for name, spec in TRACKS.items():
    x = make(spec); pcm = (x*32767).astype(np.int16)
    with wave.open(os.path.join(out, name + ".wav"), "wb") as w:
        w.setnchannels(2); w.setsampwidth(2); w.setframerate(SR); w.writeframes(pcm.tobytes())
    print(name, round(len(x)/SR, 1))
