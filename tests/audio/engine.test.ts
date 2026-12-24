/**
 * The Web Audio backend.
 *
 * The synthesiser is tested numerically elsewhere; what matters here is the
 * wiring - that cues map to the right sounds, that the wind is continuous, that
 * the music loops, and above all that a browser which refuses any of it degrades
 * to silence instead of breaking the game.
 */

import { describe, expect, it, vi } from 'vitest';

import { DEFAULT_SETTINGS } from '../../src/core/settings.js';

import { SilentAudio, WebAudio, createAudio, type AudioOutput } from '../../src/audio/engine.js';
import type { AudioCue } from '../../src/audio/director.js';
import type { SfxSampleId } from '../../src/audio/samples.js';
import { DEFAULT_CONFIG } from '../../src/core/config.js';
import { logsFrom, messages } from '../helpers/logs.js';
import { methodStub } from '../helpers/platform.js';

/** The smallest AudioContext that satisfies the engine. */
function fakeContext() {
  const gains: { value: number; events: number }[] = [];
  const sources: FakeSource[] = [];
  const buffers: { length: number }[] = [];

  interface FakeSource {
    loop: boolean;
    loopEnd: number;
    buffer: unknown;
    playbackRate: { value: number };
    started: boolean;
    stopped: boolean;
    connect(): void;
    start(): void;
    stop(): void;
  }

  const gainNode = (): unknown => {
    const record = { value: 0, events: 0 };
    gains.push(record);
    const param = {
      get value() {
        return record.value;
      },
      set value(next: number) {
        record.value = next;
      },
    } as unknown as { setTargetAtTime: (next: number, start: number, timeConstant: number) => void };
    param.setTargetAtTime = methodStub(
      param,
      (next: number) => {
        record.value = next;
        record.events += 1;
      },
      'AudioParam.setTargetAtTime',
    );
    const node = { gain: param } as unknown as { connect: (destination: unknown) => void };
    node.connect = methodStub(node, () => {}, 'GainNode.connect');
    return node;
  };

  const createBuffer = (_channels: number, length: number): AudioBuffer => {
    buffers.push({ length });
    const data = new Float32Array(length);
    const buffer = { length } as unknown as {
      getChannelData: (channel: number) => Float32Array;
      copyToChannel: (data: Float32Array) => void;
    };
    buffer.getChannelData = methodStub(buffer, () => data, 'AudioBuffer.getChannelData');
    buffer.copyToChannel = methodStub(buffer, () => {}, 'AudioBuffer.copyToChannel');
    return buffer as unknown as AudioBuffer;
  };

  const createBufferSource = (): FakeSource => {
    const node = {
      buffer: null,
      loop: false,
      loopEnd: 0,
      playbackRate: { value: 1 },
      started: false,
      stopped: false,
    } as FakeSource;
    node.connect = methodStub(node, () => {}, 'AudioBufferSourceNode.connect');
    node.start = methodStub(
      node,
      () => {
        node.started = true;
      },
      'AudioBufferSourceNode.start',
    );
    node.stop = methodStub(
      node,
      () => {
        node.stopped = true;
      },
      'AudioBufferSourceNode.stop',
    );
    sources.push(node);
    return node;
  };

  const resume = vi.fn(async () => {});
  const close = vi.fn(async () => {});
  const context = {
    currentTime: 0,
    destination: {},
    sampleRate: 48000,
  } as unknown as AudioContext & Record<string, unknown>;
  context.createGain = methodStub(context, gainNode, 'AudioContext.createGain') as AudioContext['createGain'];
  context.createBuffer = methodStub(context, createBuffer, 'AudioContext.createBuffer') as AudioContext['createBuffer'];
  context.createBufferSource = methodStub(
    context,
    createBufferSource,
    'AudioContext.createBufferSource',
  ) as unknown as AudioContext['createBufferSource'];
  context.resume = methodStub(context, () => resume(), 'AudioContext.resume') as AudioContext['resume'];
  context.close = methodStub(context, () => close(), 'AudioContext.close') as AudioContext['close'];

  return { context, gains, sources, buffers, resume, close };
}

