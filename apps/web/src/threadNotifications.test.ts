import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("./assets/notification-completion.mp3?inline", () => ({
  default: "data:audio/mpeg;base64,Ag==",
}));
vi.mock("./assets/notification-input.mp3?inline", () => ({
  default: "data:audio/mpeg;base64,AQ==",
}));

const SOUND_SECONDS = 0.6;

const audio = { currentTime: 0, started: 0, decoded: [] as number[] };

class FakeAudioContext {
  state = "running";
  destination = {};
  get currentTime() {
    return audio.currentTime;
  }
  resume() {
    return Promise.resolve();
  }
  decodeAudioData(data: ArrayBuffer) {
    audio.decoded.push(...new Uint8Array(data));
    return Promise.resolve({ duration: SOUND_SECONDS });
  }
  createBufferSource() {
    return {
      buffer: null,
      connect() {},
      start() {
        audio.started += 1;
      },
    };
  }
}

async function loadUnlocked() {
  const notifications = await import("./threadNotifications");
  notifications.unlockNotificationAudio();
  return notifications;
}

beforeEach(() => {
  vi.resetModules();
  audio.currentTime = 0;
  audio.started = 0;
  audio.decoded.length = 0;
  vi.stubGlobal("AudioContext", FakeAudioContext);
  vi.stubGlobal("fetch", vi.fn());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("playNotificationSound", () => {
  it("preloads both sounds on unlock and reuses them for playback", async () => {
    const { unlockNotificationAudio, playNotificationSound } = await loadUnlocked();
    expect(audio.decoded).toEqual([2, 1]);
    expect(fetch).not.toHaveBeenCalled();
    unlockNotificationAudio();
    await playNotificationSound("completion", () => true);
    await playNotificationSound("input", () => true);
    expect(audio.decoded).toEqual([2, 1]);
    expect(fetch).not.toHaveBeenCalled();
    expect(audio.started).toBe(2);
  });

  it("respects a disabled mode during decode and coalesces overlapping alerts", async () => {
    const { playNotificationSound } = await loadUnlocked();
    await playNotificationSound("input", () => false);
    expect(audio.started).toBe(0);
    await playNotificationSound("input", () => true);
    await playNotificationSound("input", () => true);
    await playNotificationSound("completion", () => true);
    expect(audio.started).toBe(2);
    audio.currentTime += SOUND_SECONDS;
    await playNotificationSound("input", () => true);
    expect(audio.started).toBe(3);
  });

  it("does not prevent startup if a device cannot create an audio context", async () => {
    vi.stubGlobal("AudioContext", function UnavailableAudioContext() {
      throw new Error("disallowed");
    });
    const { unlockNotificationAudio } = await import("./threadNotifications");
    expect(unlockNotificationAudio()).toBe(false);
  });
});
