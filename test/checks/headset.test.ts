import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { isVrHeadset } from "../../src/checks/headset.ts";

describe("isVrHeadset", () => {
  it("recognises standalone headset browsers", () => {
    for (const ua of [
      "Mozilla/5.0 (X11; Linux x86_64; Quest 3) AppleWebKit/537.36 (KHTML, like Gecko) OculusBrowser/35.1.0.0 SamsungBrowser/4.0 Chrome/126.0.0.0 VR Safari/537.36",
      "Mozilla/5.0 (X11; Linux x86_64; Quest 2) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 VR Safari/537.36",
      "Mozilla/5.0 (Linux; Android 12; Pico 4 OS5.4.0 like Quest) AppleWebKit/537.36 (KHTML, like Gecko) PicoBrowser/3.3.38 Chrome/105.0 VR Safari/537.36",
      "Mozilla/5.0 (Android 10; Mobile VR; rv:121.0) Gecko/121.0 Firefox/121.0 Wolvic/1.6",
    ]) {
      assert.equal(isVrHeadset(ua), true, ua);
    }
  });

  it("leaves desktops and phones alone", () => {
    for (const ua of [
      undefined,
      "",
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15",
      "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Android 14; Mobile; rv:133.0) Gecko/133.0 Firefox/133.0",
    ]) {
      assert.equal(isVrHeadset(ua), false, String(ua));
    }
  });
});