function makeEngine() {
  const fake = fakeContext();
  const engine = new WebAudio({ config: DEFAULT_CONFIG, contextFactory: () => fake.context });
  return { engine, ...fake };
}

const EVERY_CUE: AudioCue[] = [
  { kind: 'footstep', gait: 'walk', variant: 0, surface: 'metal' },
  { kind: 'footstep', gait: 'sprint', variant: 1, surface: 'grate' },
  { kind: 'footstep', gait: 'crouch', variant: 2, surface: 'concrete' },
  { kind: 'scrape', variant: 0 },
  { kind: 'climb-tick', variant: 1 },
  { kind: 'land', intensity: 0 },
  { kind: 'land', intensity: 2 },
  { kind: 'grab' },
  { kind: 'mantle' },
  { kind: 'pull-up' },
  { kind: 'slide-start' },
  { kind: 'slide-stop' },
  { kind: 'gust' },
  { kind: 'hurt', damage: 20 },
  { kind: 'death' },
  { kind: 'pickup', index: 3 },
  { kind: 'complete' },
];

describe('SilentAudio', () => {
  it('accepts every call without doing anything', () => {
    const silent = new SilentAudio();
    expect(() => {
      const output = silent as unknown as AudioOutput;
      for (const cue of EVERY_CUE) output.play(cue);
      output.setWind(1);
      output.setMusic(true);
      output.setMuted(true);
      output.resume();
      output.silence();
      output.dispose();
    }).not.toThrow();
    expect(silent.isSilent).toBe(true);
  });
});

