import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

test("Android Back leaves local documents before app navigation and only sends workout text", () => {
  const source = readFileSync(new URL("../../android/app/src/main/java/app/goodstretch/MainActivity.kt", import.meta.url),"utf8");
  const back = source.split("private fun handleBackNavigation()")[1].split("override fun onBackPressed")[0];
  assert.match(back.split("webView.evaluateJavascript")[0], /if \(webView.url != START_URL\) \{\s*if \(webView.canGoBack\(\)\) webView.goBack\(\) else webView.loadUrl\(START_URL\)\s*return/);
  assert.match(source,/fun shareText[\s\S]*Intent\.ACTION_SEND/);
  assert.doesNotMatch(source,/handleShareIntent|onShowFileChooser|ACTION_OPEN_DOCUMENT/);
  const manifest=readFileSync(new URL("../../android/app/src/main/AndroidManifest.xml",import.meta.url),"utf8");
  assert.doesNotMatch(manifest,/android.intent.action.SEND/);
  assert.match(manifest,/android:allowBackup="false"/);
});
