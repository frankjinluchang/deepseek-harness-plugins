# Third-party notices

The plugins in this repository are licensed under GPL-3.0-or-later; see [LICENSE](LICENSE) for the
canonical license text that ships with every bundle. This file records the third-party material the
plugins embed and the license that applies to it.

## DeepSeek Harness — MIT

`dsh-lead-agent-only-leads/cordis.patch.yml` adapts the 11-line plan-mode system-prompt section of
DeepSeek Harness: its third paragraph is replaced by this plugin's documented Timeline-routing override,
and the other paragraphs are reproduced unchanged. As embedded (11 lines): 2,610 bytes without a
trailing LF (sha256
`f13bccea2cc4c416527fa57e14d0ba9d90d2a15ee10df383f755c308c459f29d`) or 2,611 bytes with a trailing LF
(sha256 `a4e1527d6e4b0edb9abdac0d8598687cb59bb4de9d86e3a450c5402f2021129e`).

Provenance: `packages/bundle/web-app/presets/standard.patch.yml:65` of the DeepSeek Harness repository
(the unchanged upstream text also appears at `packages/bundle/web-app/presets/ptc.patch.yml:64` and
`packages/bundle/base/cordis.patch.yml:382` of that repository); upstream it is 2,361 bytes without a
trailing LF (sha256 `8b0eb8781e632179d861645688dedb1302e5b3aca904d7579f1adb1d02a2dd62`) or 2,362 bytes
with one (sha256 `eab4c75ea563561b1b70dec5ec228564281b979f3b610ec0adacadb435c08951`).
DeepSeek Harness is licensed under the MIT License, reproduced in full below (source: the DeepSeek
Harness `LICENSE` file, sha256
`ebb4f09972aee8608be255debaf78451a68e95c290f55c240dec2ecfa16ea6be`). The MIT License applies to that
embedded text alone; it does not extend to the rest of this repository's code.

```text
MIT License

Copyright (c) 2026 DeepSeek

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## dsh-fetch-timeouts — MIT

`dsh-llm-api-call-tuning/index.js` adapts the global-dispatcher wrapper of `dsh-fetch-timeouts`
(v0.1.1, 57 lines): the Proxy that fills a per-request `headersTimeout`/`bodyTimeout` only when the
request omits it, the `EnvHttpProxyAgent` selection gated on `NODE_USE_ENV_PROXY`, the
`getGlobalDispatcher` / `setGlobalDispatcher` install, and the "restore only if still current"
disposer. Source: <https://github.com/d3vmeh/dsh-fetch-timeouts>, `src/index.js`, sha256
`edc25750a145b8dd2acb4afd0fed9eddc04534a5a83ab7127855e9b5bcd2106b`. The adaptation is rewritten
against this bundle's own config, schema, and fiber lifecycle (the two timeouts are live-reloadable
`Config` leaves rather than a startup read), so it is a derivative of that code rather than a
verbatim copy.

Provenance: `dsh-fetch-timeouts` is licensed under the MIT License, Copyright (c) 2026 Dev Mehra,
reproduced in full below (source: the upstream `LICENSE` file, sha256
`6f2b9d232d7122539300f626dd9aa9deafc441e9726918f89af9479aba6c4fb7`). The MIT License applies to
that adapted code alone; it does not extend to the rest of this repository's code.

```text
MIT License

Copyright (c) 2026 Dev Mehra

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## This repository

Copyright (c) 2026 Luchang Jin.

The GPL-3.0-or-later grant covers the plugins in this repository. Every bundle ships the canonical GNU
GPL v3 text as its `LICENSE` file, identical in each bundle (sha256
`8ceb4b9ee5adedde47b31e975c1d90c73ad27b6b165a1dcd80c7c545eb65b903`). Nothing in this repository is
published to an npm registry: the bundles are installed from a local checkout, a local `npm pack`
tarball, or a Git URL.