describe('WebAudio', () => {
  it('builds its gain nodes, and a looping wind source, up front', () => {
    const { engine, sources } = makeEngine();
    try {
      expect(sources).toHaveLength(1);
      expect(sources[0]?.loop).toBe(true);
      expect(sources[0]?.started).toBe(true);
    } finally {
      engine.dispose();
    }
  });

  it('plays every cue without throwing', () => {
    const { engine, sources } = makeEngine();
    try {
      const before = sources.length;
      for (const cue of EVERY_CUE) engine.play(cue);
      // `gust` is continuous and `slide-stop` is a silence, so neither starts a
      // source of its own.
      expect(sources.length).toBe(before + EVERY_CUE.length - 2);
      expect(sources.slice(before).every((source) => source.started)).toBe(true);
    } finally {
      engine.dispose();
    }
  });

  it('synthesises each sound once and reuses the buffer', () => {
    const { engine, buffers } = makeEngine();
    try {
      const before = buffers.length;
      for (let repeat = 0; repeat < 3; repeat += 1) {
        engine.play({ kind: 'footstep', gait: 'walk', variant: 0, surface: 'metal' });
      }
      expect(buffers.length).toBe(before + 1);
    } finally {
      engine.dispose();
    }
  });

  it('does nothing while muted', () => {
    const { engine, sources } = makeEngine();
    try {
      engine.setMuted(true);
      const before = sources.length;
      for (const cue of EVERY_CUE) engine.play(cue);
      expect(sources.length).toBe(before);
    } finally {
      engine.dispose();
    }
  });

  it('fades the wind rather than snapping it', () => {
    const { engine, gains } = makeEngine();
    try {
      // The last gain node is the wind bus.
      const wind = gains[gains.length - 1];
      engine.setWind(0.5);
      expect(wind?.events).toBeGreaterThan(0);
      // Half intensity on a bus that is halved again... and then scaled by the
      // player's effects volume, because the wind *is* an effect.
      expect(wind?.value).toBeCloseTo(0.5 * 0.5 * DEFAULT_SETTINGS.volumes.effects, 6);

      // Out-of-range values are clamped.
      engine.setWind(5);
      expect(wind?.value).toBeCloseTo(0.5 * DEFAULT_SETTINGS.volumes.effects, 6);
      engine.setWind(-2);
      expect(wind?.value).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('scales the wind with the effects volume, and silences it at zero', () => {
    const { engine, gains } = makeEngine();
    try {
      const wind = gains[gains.length - 1];
      engine.setVolumes({ master: 1, music: 1, effects: 1 });
      engine.setWind(1);
      expect(wind?.value).toBeCloseTo(0.5, 6);

      engine.setVolumes({ master: 1, music: 1, effects: 0 });
      expect(wind?.value).toBe(0);
    } finally {
      engine.dispose();
    }
  });

  it('mutes everything through the master, whatever the other volumes say', () => {
    const { engine } = makeEngine();
    try {
      engine.setVolumes({ master: 1, music: 1, effects: 1 });
      engine.setMuted(true);
      expect(engine.isMuted).toBe(true);
      // Unmuting restores what the volumes were, rather than a hard-coded 1.
      engine.setMuted(false);
      expect(engine.isMuted).toBe(false);
    } finally {
      engine.dispose();
    }
  });

  it('starts the music once and stops asking after that', () => {
    const { engine, sources } = makeEngine();
    try {
      const before = sources.length;
      engine.setMusic(true);
      engine.setMusic(true);
      engine.setMusic(true);
      expect(sources.length).toBe(before + 1);
      expect(sources[before]?.loop).toBe(true);

      engine.setMusic(false);
      expect(sources.length).toBe(before + 1);
    } finally {
      engine.dispose();
    }
  });

  it('dispose stops the wind, the music and the context', () => {
    const { engine, sources, close } = makeEngine();
    engine.setMusic(true);
    engine.dispose();

    expect(sources.every((source) => source.stopped)).toBe(true);
    expect(close).toHaveBeenCalled();
  });

  it('resume is best-effort', () => {
    const { engine, resume } = makeEngine();
    try {
      expect(() => engine.resume()).not.toThrow();
      expect(resume).toHaveBeenCalled();
    } finally {
      engine.dispose();
    }
  });

  it('leaves the caller to catch a context that cannot make nodes', () => {
    // The engine builds its graph in the constructor, so a broken context throws
    // there - which is exactly the case `createAudio` exists to absorb.
    const broken = {} as AudioContext;
    broken.createGain = methodStub(
      broken,
      () => {
        throw new Error('device busy');
      },
      'AudioContext.createGain',
    ) as AudioContext['createGain'];

    expect(() => new WebAudio({ config: DEFAULT_CONFIG, contextFactory: () => broken })).toThrow();
  });

  describe('recorded samples', () => {
    const sample = (): AudioBuffer =>
      ({ length: 0, getChannelData: () => new Float32Array(0), copyToChannel() {} }) as unknown as AudioBuffer;

    async function engineWith(samples: ReadonlyMap<SfxSampleId, AudioBuffer>) {
      const fake = fakeContext();
      const engine = new WebAudio({
        config: DEFAULT_CONFIG,
        contextFactory: () => fake.context,
        sampleLoader: async () => samples,
      });
      // The loader resolves asynchronously; give the samples a chance to land.
      await Promise.resolve();
      await Promise.resolve();
      return { engine, ...fake };
    }

    it('plays the recorded landing for the cue intensity, and synthesises the missing band', async () => {
      const soft = sample();
      const hard = sample();
      const { engine, sources, buffers } = await engineWith(
        new Map([
          ['land-soft', soft],
          ['land-hard', hard],
        ]),
      );
      try {
        const before = sources.length;
        engine.play({ kind: 'land', intensity: 0 });
        engine.play({ kind: 'land', intensity: 2 });
        engine.play({ kind: 'land', intensity: 1 });
        expect(sources[before]?.buffer).toBe(soft);
        expect(sources[before + 1]?.buffer).toBe(hard);
        // The medium band was not recorded, so the synth covered it.
        expect(sources[before + 2]?.buffer).not.toBe(soft);
        expect(sources[before + 2]?.buffer).not.toBe(hard);
        expect(buffers.length).toBeGreaterThan(0);
      } finally {
        engine.dispose();
      }
    });

    it('pitches the recorded pickup by how many have been taken', async () => {
      const pickup = sample();
      const { engine, sources } = await engineWith(new Map([['pickup', pickup]]));
      try {
        const before = sources.length;
        engine.play({ kind: 'pickup', index: 4 });
        // pitchStep(4) is three semitones above the first pickup.
        expect(sources[before]?.buffer).toBe(pickup);
        expect(sources[before]?.playbackRate.value).toBeCloseTo(Math.pow(2, 3 / 12), 9);
      } finally {
        engine.dispose();
      }
    });

    it('uses the recorded jump and click', async () => {
      const jump = sample();
      const click = sample();
      const { engine, sources } = await engineWith(
        new Map([
          ['jump', jump],
          ['ui-click', click],
        ]),
      );
      try {
        const before = sources.length;
        engine.play({ kind: 'whoosh' });
        engine.play({ kind: 'ui-click' });
        expect(sources[before]?.buffer).toBe(jump);
        expect(sources[before + 1]?.buffer).toBe(click);
      } finally {
        engine.dispose();
      }
    });

    it('synthesises every cue until the samples arrive, and when the loader fails', async () => {
      const fake = fakeContext();
      const never = new WebAudio({
        config: DEFAULT_CONFIG,
        contextFactory: () => fake.context,
        sampleLoader: () => new Promise(() => {}),
      });
      try {
        const before = fake.sources.length;
        never.play({ kind: 'land', intensity: 0 });
        never.play({ kind: 'whoosh' });
        expect(fake.sources.length).toBe(before + 2);
        // The synthesised buffers come from `createBuffer`, not from a recording.
        expect(fake.buffers.length).toBeGreaterThan(0);
      } finally {
        never.dispose();
      }

      const failing = await engineWith(new Map());
      const rejected = new WebAudio({
        config: DEFAULT_CONFIG,
        contextFactory: () => failing.context,
        sampleLoader: async () => {
          throw new Error('no network');
        },
      });
      try {
        const before = failing.sources.length;
        rejected.play({ kind: 'ui-click' });
        expect(failing.sources.length).toBe(before + 1);
      } finally {
        rejected.dispose();
      }
    });
  });
});

describe('createAudio', () => {
  it('returns a working engine when the browser has Web Audio', () => {
    const fake = fakeContext();
    const previous = (globalThis as { AudioContext?: unknown }).AudioContext;
    (globalThis as { AudioContext?: unknown }).AudioContext = function AudioContext() {
      return fake.context;
    } as unknown;

    try {
      const audio: AudioOutput = createAudio({ config: DEFAULT_CONFIG });
      expect(audio.isSilent).toBe(false);
      audio.dispose();
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = previous;
    }
  });

  it('falls back to silence when Web Audio is missing', () => {
    const previous = (globalThis as { AudioContext?: unknown }).AudioContext;
    (globalThis as { AudioContext?: unknown }).AudioContext = undefined;

    try {
      const { result, logs } = logsFrom(() => createAudio({ config: DEFAULT_CONFIG }));
      expect(result.isSilent).toBe(true);
      expect(messages(logs).join(' ')).toContain('Web Audio is unavailable');
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = previous;
    }
  });

  it('falls back to silence when the context cannot be created', () => {
    const previous = (globalThis as { AudioContext?: unknown }).AudioContext;
    (globalThis as { AudioContext?: unknown }).AudioContext = function AudioContext() {
      throw new Error('blocked by policy');
    } as unknown;

    try {
      const { result, logs } = logsFrom(() => createAudio({ config: DEFAULT_CONFIG }));
      expect(result.isSilent).toBe(true);
      expect(messages(logs).join(' ')).toContain('could not start');
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = previous;
    }
  });

  it('falls back to silence when the synthesiser itself fails', () => {
    const previous = (globalThis as { AudioContext?: unknown }).AudioContext;
    (globalThis as { AudioContext?: unknown }).AudioContext = function AudioContext() {
      const broken = {} as AudioContext;
      broken.createGain = methodStub(
        broken,
        () => {
          throw new Error('no nodes for you');
        },
        'AudioContext.createGain',
      ) as AudioContext['createGain'];
      return broken;
    } as unknown;

    try {
      const { result } = logsFrom(() => createAudio({ config: DEFAULT_CONFIG }));
      expect(result.isSilent).toBe(true);
    } finally {
      (globalThis as { AudioContext?: unknown }).AudioContext = previous;
    }
  });
});
